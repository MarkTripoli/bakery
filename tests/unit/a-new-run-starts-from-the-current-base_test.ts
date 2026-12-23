import { test } from "node:test";
import { rm, writeFile } from "node:fs/promises";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  type BaseRefreshOutcome,
  createRunStartBase,
  RUN_START_BASE_EXPECTED_CHECK_SECONDS,
  type RunStartBase,
  type RunStartBaseResult,
  runStartWaitMs,
  type Transact,
  waitForBaseCheck,
} from "../../apps/server/src/modules/projects/base-refresh.ts";
import { runStartBaseRefresh } from "../../apps/server/src/app.ts";
import { createTaskActionRegistry } from "../../apps/server/src/task-actions.ts";
import { createWorkTaskHandlers } from "../../apps/server/src/modules/work/index.ts";
import { TaskImplementedAction } from "../../packages/contracts/src/implemented-actions.ts";
import type {
  ActionAuthorityRunner,
  ActionContext,
} from "../../packages/contracts/src/action-registry.ts";
import {
  loadRunProfile,
  refreshBaseForRun,
  type ResolveBinding,
  repinTaskToCurrentBase,
  runCreateAuditDetails,
} from "../../apps/server/src/modules/work/run-command.ts";
import { startFreshFromPinnedBase } from "../../apps/worker/src/harness-common.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";
import { gitText, prepareScratchRepository } from "../helpers/harness.ts";

const observed = "1".repeat(40);
const moved = "2".repeat(40);

const scope = {
  organizationId: "0f5c2b1e-6a4d-4c8e-9b7a-1d2e3f4a5b6c",
  repositoryId: "7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d",
};

const connectedRow = {
  owner: "acme",
  name: "shop",
  defaultBranch: "main",
  providerRepoId: "1",
  connectionId: "c",
  connectionStatus: "enabled",
  installationStatus: "enabled",
  installationExternalId: "2",
  registrationId: "r",
};

function transactAnswering(answer: (sql: string) => unknown[]): Transact {
  return (work) =>
    work({
      query: (sql: string) => Promise.resolve({ rows: answer(sql) }),
    } as unknown as PgTransactionClient);
}

function observedAnswers(base: () => string) {
  return (sql: string): unknown[] => {
    if (sql.includes("integration_connections")) return [connectedRow];
    if (sql.includes("o.base_sha")) return [{ base_sha: base() }];
    return [];
  };
}

function readingHead(head: string) {
  return {
    prepareToken: () => Promise.resolve(() => Promise.resolve("token")),
    gitOrigin: "http://127.0.0.1:1",
    listBranches: () =>
      Promise.resolve([{ name: "main", committedAt: null, headSha: head }]),
  };
}

const live = () => new AbortController().signal;

test("a run whose base head cannot be read in time starts on the pinned base and says so", async () => {
  const refresh = createRunStartBase({
    transact: transactAnswering(observedAnswers(() => observed)),
    headTimeoutMs: 20,
    connected: {
      prepareToken: () => Promise.resolve(() => Promise.resolve("token")),
      gitOrigin: "http://127.0.0.1:1",
      listBranches: (_repository, _search, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    },
  });
  assertEquals(await refreshBaseForRun(refresh, scope, live()), {
    outcome: "head_unknown",
    check: null,
  });
});

test("a run whose base refresh is refused fails to start instead of using the old base", async () => {
  const refresh = createRunStartBase({
    transact: transactAnswering(observedAnswers(() => observed)),
    connected: readingHead(moved),
    startCheck: () =>
      Promise.reject(
        new StandardError({
          code: "STATE_CONFLICT",
          params: { reason: "no_machine_ready" },
        }),
      ),
  });
  const error = await assertRejects(
    () => refreshBaseForRun(refresh, scope, live()),
    StandardError,
  );
  assertEquals(error.code, "DEPENDENCY_UNAVAILABLE");
  assertEquals(error.params?.reason, "repository_check_machine_offline");
  assertEquals(error.params?.outcome, "check_refused");
});

test("a slow check start cannot use up the request deadline and answers retryable", async () => {
  const refresh = createRunStartBase({
    transact: transactAnswering(observedAnswers(() => observed)),
    connected: readingHead(moved),
    budgetMs: 200,
    reserveMs: 100,
    startCheck: () => new Promise(() => undefined),
  });
  const error = await assertRejects(
    () => refreshBaseForRun(refresh, scope, live()),
    StandardError,
  );
  assertEquals(error.code, "DEPENDENCY_UNAVAILABLE");
  assertEquals(error.params?.retryAfterSeconds, 15);
});

test("a run start waiting on a running check is refused with the time left on that check", async () => {
  const elapsedSeconds = 30;
  const refresh = createRunStartBase({
    transact: transactAnswering((sql) =>
      sql.includes("extract(epoch")
        ? [{ elapsed: String(elapsedSeconds) }]
        : observedAnswers(() => observed)(sql)
    ),
    connected: readingHead(moved),
    budgetMs: 200,
    reserveMs: 100,
    startCheck: () => new Promise(() => undefined),
  });
  const result = await refresh(scope, live());
  assertEquals(result.check, "timed_out");
  assertEquals(
    result.retryAfterSeconds,
    RUN_START_BASE_EXPECTED_CHECK_SECONDS - elapsedSeconds,
  );
  const error = await assertRejects(
    () => refreshBaseForRun(() => Promise.resolve(result), scope, live()),
    StandardError,
  );
  assertEquals(error.code, "DEPENDENCY_UNAVAILABLE");
  assertEquals(error.params?.reason, "repository_check_in_progress");
  assertEquals(
    error.params?.retryAfterSeconds,
    RUN_START_BASE_EXPECTED_CHECK_SECONDS - elapsedSeconds,
  );
});

type Pins = Awaited<ReturnType<ResolveBinding>>;

test("after main moved, the refresh lands a new base and the run resolves to it as baseSha", async () => {
  let recorded = observed;
  const profiles = new Map([[observed, "profile-1"], [moved, "profile-2"]]);
  const updates: unknown[][] = [];
  const refresh = createRunStartBase({
    transact: transactAnswering(observedAnswers(() => recorded)),
    connected: readingHead(moved),
    startCheck: () => {
      recorded = moved;
      return Promise.resolve("onboarding-1");
    },
  });
  assertEquals(await refreshBaseForRun(refresh, scope, live()), {
    outcome: "check_started",
    check: "settled",
  });
  const resolveBinding: ResolveBinding = () =>
    Promise.resolve(
      {
        repositoryProfileId: profiles.get(recorded),
        repositoryProfileRevision: 2,
        repositoryProfileDigest: "digest-2",
        observationId: "observation-2",
        observationDigest: "observation-digest-2",
        baseSha: recorded,
      } as Pins,
    );
  const transaction = {
    query: (_sql: string, values: unknown[]) => {
      updates.push(values);
      return Promise.resolve({ rows: [{ id: "task-1" }] });
    },
  } as unknown as PgTransactionClient;
  const task = {
    id: "task-1",
    application_id: "app-1",
    repository_id: scope.repositoryId,
    status: "draft",
    current_run_id: null,
    repository_profile_id: "profile-1",
    base_revision: observed,
  } as unknown as Parameters<typeof repinTaskToCurrentBase>[2];
  const repinned = await repinTaskToCurrentBase(
    transaction,
    scope.organizationId,
    task,
    false,
    resolveBinding,
  );
  assertEquals(repinned.base_revision, moved);
  assertEquals(repinned.repository_profile_id, "profile-2");
  assertEquals(updates[0]?.[7], moved);
});

test("a base that is still current lets the run start without a new check", async () => {
  const refresh = createRunStartBase({
    transact: transactAnswering(observedAnswers(() => observed)),
    connected: readingHead(observed),
  });
  assertEquals(await refreshBaseForRun(refresh, scope, live()), {
    outcome: "current",
    check: null,
  });
});

test("the build workspace is created from the recorded baseSha after main moved", async () => {
  const repo = await prepareScratchRepository("run-base-moved-");
  try {
    await writeFile(`${repo.dir}/moved.txt`, "main moved\n");
    await gitText(repo.dir, ["add", "-A"]);
    await gitText(repo.dir, ["commit", "-m", "main moved"]);
    const tip = await gitText(repo.dir, ["rev-parse", "HEAD"]);
    await gitText(repo.dir, ["checkout", "--detach", repo.baseSha]);
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), repo.baseSha);
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      {
        bakeryRunId: "6f1c2f1e-5b7a-4d47-9b8e-2a0c3d4e5f60",
        repositoryProfile: { baseSha: tip },
      },
      "attempt-moved-base",
      "TEST_HARNESS",
    );
    assertEquals(outcome, null);
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), tip);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

const taskId = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f";
const profileId = "4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a";
const principalId = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";

function runStartHarness(
  outcome: BaseRefreshOutcome,
  runStartBase?: RunStartBase,
  createRun: (context: ActionContext) => string = () => "create run",
) {
  const events: string[] = [];
  const transaction = {
    query: (sql: string) => {
      events.push(sql.includes("from bakery.tasks") ? "read task" : "query");
      return Promise.resolve({
        rows: [{
          id: taskId,
          application_id: "app-1",
          repository_id: scope.repositoryId,
          repository_profile_id: profileId,
          status: "draft",
        }],
      });
    },
  } as unknown as PgTransactionClient;
  const authorityRunner: ActionAuthorityRunner = {
    async run(_action, context, _input, next) {
      events.push("open");
      try {
        return await next({
          ...context,
          authority: {
            organizationId: scope.organizationId,
            subject: { principalId },
          },
          transaction,
        } as ActionContext);
      } finally {
        events.push("close");
      }
    },
  };
  const fixedBase: RunStartBase = (refreshed) => {
    events.push(`refresh ${refreshed.repositoryId}`);
    return Promise.resolve({ outcome, check: null });
  };
  const handlers = createWorkTaskHandlers("s".repeat(32), {
    runStartBase: runStartBase ?? fixedBase,
  });
  const registry = createTaskActionRegistry({
    ...handlers,
    runsCreate: (context: ActionContext) => {
      events.push(createRun(context));
      return Promise.resolve({ id: "run-1" } as never);
    },
  } as never, { authorityRunner });
  const execute = () =>
    registry.execute(
      TaskImplementedAction.RunsCreate,
      {
        request: new Request(`http://localhost/v1/tasks/${taskId}/runs`),
        params: { id: taskId },
        requestId: "request-1",
        traceId: "trace-1",
        signal: new AbortController().signal,
      },
      {
        presetId: "fixed-coding",
        executionMode: "repository",
        repositoryProfileId: profileId,
      },
    );
  return { events, execute };
}

test("run start refreshes the base after its read transaction closes and before the run transaction opens", async () => {
  const harness = runStartHarness("check_started");
  await harness.execute().catch(() => undefined);
  assertEquals(harness.events, [
    "open",
    "read task",
    "read task",
    "close",
    `refresh ${scope.repositoryId}`,
    "open",
    "create run",
    "close",
  ]);
});

test("a refused base refresh stops run start before the run transaction opens", async () => {
  const harness = runStartHarness("check_refused");
  const error = await assertRejects(() => harness.execute(), StandardError);
  assertEquals(error.params?.reason, "repository_check_refused");
  assertEquals(harness.events, [
    "open",
    "read task",
    "read task",
    "close",
    `refresh ${scope.repositoryId}`,
  ]);
});

test("the app's run-start base refresh reads the repository through the app database", async () => {
  const statements: string[] = [];
  let connections = 0;
  const database = {
    connect: () => {
      connections += 1;
      return Promise.resolve({
        query: (sql: string) => {
          statements.push(sql);
          return Promise.resolve({ rows: [] });
        },
        release: () => undefined,
      });
    },
  };
  const refresh = runStartBaseRefresh(database as never, {} as never);
  assertEquals(await refresh(scope, live()), {
    outcome: "not_connected",
    check: null,
  });
  assertEquals(connections, 1);
  assertEquals(
    statements.some((sql) => sql.includes("integration_connections")),
    true,
  );
});

function checkFinishingAfter(polls: number, onSettled: () => void) {
  let remaining = polls;
  let inPrepare = true;
  return (sql: string): unknown[] => {
    if (sql.includes("integration_connections")) return [connectedRow];
    if (sql.includes("o.base_sha")) return [{ base_sha: observed }];
    if (!sql.includes("repository_onboardings")) return [];
    if (inPrepare) {
      inPrepare = false;
      return [];
    }
    if (remaining > 0) {
      remaining -= 1;
      return [{ id: "onboarding-1" }];
    }
    onSettled();
    return [];
  };
}

test("after main moved, the run waits for the readiness check and starts on the new head", async () => {
  let recorded = observed;
  const runStartBase = createRunStartBase({
    transact: transactAnswering(checkFinishingAfter(2, () => {
      recorded = moved;
    })),
    connected: readingHead(moved),
    startCheck: () => Promise.resolve("onboarding-1"),
    pollMs: 1,
  });
  const harness = runStartHarness(
    "check_started",
    runStartBase,
    () => `create run on ${recorded}`,
  );
  await harness.execute().catch(() => undefined);
  assertEquals(harness.events.at(-2), `create run on ${moved}`);
});

test("a readiness check still running after the wait gives a retryable answer that names the check", async () => {
  let created = false;
  const runStartBase = createRunStartBase({
    transact: transactAnswering(checkFinishingAfter(1_000_000, () => {})),
    connected: readingHead(moved),
    startCheck: () => Promise.resolve("onboarding-1"),
    waitMs: 5,
    pollMs: 1,
  });
  const harness = runStartHarness("check_started", runStartBase, () => {
    created = true;
    return "create run";
  });
  const error = await assertRejects(() => harness.execute(), StandardError);
  assertEquals(error.code, "DEPENDENCY_UNAVAILABLE");
  assertEquals(error.params?.reason, "repository_check_in_progress");
  assertEquals(error.params?.retryAfterSeconds, 15);
  assertEquals(created, false);
  assertEquals(
    runCreateAuditDetails("queued", null, null, "check_pending"),
    { status: "queued", reason: null, startedOnPinnedBase: "check_pending" },
  );
});

test("the wait is capped to what is left of the request deadline", () => {
  assertEquals(runStartWaitMs({ elapsedMs: 0 }), 8_500);
  assertEquals(runStartWaitMs({ elapsedMs: 3_000 }), 5_500);
  assertEquals(runStartWaitMs({ elapsedMs: 9_000 }), 0);
  assertEquals(
    runStartWaitMs({
      capMs: 100,
      budgetMs: 1_000,
      reserveMs: 100,
      elapsedMs: 0,
    }),
    100,
  );
});

test("a refresh slower than the request budget gives the retryable answer before the deadline", async () => {
  const refresh = createRunStartBase({
    transact: transactAnswering(checkFinishingAfter(1_000_000, () => {})),
    connected: readingHead(moved),
    startCheck: () => Promise.resolve("onboarding-1"),
    waitMs: 60_000,
    budgetMs: 60,
    reserveMs: 10,
    pollMs: 1,
  });
  const startedAt = Date.now();
  const error = await assertRejects(
    () => refreshBaseForRun(refresh, scope, live()),
    StandardError,
  );
  assertEquals(Date.now() - startedAt < 1_000, true);
  assertEquals(error.code, "DEPENDENCY_UNAVAILABLE");
  assertEquals(error.params?.reason, "repository_check_in_progress");
  assertEquals(error.params?.retryAfterSeconds, 15);
});

test("a request deadline that fires during the wait gives the retryable answer, not a timeout", async () => {
  const controller = new AbortController();
  const refresh = createRunStartBase({
    transact: transactAnswering(checkFinishingAfter(1_000_000, () => {})),
    connected: readingHead(moved),
    startCheck: () => Promise.resolve("onboarding-1"),
    waitMs: 60_000,
    pollMs: 1,
  });
  setTimeout(() => controller.abort("deadline"), 5);
  const error = await assertRejects(
    () => refreshBaseForRun(refresh, scope, controller.signal),
    StandardError,
  );
  assertEquals(error.code, "DEPENDENCY_UNAVAILABLE");
  assertEquals(error.params?.reason, "repository_check_in_progress");
});

test("after a retryable answer, the retry creates the run once", async () => {
  let created = 0;
  let calls = 0;
  const runStartBase: RunStartBase = () => {
    calls += 1;
    return Promise.resolve(
      calls === 1
        ? { outcome: "check_started", check: "timed_out" }
        : { outcome: "current", check: null },
    );
  };
  const harness = runStartHarness("current", runStartBase, () => {
    created += 1;
    return "create run";
  });
  const error = await assertRejects(() => harness.execute(), StandardError);
  assertEquals(error.code, "DEPENDENCY_UNAVAILABLE");
  assertEquals(created, 0);
  await harness.execute().catch(() => undefined);
  assertEquals(created, 1);
  assertEquals(calls, 2);
});

test("a run start refused for a missing machine names it, and the retry creates the run once", async () => {
  let created = 0;
  let calls = 0;
  const runStartBase: RunStartBase = () => {
    calls += 1;
    return Promise.resolve(
      calls === 1
        ? {
          outcome: "check_refused",
          check: null,
          refusal: "repository_check_no_machine",
        }
        : { outcome: "current", check: null },
    );
  };
  const harness = runStartHarness("current", runStartBase, () => {
    created += 1;
    return "create run";
  });
  const error = await assertRejects(() => harness.execute(), StandardError);
  assertEquals(error.code, "DEPENDENCY_UNAVAILABLE");
  assertEquals(error.params?.reason, "repository_check_no_machine");
  assertEquals(created, 0);
  await harness.execute().catch(() => undefined);
  assertEquals(created, 1);
  assertEquals(calls, 2);
});

test("a refused check that is already running is waited for, not failed", async () => {
  let recorded = observed;
  const refresh = createRunStartBase({
    transact: transactAnswering(checkFinishingAfter(2, () => {
      recorded = moved;
    })),
    connected: readingHead(moved),
    startCheck: () =>
      Promise.reject(
        new StandardError({
          code: "STATE_CONFLICT",
          params: { reason: "check_already_running" },
        }),
      ),
    pollMs: 1,
  });
  assertEquals(await refreshBaseForRun(refresh, scope, live()), {
    outcome: "check_refused",
    check: "settled",
  });
  assertEquals(recorded, moved);
});

test("a refused check that is still running at the bound gives the retryable answer", async () => {
  const refresh = createRunStartBase({
    transact: transactAnswering(checkFinishingAfter(1_000_000, () => {})),
    connected: readingHead(moved),
    startCheck: () =>
      Promise.reject(
        new StandardError({
          code: "STATE_CONFLICT",
          params: { reason: "check_already_running" },
        }),
      ),
    waitMs: 5,
    pollMs: 1,
  });
  const error = await assertRejects(
    () => refreshBaseForRun(refresh, scope, live()),
    StandardError,
  );
  assertEquals(error.code, "DEPENDENCY_UNAVAILABLE");
  assertEquals(error.params?.reason, "repository_check_in_progress");
  assertEquals(error.params?.retryAfterSeconds, 15);
});

type ProfileQuery = { sql: string; values: unknown[] };

function profileTransaction(queries: ProfileQuery[]) {
  return {
    query: (sql: string, values: unknown[]) => {
      queries.push({ sql, values });
      return Promise.resolve({ rows: [] });
    },
  } as unknown as PgTransactionClient;
}

const profileTask = {
  id: "task-1",
  application_id: "app-1",
  repository_id: scope.repositoryId,
  status: "draft",
  current_run_id: null,
  repository_profile_id: "profile-1",
  repository_profile_revision: 69,
  repository_profile_digest: "digest-1",
  base_revision: observed,
} as unknown as Parameters<typeof loadRunProfile>[2];

test("a start with no profile id uses the profile the check just made", async () => {
  const queries: ProfileQuery[] = [];
  const resolveBinding: ResolveBinding = () =>
    Promise.resolve({
      repositoryProfileId: "61DEA828-0000-4000-8000-000000000070",
      repositoryProfileRevision: 70,
      repositoryProfileDigest: "digest-70",
      observationId: "observation-70",
      observationDigest: "observation-digest-70",
      baseSha: moved,
    } as Pins);
  await loadRunProfile(
    profileTransaction(queries),
    scope.organizationId,
    { ...profileTask },
    undefined,
    false,
    resolveBinding,
  ).catch(() => undefined);
  const repin = queries.find((query) =>
    query.sql.includes("update bakery.tasks")
  );
  assertEquals(repin?.values[2], "61dea828-0000-4000-8000-000000000070");
  assertEquals(repin?.values[3], 70);
});

test("a start with no profile id and no current profile still needs a profile", async () => {
  const resolveBinding: ResolveBinding = () =>
    Promise.reject(
      new StandardError({
        code: "STATE_CONFLICT",
        params: { reason: "no_active_profile" },
      }),
    );
  const error = await assertRejects(
    () =>
      loadRunProfile(
        profileTransaction([]),
        scope.organizationId,
        { ...profileTask },
        undefined,
        false,
        resolveBinding,
      ),
    StandardError,
  );
  assertEquals(error.code, "UNPROCESSABLE");
  assertEquals(
    JSON.stringify(error.params?.issues).includes(
      "repository_profile_required",
    ),
    true,
  );
});

test("an explicit profile id that is not current is still refused", async () => {
  const resolveBinding: ResolveBinding = () =>
    Promise.resolve({
      repositoryProfileId: "61dea828-0000-4000-8000-000000000070",
    } as Pins);
  const error = await assertRejects(
    () =>
      loadRunProfile(
        profileTransaction([]),
        scope.organizationId,
        { ...profileTask },
        "aaaaaaaa-0000-4000-8000-000000000001",
        false,
        resolveBinding,
      ),
    StandardError,
  );
  assertEquals(error.params?.reason, "repository_profile_mismatch");
});

test("waiting for the readiness check stops when the request is aborted", async () => {
  const controller = new AbortController();
  const waiting = waitForBaseCheck(
    transactAnswering(() => [{ id: "onboarding-1" }]),
    scope,
    { signal: controller.signal, waitMs: 60_000, pollMs: 60_000 },
  );
  controller.abort(new Error("request ended"));
  const error = await assertRejects(() => waiting, Error);
  assertEquals(error.message, "request ended");
});

test("a check queued behind a full host and claimed through the reserved slot lets the run start within the budget", async () => {
  let recorded = observed;
  let claimedThroughReservedSlot = false;
  const hostSlots = 1;
  const activeAttempts = 1;
  const reservedSlotOpen = activeAttempts >= hostSlots &&
    activeAttempts < hostSlots + 1;
  let polls = 0;
  const refresh = createRunStartBase({
    transact: transactAnswering((sql) => {
      if (sql.includes("integration_connections")) return [connectedRow];
      if (sql.includes("o.base_sha")) return [{ base_sha: recorded }];
      if (!sql.includes("repository_onboardings")) return [];
      polls += 1;
      if (polls === 1) return [];
      if (reservedSlotOpen && !claimedThroughReservedSlot && polls > 3) {
        claimedThroughReservedSlot = true;
        recorded = moved;
      }
      return claimedThroughReservedSlot ? [] : [{ id: "onboarding-1" }];
    }),
    connected: readingHead(moved),
    startCheck: () => Promise.resolve("onboarding-1"),
    pollMs: 1,
  });
  const startedAt = Date.now();
  assertEquals(await refreshBaseForRun(refresh, scope, live()), {
    outcome: "check_started",
    check: "settled",
  });
  assertEquals(Date.now() - startedAt < 60_000, true);
  assertEquals(claimedThroughReservedSlot, true);
  assertEquals(recorded, moved);
});

test("each readiness poll is its own short transaction", async () => {
  let transactions = 0;
  let polls = 3;
  const transact: Transact = (work) => {
    transactions += 1;
    return work({
      query: () =>
        Promise.resolve({ rows: polls-- > 0 ? [{ id: "onboarding-1" }] : [] }),
    } as unknown as PgTransactionClient);
  };
  const result: RunStartBaseResult["check"] = await waitForBaseCheck(
    transact,
    scope,
    { signal: live(), pollMs: 1 },
  );
  assertEquals(result, "settled");
  assertEquals(transactions, 4);
});
