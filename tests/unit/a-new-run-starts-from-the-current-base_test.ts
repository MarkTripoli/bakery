import { test } from "node:test";
import { rm, writeFile } from "node:fs/promises";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  createBaseRefresh,
  type Transact,
} from "../../apps/server/src/modules/projects/base-refresh.ts";
import {
  refreshBaseForRun,
  type ResolveBinding,
  repinTaskToCurrentBase,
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
    readToken: () => Promise.resolve("token"),
    gitOrigin: "http://127.0.0.1:1",
    listBranches: () =>
      Promise.resolve([{ name: "main", committedAt: null, headSha: head }]),
  };
}

test("a run whose base head cannot be read in time fails to start with a clear error", async () => {
  const refresh = createBaseRefresh({
    transact: transactAnswering(observedAnswers(() => observed)),
    headTimeoutMs: 20,
    connected: {
      readToken: () => Promise.resolve("token"),
      gitOrigin: "http://127.0.0.1:1",
      listBranches: (_repository, _search, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    },
  });
  const error = await assertRejects(
    () => refreshBaseForRun(refresh, scope),
    StandardError,
  );
  assertEquals(error.code, "DEPENDENCY_UNAVAILABLE");
  assertEquals(error.params?.reason, "base_refresh_failed");
  assertEquals(error.params?.outcome, "head_unknown");
});

test("a run whose base refresh is refused fails to start instead of using the old base", async () => {
  const refresh = createBaseRefresh({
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
    () => refreshBaseForRun(refresh, scope),
    StandardError,
  );
  assertEquals(error.params?.reason, "base_refresh_failed");
  assertEquals(error.params?.outcome, "check_refused");
});

type Pins = Awaited<ReturnType<ResolveBinding>>;

test("after main moved, the refresh lands a new base and the run resolves to it as baseSha", async () => {
  let recorded = observed;
  const profiles = new Map([[observed, "profile-1"], [moved, "profile-2"]]);
  const updates: unknown[][] = [];
  const refresh = createBaseRefresh({
    transact: transactAnswering(observedAnswers(() => recorded)),
    connected: readingHead(moved),
    startCheck: () => {
      recorded = moved;
      return Promise.resolve("onboarding-1");
    },
  });
  assertEquals(await refreshBaseForRun(refresh, scope), "check_started");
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
  const refresh = createBaseRefresh({
    transact: transactAnswering(observedAnswers(() => observed)),
    connected: readingHead(observed),
  });
  assertEquals(await refreshBaseForRun(refresh, scope), "current");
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
