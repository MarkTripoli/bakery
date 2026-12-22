import { test } from "node:test";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";
import {
  canonicalJson,
  sha256Hex,
} from "../../apps/server/src/platform/canonical-json.ts";
import type { RunStartBase } from "../../apps/server/src/modules/projects/base-refresh.ts";
import {
  loadRunProfile,
  movedTaskPin,
  prepareRunBaseRefresh,
  type ResolveBinding,
  runCreateAuditDetails,
} from "../../apps/server/src/modules/work/run-command.ts";

const organizationId = "00000000-0000-4000-8000-000000000001";
const applicationId = "00000000-0000-4000-8000-0000000000a1";
const repositoryId = "00000000-0000-4000-8000-0000000000b1";
const otherRepositoryId = "00000000-0000-4000-8000-0000000000b2";
const pinnedProfileId = "00000000-0000-4000-8000-000000000020";
const activeProfileId = "00000000-0000-4000-8000-000000000022";
const staleProfileId = "00000000-0000-4000-8000-000000000021";
const foreignProfileId = "00000000-0000-4000-8000-0000000000f1";

const profileConfig = {
  schemaVersion: 1,
  workflow: { kind: "fixed" },
  branches: { base: "main", allowedPatterns: ["feature/*"] },
  worktree: { root: ".bakery/worktrees" },
};
const profileDigest = await sha256Hex(canonicalJson(profileConfig));

type StoredProfile = { id: string; repositoryId: string; revision: number };

const profiles: StoredProfile[] = [
  { id: pinnedProfileId, repositoryId, revision: 20 },
  { id: staleProfileId, repositoryId, revision: 21 },
  { id: activeProfileId, repositoryId, revision: 22 },
  { id: foreignProfileId, repositoryId: otherRepositoryId, revision: 22 },
];

function fakeDatabase() {
  const taskUpdates: unknown[][] = [];
  const transaction = {
    query: (sql: string, values: unknown[]) => {
      if (sql.includes("update bakery.tasks")) {
        taskUpdates.push(values);
        return Promise.resolve({ rows: [{ id: values[1] }] });
      }
      if (sql.includes("from bakery.repository_profiles p")) {
        const found = profiles.find((profile) =>
          profile.id === values[1] && profile.repositoryId === values[2]
        );
        return Promise.resolve({
          rows: found === undefined ? [] : [{
            id: found.id,
            repository_id: found.repositoryId,
            application_id: applicationId,
            revision: found.revision,
            digest: profileDigest,
            config: profileConfig,
            archived_at: null,
            active_profile_id: activeProfileId,
            default_branch: "main",
          }],
        });
      }
      throw new Error(`unexpected query: ${sql}`);
    },
  } as unknown as PgTransactionClient;
  return { transaction, taskUpdates };
}

const resolveActive: ResolveBinding = () =>
  Promise.resolve({
    repositoryProfileId: activeProfileId,
    repositoryProfileRevision: 22,
    repositoryProfileDigest: profileDigest,
    observationId: null,
    observationDigest: null,
    baseSha: null,
  } as Awaited<ReturnType<ResolveBinding>>);

function taskPinnedToRevision20(
  state: { status: string; current_run_id: string | null },
) {
  return {
    id: "00000000-0000-4000-8000-0000000000c1",
    application_id: applicationId,
    repository_id: repositoryId,
    archived_at: null,
    repository_profile_id: pinnedProfileId,
    repository_profile_revision: 20,
    repository_profile_digest: profileDigest,
    observation_id: null,
    observation_digest: null,
    base_revision: null,
    ...state,
  } as unknown as Parameters<typeof loadRunProfile>[2];
}

const endedRunId = "00000000-0000-4000-8000-0000000000d1";

test("a task pinned to an older profile starts a new run on the repository's active profile and moves its pin", async () => {
  for (
    const [state, restarts] of [
      [{ status: "draft", current_run_id: null }, false],
      [{ status: "failed", current_run_id: endedRunId }, true],
    ] as const
  ) {
    const { transaction, taskUpdates } = fakeDatabase();
    const task = taskPinnedToRevision20(state);
    const profile = await loadRunProfile(
      transaction,
      organizationId,
      task,
      activeProfileId.toUpperCase(),
      restarts,
      resolveActive,
    );
    assertEquals(profile.id, activeProfileId);
    assertEquals(profile.revision, 22);
    assertEquals(task.repository_profile_id, activeProfileId);
    assertEquals(task.repository_profile_revision, 22);
    assertEquals(taskUpdates.length, 1);
    assertEquals(taskUpdates[0].slice(2, 4), [activeProfileId, 22]);
    const before = {
      repositoryProfileId: pinnedProfileId,
      repositoryProfileRevision: 20,
    };
    assertEquals(
      runCreateAuditDetails("queued", null, movedTaskPin(before, task)),
      {
        status: "queued",
        reason: null,
        repositoryProfileMovedFrom: before,
      },
    );
    assertEquals(taskUpdates[0].slice(8), [
      state.status,
      state.current_run_id,
    ]);
  }
});

test("a profile that is not the repository's active one is still refused", async () => {
  const { transaction, taskUpdates } = fakeDatabase();
  const error = await assertRejects(
    () =>
      loadRunProfile(
        transaction,
        organizationId,
        taskPinnedToRevision20({
          status: "failed",
          current_run_id: endedRunId,
        }),
        staleProfileId,
        true,
        resolveActive,
      ),
    StandardError,
  );
  assertEquals(error.params?.reason, "repository_profile_mismatch");
  assertEquals(
    JSON.stringify(error.params?.issues).includes(activeProfileId),
    true,
  );
  assertEquals(taskUpdates.length, 0);
});

test("a profile of another repository is still refused", async () => {
  const { transaction, taskUpdates } = fakeDatabase();
  const error = await assertRejects(
    () =>
      loadRunProfile(
        transaction,
        organizationId,
        taskPinnedToRevision20({ status: "draft", current_run_id: null }),
        foreignProfileId,
        false,
        resolveActive,
      ),
    StandardError,
  );
  assertEquals(error.params?.reason, "repository_profile_mismatch");
  assertEquals(taskUpdates.length, 0);
});

function prepareContext(taskRow: Record<string, unknown>) {
  const transaction = {
    query: (sql: string) => {
      if (sql.includes("from bakery.tasks")) {
        return Promise.resolve({ rows: [taskRow] });
      }
      throw new Error(`unexpected query: ${sql}`);
    },
  } as unknown as PgTransactionClient;
  return {
    params: { id: "00000000-0000-4000-8000-0000000000c1" },
    signal: new AbortController().signal,
    transaction,
    authority: {
      organizationId,
      subject: { principalId: "00000000-0000-4000-8000-0000000000e1" },
    },
  } as unknown as Parameters<typeof prepareRunBaseRefresh>[0];
}

const pinnedTaskRow = {
  application_id: applicationId,
  repository_id: repositoryId,
  repository_profile_id: pinnedProfileId,
};

function repositoryRun(repositoryProfileId: string) {
  return {
    executionMode: "repository",
    repositoryProfileId,
  } as unknown as Parameters<typeof prepareRunBaseRefresh>[1];
}

test("a wrong profile is refused at once, names the profile the next start accepts and never waits on the refresh", async () => {
  let refreshes = 0;
  const neverResolves: RunStartBase = () => {
    refreshes += 1;
    return new Promise(() => {});
  };
  const error = await assertRejects(
    () =>
      prepareRunBaseRefresh(
        prepareContext(pinnedTaskRow),
        repositoryRun(staleProfileId),
        neverResolves,
        resolveActive,
      ),
    StandardError,
  );
  assertEquals(error.code, "STATE_CONFLICT");
  assertEquals(error.params?.reason, "repository_profile_mismatch");
  assertEquals(
    JSON.stringify(error.params?.issues).includes(activeProfileId),
    true,
  );
  assertEquals(refreshes, 0);
});

test("the pinned or the current profile still gets its base refresh", async () => {
  for (const requested of [pinnedProfileId, activeProfileId.toUpperCase()]) {
    let refreshes = 0;
    const runStartBase: RunStartBase = () => {
      refreshes += 1;
      return Promise.resolve({ outcome: "unchanged", check: null } as never);
    };
    const after = await prepareRunBaseRefresh(
      prepareContext(pinnedTaskRow),
      repositoryRun(requested),
      runStartBase,
      resolveActive,
    );
    assertEquals(refreshes, 0);
    await after?.();
    assertEquals(refreshes, 1);
  }
});

test("a task whose run is still going is not repinned", async () => {
  const { transaction, taskUpdates } = fakeDatabase();
  const error = await assertRejects(
    () =>
      loadRunProfile(
        transaction,
        organizationId,
        taskPinnedToRevision20({
          status: "running",
          current_run_id: endedRunId,
        }),
        activeProfileId,
        false,
        resolveActive,
      ),
    StandardError,
  );
  assertEquals(error.params?.reason, "repository_profile_not_current");
  assertEquals(taskUpdates.length, 0);
});

test("a run that keeps the task's pin records no profile move", () => {
  const before = {
    repositoryProfileId: activeProfileId,
    repositoryProfileRevision: 22,
  };
  assertEquals(
    runCreateAuditDetails(
      "queued",
      null,
      movedTaskPin(before, { repository_profile_id: activeProfileId }),
    ),
    { status: "queued", reason: null },
  );
});
