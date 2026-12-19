import { test } from "node:test";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  type BaseRefreshSteps,
  createBaseRefresh,
  type BaseRefreshOutcome,
  createBaseRefreshWatcher,
  refreshStaleBase,
  type Transact,
} from "../../apps/server/src/modules/projects/base-refresh.ts";
import { BAKERY_PRINCIPAL_ID } from "../../apps/server/src/modules/catalog/bakery-principal.ts";
import {
  claimInspectionSlot,
  runOnboardingStages,
} from "../../apps/server/src/modules/projects/onboarding.ts";
import { permissionForAction } from "../../apps/server/src/modules/auth/application/authorize.ts";
import { roleHasPermission } from "../../apps/server/src/modules/auth/application/permissions.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";
import {
  repinTaskToCurrentBase,
  writeTaskBasePins,
} from "../../apps/server/src/modules/work/run-command.ts";

const observed = "1".repeat(40);
const moved = "2".repeat(40);

function steps(
  overrides: Partial<BaseRefreshSteps> = {},
): BaseRefreshSteps & { started: number } {
  const record = {
    started: 0,
    observedBase: () => Promise.resolve<string | null>(observed),
    checkRunning: () => Promise.resolve(false),
    readHead: () => Promise.resolve<string | null>(moved),
    startCheck: () => {
      record.started += 1;
      return Promise.resolve();
    },
    ...overrides,
  };
  return record;
}

test("a default branch that moved past the observed base starts a fresh readiness check", async () => {
  const fake = steps();
  assertEquals(await refreshStaleBase(fake), "check_started");
  assertEquals(fake.started, 1);
});

test("a base that is still the branch head starts nothing", async () => {
  const fake = steps({ readHead: () => Promise.resolve(observed) });
  assertEquals(await refreshStaleBase(fake), "current");
  assertEquals(fake.started, 0);
});

test("a check already running is left to land instead of starting another", async () => {
  const fake = steps({ checkRunning: () => Promise.resolve(true) });
  assertEquals(await refreshStaleBase(fake), "check_running");
  assertEquals(fake.started, 0);
});

test("a repository never checked on its default branch is not checked behind the person's back", async () => {
  const fake = steps({ observedBase: () => Promise.resolve(null) });
  assertEquals(await refreshStaleBase(fake), "not_observed");
  assertEquals(fake.started, 0);
});

test("an unreadable branch head or a refused check leaves the request to go on", async () => {
  const unreadable = steps({
    readHead: () =>
      Promise.reject(new StandardError({ code: "DEPENDENCY_UNAVAILABLE" })),
  });
  assertEquals(await refreshStaleBase(unreadable), "head_unknown");
  assertEquals(unreadable.started, 0);
  const missing = steps({ readHead: () => Promise.resolve(null) });
  assertEquals(await refreshStaleBase(missing), "head_unknown");
  const refused = steps({
    startCheck: () =>
      Promise.reject(
        new StandardError({
          code: "STATE_CONFLICT",
          params: { reason: "no_machine_ready" },
        }),
      ),
  });
  assertEquals(await refreshStaleBase(refused), "check_refused");
});

test("a fault that is not a refusal still fails the request", async () => {
  await assertRejects(
    () =>
      refreshStaleBase(steps({
        startCheck: () => Promise.reject(new Error("connection reset")),
      })),
    Error,
  );
});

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

type Query = { sql: string; values: unknown[]; inTransaction: number };

function fakeTransact(
  answer: (sql: string) => unknown[],
): { transact: Transact; queries: Query[]; open: () => number } {
  const queries: Query[] = [];
  let transactions = 0;
  let open = 0;
  const transact: Transact = async (work) => {
    transactions += 1;
    open += 1;
    const id = transactions;
    try {
      return await work({
        query: (sql: string, values?: unknown[]) => {
          queries.push({ sql, values: values ?? [], inTransaction: id });
          return Promise.resolve({ rows: answer(sql) });
        },
      } as unknown as PgTransactionClient);
    } finally {
      open -= 1;
    }
  };
  return { transact, queries, open: () => open };
}

function repositoryAnswers(sql: string): unknown[] {
  if (sql.includes("integration_connections")) return [connectedRow];
  if (sql.includes("o.base_sha")) return [{ base_sha: observed }];
  if (sql.includes("from bakery.applications a")) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "repository_unavailable" },
    });
  }
  return [];
}

const scope = {
  organizationId: "0f5c2b1e-6a4d-4c8e-9b7a-1d2e3f4a5b6c",
  repositoryId: "7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d",
};

test("the branch head is read with no transaction open, and a check is requested by Bakery", async () => {
  const fake = fakeTransact(repositoryAnswers);
  let openWhileReading = -1;
  const refresh = createBaseRefresh({
    transact: fake.transact,
    connected: {
      prepareToken: () => Promise.resolve(() => Promise.resolve("token")),
      gitOrigin: "http://127.0.0.1:1",
      listBranches: () => {
        openWhileReading = fake.open();
        return Promise.resolve([
          { name: "main", committedAt: null, headSha: moved },
        ]);
      },
    },
  });
  assertEquals(await refresh(scope), "check_refused");
  assertEquals(openWhileReading, 0);
  const principal = fake.queries.find((query) =>
    query.sql.includes("insert into bakery.principals")
  );
  assertEquals(principal?.values, [BAKERY_PRINCIPAL_ID]);
  assertEquals(principal?.inTransaction, 2);
});

test("a slow branch head read gives up after the timeout and keeps the current base", async () => {
  const fake = fakeTransact(repositoryAnswers);
  const refresh = createBaseRefresh({
    transact: fake.transact,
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
  const started = Date.now();
  assertEquals(await refresh(scope), "head_unknown");
  assertEquals(Date.now() - started < 2_000, true);
  assertEquals(
    fake.queries.some((query) => query.inTransaction > 1),
    false,
  );
});

test("a repository without a working GitHub connection is left alone", async () => {
  const fake = fakeTransact(() => []);
  const refresh = createBaseRefresh({
    transact: fake.transact,
    connected: { prepareToken: null, gitOrigin: "" },
  });
  assertEquals(await refresh(scope), "not_connected");
});

test("a branch head read that fails for another reason than the timeout is not hidden", async () => {
  const fake = fakeTransact(repositoryAnswers);
  const refresh = createBaseRefresh({
    transact: fake.transact,
    connected: {
      prepareToken: () => Promise.resolve(() => Promise.resolve("token")),
      gitOrigin: "http://127.0.0.1:1",
      listBranches: () => Promise.reject(new TypeError("bad answer")),
    },
  });
  await assertRejects(() => refresh(scope), TypeError);
});

type TaskRow = {
  id: string;
  updated_at: Date;
  organization_id: string;
  repository_id: string;
};

function taskRow(at: number, id: string, repositoryId: string): TaskRow {
  return {
    id,
    updated_at: new Date(at),
    organization_id: "org-1",
    repository_id: repositoryId,
  };
}

type LeaseRow = {
  owner: string | null;
  leasedUntil: number | null;
  attempts: number;
  nextAttemptAt: number | null;
  lastError: string | null;
};

function sweepDatabase(tasks: TaskRow[], start = 1_000) {
  const pages: unknown[][] = [];
  const leases = new Map<string, LeaseRow>();
  const clock = { now: start };
  let open = 0;
  const answer = (sql: string, given: unknown[]): unknown[] => {
    if (sql.includes("as high_water")) {
      return [{ high_water: new Date(clock.now) }];
    }
    if (sql.includes("from bakery.tasks t")) {
      pages.push(given);
      const [givenAt, after, windowMs, limit, high] = given as [
        Date | null,
        string | null,
        number,
        number,
        Date,
      ];
      const at = givenAt ?? new Date(high.getTime() - windowMs);
      return tasks.filter((row) =>
        row.updated_at <= high && (row.updated_at > at ||
          (row.updated_at.getTime() === at.getTime() && row.id > (after ?? "")))
      ).slice(0, limit);
    }
    if (sql.includes("insert into bakery.repository_base_refreshes")) {
      const [org, repo, owner, leaseMs] = given as [
        string,
        string,
        string,
        number,
      ];
      const key = `${org}/${repo}`;
      const row = leases.get(key) ??
        {
          owner: null,
          leasedUntil: null,
          attempts: 0,
          nextAttemptAt: null,
          lastError: null,
        };
      if (row.leasedUntil !== null && row.leasedUntil >= clock.now) return [];
      row.owner = owner;
      row.leasedUntil = clock.now + leaseMs;
      row.nextAttemptAt = row.leasedUntil;
      row.attempts += 1;
      leases.set(key, row);
      return [{ attempts: row.attempts }];
    }
    if (sql.includes("update bakery.repository_base_refreshes")) {
      const [org, repo, owner, code, retryInMs] = given as [
        string,
        string,
        string,
        string | null,
        number,
      ];
      const row = leases.get(`${org}/${repo}`);
      if (row === undefined || row.owner !== owner) return [];
      row.owner = null;
      row.leasedUntil = null;
      row.attempts = code === null ? 0 : row.attempts;
      row.nextAttemptAt = code === null ? null : clock.now + retryInMs;
      row.lastError = code;
      return [];
    }
    if (sql.includes("from bakery.repository_base_refreshes")) {
      return [...leases.entries()].filter(([, row]) =>
        row.nextAttemptAt !== null && row.nextAttemptAt <= clock.now &&
        (row.leasedUntil === null || row.leasedUntil < clock.now)
      ).map(([key]) => {
        const [organization_id, repository_id] = key.split("/");
        return { organization_id, repository_id };
      });
    }
    return [];
  };
  const transact: Transact = async (work) => {
    open += 1;
    try {
      return await work({
        query: (sql: string, values?: unknown[]) =>
          Promise.resolve({ rows: answer(sql, values ?? []) }),
      } as unknown as PgTransactionClient);
    } finally {
      open -= 1;
    }
  };
  return { transact, pages, leases, clock, open: () => open };
}

test("the watcher pages through every changed task and resumes after the last one it handled", async () => {
  const tasks = [
    taskRow(1, "a", "repo-1"),
    taskRow(1, "b", "repo-2"),
    taskRow(2, "c", "repo-1"),
    taskRow(3, "d", "repo-3"),
    taskRow(3, "e", "repo-2"),
  ];
  const database = sweepDatabase(tasks);
  const seen: string[] = [];
  const watcher = createBaseRefreshWatcher({
    transact: database.transact,
    batch: 2,
    refresh: (target) => {
      seen.push(target.repositoryId);
      return target.repositoryId === "repo-1"
        ? Promise.reject(new Error("offline"))
        : Promise.resolve("current");
    },
  });
  await watcher.tick();
  assertEquals(seen, ["repo-1", "repo-2", "repo-3"]);
  assertEquals(database.pages.map((page) => page[1]), [null, "b", "d"]);
  tasks.push(taskRow(4, "f", "repo-1"));
  await watcher.tick();
  assertEquals(seen, ["repo-1", "repo-2", "repo-3", "repo-1"]);
  assertEquals(database.pages[3]?.slice(0, 2), [new Date(3), "e"]);
});

test("one sweep reads a bounded number of pages and stops at the time it started", async () => {
  const tasks = Array.from(
    { length: 10 },
    (_, index) => taskRow(index + 1, `t${index}`, `repo-${index}`),
  );
  tasks.push(taskRow(5_000, "late", "repo-late"));
  const database = sweepDatabase(tasks);
  const seen: string[] = [];
  const watcher = createBaseRefreshWatcher({
    transact: database.transact,
    batch: 2,
    maxPages: 3,
    refresh: (target) => {
      seen.push(target.repositoryId);
      return Promise.resolve("current");
    },
  });
  await watcher.tick();
  assertEquals(database.pages.length, 3);
  assertEquals(seen, [
    "repo-0",
    "repo-1",
    "repo-2",
    "repo-3",
    "repo-4",
    "repo-5",
  ]);
  await watcher.tick();
  await watcher.tick();
  assertEquals(seen.includes("repo-9"), true);
  assertEquals(seen.includes("repo-late"), false);
});

test("no transaction is open while a repository is refreshed, and its lease is held", async () => {
  const database = sweepDatabase([taskRow(1, "a", "repo-1")]);
  let openDuringRefresh = -1;
  let leasedDuringRefresh = false;
  const watcher = createBaseRefreshWatcher({
    transact: database.transact,
    refresh: () => {
      openDuringRefresh = database.open();
      leasedDuringRefresh = database.leases.get("org-1/repo-1")?.owner !== null;
      return Promise.resolve("check_started");
    },
  });
  await watcher.tick();
  assertEquals(openDuringRefresh, 0);
  assertEquals(leasedDuringRefresh, true);
  assertEquals(database.leases.get("org-1/repo-1")?.owner, null);
});

test("a second server sweeping the same repository at the same time does no external work", async () => {
  const database = sweepDatabase([taskRow(1, "a", "repo-1")]);
  const seen: string[] = [];
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered = () => {};
  const inside = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const first = createBaseRefreshWatcher({
    transact: database.transact,
    refresh: async (target) => {
      seen.push(`first:${target.repositoryId}`);
      entered();
      await held;
      return "check_started";
    },
  });
  const second = createBaseRefreshWatcher({
    transact: database.transact,
    refresh: (target) => {
      seen.push(`second:${target.repositoryId}`);
      return Promise.resolve("check_started");
    },
  });
  const sweeping = first.tick();
  await inside;
  await second.tick();
  release();
  await sweeping;
  assertEquals(seen, ["first:repo-1"]);
});

test("a timed-out repository is retried after a restart with no new task activity", async () => {
  const database = sweepDatabase([taskRow(940, "a", "repo-1")]);
  const outcomes: BaseRefreshOutcome[] = [
    "head_unknown",
    "head_unknown",
    "current",
  ];
  const seen: number[] = [];
  const server = () =>
    createBaseRefreshWatcher({
      transact: database.transact,
      intervalMs: 100,
      refresh: () => {
        seen.push(database.clock.now);
        return Promise.resolve(outcomes.shift() ?? "current");
      },
    });
  await server().tick();
  assertEquals(database.leases.get("org-1/repo-1")?.lastError, "head_unknown");
  database.clock.now += 50;
  await server().tick();
  database.clock.now += 50;
  await server().tick();
  database.clock.now += 150;
  await server().tick();
  database.clock.now += 50;
  await server().tick();
  database.clock.now += 10_000;
  await server().tick();
  assertEquals(seen, [1_000, 1_100, 1_300]);
  assertEquals(database.leases.get("org-1/repo-1")?.attempts, 0);
});

test("a repository whose lease was never released is retried once the lease expires", async () => {
  const database = sweepDatabase([taskRow(940, "a", "repo-1")]);
  const seen: number[] = [];
  const crashed = createBaseRefreshWatcher({
    transact: database.transact,
    intervalMs: 100,
    leaseMs: 500,
    refresh: () => {
      seen.push(database.clock.now);
      return new Promise<BaseRefreshOutcome>(() => {});
    },
  });
  void crashed.tick();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assertEquals(database.leases.get("org-1/repo-1")?.nextAttemptAt, 1_500);
  const restarted = () =>
    createBaseRefreshWatcher({
      transact: database.transact,
      intervalMs: 100,
      refresh: () => {
        seen.push(database.clock.now);
        return Promise.resolve("current");
      },
    });
  database.clock.now = 1_400;
  await restarted().tick();
  database.clock.now = 1_501;
  await restarted().tick();
  assertEquals(seen, [1_000, 1_501]);
  assertEquals(database.leases.get("org-1/repo-1")?.nextAttemptAt, null);
  assertEquals(database.leases.get("org-1/repo-1")?.attempts, 0);
});

test("the readiness check is inspected with no transaction open", async () => {
  const fake = fakeTransact(() => []);
  const order: string[] = [];
  const recorded = await runOnboardingStages(fake.transact, {
    plan: () => {
      order.push(`plan:${fake.open()}`);
      return Promise.resolve("plan");
    },
    inspect: (plan) => {
      order.push(`inspect:${fake.open()}`);
      return Promise.resolve(`${plan}+source`);
    },
    record: (_transaction, _plan, inspected) => {
      order.push(`record:${fake.open()}`);
      return Promise.resolve(inspected);
    },
  });
  assertEquals(recorded, "plan+source");
  assertEquals(order, ["plan:1", "inspect:0", "record:1"]);
});

function slotTransaction(answers: {
  version: number;
  activeProfileId: string;
  inFlight: boolean;
  latestRevision?: number;
}): PgTransactionClient {
  return {
    query: (sql: string) => {
      if (sql.includes("max(revision)")) {
        return Promise.resolve({
          rows: [{ max: answers.latestRevision ?? 0 }],
        });
      }
      if (sql.includes("from bakery.applications a")) {
        return Promise.resolve({ rows: [{ id: "app", archived_at: null }] });
      }
      if (sql.includes("from bakery.repositories")) {
        return Promise.resolve({
          rows: [{
            id: "repo-1",
            application_id: "app",
            default_branch: "main",
            active_profile_id: answers.activeProfileId,
            archived_at: null,
            version: answers.version,
          }],
        });
      }
      if (sql.includes("repository_onboardings")) {
        return Promise.resolve({
          rows: answers.inFlight ? [{ id: "onboarding-1" }] : [],
        });
      }
      return Promise.resolve({ rows: [] });
    },
  } as unknown as PgTransactionClient;
}

const planned = { id: "repo-1", version: 3, active_profile_id: "profile-1" };

test("a second server recording a check that already started records no duplicate", async () => {
  const error = await assertRejects(
    () =>
      claimInspectionSlot(
        slotTransaction({
          version: 3,
          activeProfileId: "profile-1",
          inFlight: true,
        }),
        "org-1",
        planned,
      ),
    StandardError,
  );
  assertEquals(error.params?.reason, "inspection_in_flight");
});

test("a check whose repository changed while it was inspected is not recorded", async () => {
  const error = await assertRejects(
    () =>
      claimInspectionSlot(
        slotTransaction({
          version: 4,
          activeProfileId: "profile-1",
          inFlight: false,
        }),
        "org-1",
        planned,
      ),
    StandardError,
  );
  assertEquals(error.params?.reason, "baseline_stale");
  const free = await claimInspectionSlot(
    slotTransaction({
      version: 3,
      activeProfileId: "profile-1",
      inFlight: false,
    }),
    "org-1",
    planned,
  );
  assertEquals(free.repository.version, 3);
});

test("a profile published while the check was inspected moves the check to the next revision", async () => {
  const claimed = await claimInspectionSlot(
    slotTransaction({
      version: 3,
      activeProfileId: "profile-1",
      inFlight: false,
      latestRevision: 7,
    }),
    "org-1",
    planned,
  );
  assertEquals(claimed.nextRevision, 8);
});

test("a repin that changes no task row is refused", async () => {
  const transaction = {
    query: () => Promise.resolve({ rows: [] }),
  } as unknown as PgTransactionClient;
  const error = await assertRejects(
    () =>
      writeTaskBasePins(transaction, "org-1", "task-1", {
        repositoryProfileId: "p",
        repositoryProfileRevision: 2,
        repositoryProfileDigest: "d",
        observationId: "o",
        observationDigest: "od",
        baseSha: moved,
      }),
    StandardError,
  );
  assertEquals(error.code, "STATE_CONFLICT");
  await writeTaskBasePins(
    { query: () => Promise.resolve({ rows: [{ id: "task-1" }] }) } as never,
    "org-1",
    "task-1",
    {
      repositoryProfileId: "p",
      repositoryProfileRevision: 2,
      repositoryProfileDigest: "d",
      observationId: "o",
      observationDigest: "od",
      baseSha: moved,
    },
  );
});

test("a developer may create and start tasks but cannot start a readiness check directly", () => {
  const check = permissionForAction("repositories.onboard");
  assertEquals(
    roleHasPermission("developer", permissionForAction("tasks.create")),
    true,
  );
  assertEquals(
    roleHasPermission("developer", permissionForAction("runs.create")),
    true,
  );
  assertEquals(roleHasPermission("developer", check), false);
  assertEquals(roleHasPermission("admin", check), true);
});

test("a repin outside a restart leaves a task that already ran on its base", async () => {
  const transaction = {
    query: () => {
      throw new Error("no query expected");
    },
  };
  const task = {
    id: "task-1",
    application_id: "app-1",
    repository_id: "repo-1",
    status: "failed",
    current_run_id: "run-1",
    repository_profile_id: "profile-1",
  } as unknown as Parameters<typeof repinTaskToCurrentBase>[2];
  const error = await assertRejects(
    () =>
      repinTaskToCurrentBase(
        transaction as unknown as Parameters<typeof repinTaskToCurrentBase>[0],
        "org-1",
        task,
      ),
    StandardError,
  );
  assertEquals(error.code, "STATE_CONFLICT");
  assertEquals(error.params?.reason, "repository_profile_not_current");
});
