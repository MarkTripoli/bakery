import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";
import {
  currentRunEnded,
  type ResolveBinding,
} from "../../apps/server/src/modules/work/run-command.ts";
import { createTaskQueryHandlers } from "../../apps/server/src/modules/work/task-query.ts";

const organizationId = "00000000-0000-4000-8000-000000000001";
const applicationId = "00000000-0000-4000-8000-0000000000a1";
const repositoryId = "00000000-0000-4000-8000-0000000000b1";
const taskId = "00000000-0000-4000-8000-0000000000c1";
const runId = "00000000-0000-4000-8000-0000000000d1";
const pinnedProfileId = "00000000-0000-4000-8000-000000000020";
const activeProfileId = "00000000-0000-4000-8000-000000000022";

test("a completed task counts as ended whether or not it has a current run", async () => {
  const transaction = {
    query: () => {
      throw new Error("a completed task needs no run lookup");
    },
  } as unknown as PgTransactionClient;
  for (const currentRunId of [runId, null]) {
    assertEquals(
      await currentRunEnded(transaction, organizationId, {
        status: "completed",
        current_run_id: currentRunId,
      }),
      true,
    );
  }
});

test("a draft task without a run has not ended", async () => {
  const transaction = {
    query: () => {
      throw new Error("a task without a run needs no run lookup");
    },
  } as unknown as PgTransactionClient;
  assertEquals(
    await currentRunEnded(transaction, organizationId, {
      status: "draft",
      current_run_id: null,
    }),
    false,
  );
});

const resolveActive: ResolveBinding = () =>
  Promise.resolve({
    repositoryProfileId: activeProfileId,
    repositoryProfileRevision: 22,
    repositoryProfileDigest: "d".repeat(64),
    observationId: null,
    observationDigest: null,
    baseSha: null,
  } as Awaited<ReturnType<ResolveBinding>>);

function readContext(status: string) {
  const row = {
    id: taskId,
    application_id: applicationId,
    repository_id: repositoryId,
    conversation_id: "00000000-0000-4000-8000-0000000000e2",
    parent_task_id: null,
    title: "A task",
    description: "",
    task_type: "feature",
    status,
    priority: 0,
    created_by: "00000000-0000-4000-8000-0000000000e1",
    current_run_id: runId,
    archived_at: null,
    created_at: new Date("2026-12-01T00:00:00Z"),
    updated_at: new Date("2026-12-01T00:00:00Z"),
    version: 3,
    repository_profile_id: pinnedProfileId,
    repository_profile_revision: 20,
    repository_profile_digest: "a".repeat(64),
    observation_id: null,
    observation_digest: null,
    base_revision: null,
    approval_policy: null,
    planning_only: false,
  };
  const transaction = {
    query: () => Promise.resolve({ rows: [row] }),
  } as unknown as PgTransactionClient;
  return {
    params: { id: taskId },
    transaction,
    authority: {
      organizationId,
      subject: { principalId: row.created_by },
    },
  } as unknown as Parameters<
    ReturnType<typeof createTaskQueryHandlers>["get"]
  >[0];
}

test("the task read returns the profile a new run will use", async () => {
  const handlers = createTaskQueryHandlers("secret", resolveActive);
  const task = await handlers.get(readContext("completed"));
  assertEquals(task.repositoryProfileId, activeProfileId);
  assertEquals(task.repositoryProfileRevision, 22);
  assertEquals(task.repositoryProfileDigest, "d".repeat(64));
});

test("the task read keeps the pin of a task whose run is still going", async () => {
  const handlers = createTaskQueryHandlers("secret", resolveActive);
  const task = await handlers.get(readContext("queued"));
  assertEquals(task.repositoryProfileId, pinnedProfileId);
  assertEquals(task.repositoryProfileRevision, 20);
});
