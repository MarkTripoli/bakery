import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  createRunStartBase,
  type Transact,
} from "../../apps/server/src/modules/projects/base-refresh.ts";
import {
  refreshBaseForRun,
  repinTaskToCurrentBase,
  type ResolveBinding,
  runBaseNote,
  runCreateAuditDetails,
} from "../../apps/server/src/modules/work/run-command.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";

const observed = "1".repeat(40);
const between = "2".repeat(40);
const moved = "3".repeat(40);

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

type Main = {
  head: string;
  activeBase: string;
  checkedBase: string;
  runningPolls: number;
  landing: string | null;
  checksStarted: number;
};

function mainAt(over: Partial<Main>): Main {
  return {
    head: moved,
    activeBase: observed,
    checkedBase: observed,
    runningPolls: 0,
    landing: null,
    checksStarted: 0,
    ...over,
  };
}

function land(main: Main): void {
  if (main.landing === null) return;
  main.activeBase = main.landing;
  main.checkedBase = main.landing;
  main.landing = null;
}

function answering(main: Main) {
  return (sql: string): unknown[] => {
    if (sql.includes("integration_connections")) return [connectedRow];
    if (sql.includes("p.id = r.active_profile_id")) {
      return [{ base_sha: main.activeBase }];
    }
    if (sql.includes("o.base_sha")) return [{ base_sha: main.checkedBase }];
    if (!sql.includes("repository_onboardings")) return [];
    if (main.runningPolls > 0) {
      main.runningPolls -= 1;
      return [{ id: "onboarding-1" }];
    }
    land(main);
    return [];
  };
}

function transactOver(main: Main): Transact {
  const answer = answering(main);
  return (work) =>
    work({
      query: (sql: string) => Promise.resolve({ rows: answer(sql) }),
    } as unknown as PgTransactionClient);
}

function runStartBaseOver(main: Main) {
  return createRunStartBase({
    transact: transactOver(main),
    pollMs: 1,
    connected: {
      prepareToken: () => Promise.resolve(() => Promise.resolve("token")),
      gitOrigin: "http://127.0.0.1:1",
      listBranches: () =>
        Promise.resolve([
          { name: "main", committedAt: null, headSha: main.head },
        ]),
    },
    startCheck: () => {
      main.checksStarted += 1;
      main.runningPolls = 1;
      main.landing = main.head;
      return Promise.resolve(`onboarding-${main.checksStarted + 1}`);
    },
  });
}

const live = () => new AbortController().signal;

type Pins = Awaited<ReturnType<ResolveBinding>>;

function bindingOver(main: Main): ResolveBinding {
  return () =>
    Promise.resolve(
      {
        repositoryProfileId: `profile-${main.activeBase.slice(0, 1)}`,
        repositoryProfileRevision: 2,
        repositoryProfileDigest: "digest-2",
        observationId: "observation-2",
        observationDigest: "observation-digest-2",
        baseSha: main.activeBase,
      } as Pins,
    );
}

const acceptingTransaction = {
  query: () => Promise.resolve({ rows: [{ id: "task-1" }] }),
} as unknown as PgTransactionClient;

type DraftTask = Parameters<typeof repinTaskToCurrentBase>[2];

function draftTask(): DraftTask {
  const task = {
    id: "task-1",
    application_id: "app-1",
    repository_id: scope.repositoryId,
    status: "draft",
    current_run_id: null,
    repository_profile_id: "profile-1",
    base_revision: observed,
  };
  return task as unknown as DraftTask;
}

test("main moved after the profile was observed: the run start checks the new head and the run is pinned to it", async () => {
  const main = mainAt({});
  const result = await refreshBaseForRun(
    runStartBaseOver(main),
    scope,
    live(),
  );
  assertEquals(result, { outcome: "check_started", check: "settled" });
  assertEquals(main.checksStarted, 1);
  assertEquals(runBaseNote(result), null);
  const repinned = await repinTaskToCurrentBase(
    acceptingTransaction,
    scope.organizationId,
    draftTask(),
    false,
    bindingOver(main),
  );
  assertEquals(repinned.base_revision, moved);
});

test("a check that was already running for an older head is followed by a check of the moved main", async () => {
  const main = mainAt({ runningPolls: 1, landing: between });
  const result = await refreshBaseForRun(
    runStartBaseOver(main),
    scope,
    live(),
  );
  assertEquals(result, { outcome: "check_started", check: "settled" });
  assertEquals(main.checksStarted, 1);
  assertEquals(main.activeBase, moved);
});

test("a moved main whose newest check was not made active is not taken for the run's current base", async () => {
  const main = mainAt({ checkedBase: moved });
  const result = await refreshBaseForRun(
    runStartBaseOver(main),
    scope,
    live(),
  );
  assertEquals(result, { outcome: "head_not_ready", check: null });
  assertEquals(main.checksStarted, 0);
  assertEquals(runBaseNote(result), "head_not_ready");
  assertEquals(
    runCreateAuditDetails("queued", null, null, runBaseNote(result)),
    { status: "queued", reason: null, startedOnPinnedBase: "head_not_ready" },
  );
});

test("a main that did not move starts no check and keeps the active base", async () => {
  const main = mainAt({ head: observed });
  const result = await refreshBaseForRun(
    runStartBaseOver(main),
    scope,
    live(),
  );
  assertEquals(result, { outcome: "current", check: null });
  assertEquals(main.checksStarted, 0);
  assertEquals(main.activeBase, observed);
});
