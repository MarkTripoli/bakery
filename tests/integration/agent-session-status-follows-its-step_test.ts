import { assertEquals } from "@std/assert";
import {
  claimAssignment,
  postWorkerResult,
  resultBody,
  withWorkerFixture,
} from "../helpers/worker-execution/scenarios.ts";
import {
  adminRequest,
  registeredWorker,
  seedFundedModelJob,
  type WorkerFixture,
} from "../helpers/worker-execution.ts";
import { withPgTransaction } from "../../packages/persistence/src/postgres.ts";
import {
  markJobAssignmentPayloadInvalid,
  reclaimExpiredAttempts,
} from "../../packages/persistence/src/attempts.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { cancelCoordinationPlanCommand } from "../../apps/server/src/modules/work/coordination-command.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";

async function sessionStatus(
  fixture: WorkerFixture,
  sessionId: string,
): Promise<string | undefined> {
  const result = await fixture.pgDatabase.query<{ status: string }>(
    "select status from bakery.agent_sessions where id = $1",
    [sessionId],
  );
  return result.rows[0]?.status;
}

async function claimedFromStarting(fixture: WorkerFixture, name: string) {
  const worker = await registeredWorker(fixture, { name });
  const job = await seedFundedModelJob(
    fixture.pgDatabase,
    fixture.organizationId,
    fixture.principalId,
  );
  await fixture.pgDatabase.query(
    "update bakery.agent_sessions set status = 'starting' where id = $1",
    [job.sessionId],
  );
  const assignment = await claimAssignment(fixture, worker);
  assertEquals(assignment.jobId, job.jobId);
  return { worker, job, assignment };
}

Deno.test("a step's session turns active when a worker claims the step and finished when its result lands", () =>
  withWorkerFixture(async (fixture) => {
    const { worker, job, assignment } = await claimedFromStarting(
      fixture,
      "issue423-session-finished",
    );
    assertEquals(await sessionStatus(fixture, job.sessionId), "active");

    const response = await postWorkerResult(
      fixture,
      worker,
      assignment,
      resultBody(assignment, {
        status: "completed",
        result: {
          headSha: "head",
          baseSha: "base",
          sessionId: job.sessionId,
          artifacts: [],
        },
      }),
      crypto.randomUUID(),
    );
    assertEquals(response.status, 200, await response.text());
    assertEquals(await sessionStatus(fixture, job.sessionId), "finished");
  }));

Deno.test("a step's session is failed when its step fails for good", () =>
  withWorkerFixture(async (fixture) => {
    const { worker, job, assignment } = await claimedFromStarting(
      fixture,
      "issue423-session-failed",
    );
    const response = await postWorkerResult(
      fixture,
      worker,
      assignment,
      resultBody(assignment, {
        status: "failed",
        fault: {
          type: "about:blank",
          title: "Step failed",
          status: 500,
          detail: "the harness exited",
          code: "HARNESS_EXITED",
          requestId: crypto.randomUUID(),
          retryable: false,
        },
      }),
      crypto.randomUUID(),
    );
    assertEquals(response.status, 200, await response.text());
    assertEquals(await sessionStatus(fixture, job.sessionId), "failed");
  }));

async function lapseLease(fixture: WorkerFixture, attemptId: string) {
  await fixture.pgDatabase.query(
    "update bakery.job_attempts set lease_expires_at = clock_timestamp() - interval '1 second' where id = $1",
    [attemptId],
  );
  await withPgTransaction(
    fixture.pgDatabase,
    (transaction) =>
      reclaimExpiredAttempts(
        transaction,
        fixture.organizationId,
        undefined,
        null,
      ),
  );
}

async function cancelRun(fixture: WorkerFixture, runId: string) {
  const response = await adminRequest(
    fixture,
    `/v1/runs/${runId}/controls`,
    { action: "cancel" },
    { idempotencyKey: crypto.randomUUID() },
  );
  assertEquals(response.status, 201, await response.text());
}

function retryableFailure(assignment: Parameters<typeof resultBody>[0]) {
  return resultBody(assignment, {
    status: "failed",
    fault: {
      type: "about:blank",
      title: "Step failed",
      status: 500,
      detail: "the harness exited",
      code: "HARNESS_EXITED",
      requestId: crypto.randomUUID(),
      retryable: true,
    },
  });
}

Deno.test("a step's session is failed when its lease lapses with no attempts left", () =>
  withWorkerFixture(async (fixture) => {
    const { job, assignment } = await claimedFromStarting(
      fixture,
      "issue423-session-lease-exhausted",
    );
    await fixture.pgDatabase.query(
      "update bakery.jobs set max_attempts = 1 where id = $1",
      [job.jobId],
    );
    await lapseLease(fixture, assignment.attemptId);
    assertEquals(await sessionStatus(fixture, job.sessionId), "failed");
  }));

Deno.test("a step's session is interrupted when its run is canceled while waiting for a retry", () =>
  withWorkerFixture(async (fixture) => {
    const { worker, job, assignment } = await claimedFromStarting(
      fixture,
      "issue423-session-cancel-queued",
    );
    const response = await postWorkerResult(
      fixture,
      worker,
      assignment,
      retryableFailure(assignment),
      crypto.randomUUID(),
    );
    assertEquals(response.status, 200, await response.text());
    assertEquals(await sessionStatus(fixture, job.sessionId), "active");
    await cancelRun(fixture, job.runId);
    assertEquals(await sessionStatus(fixture, job.sessionId), "interrupted");
  }));

Deno.test("a step's session is interrupted when its run is canceled and the worker never answers", () =>
  withWorkerFixture(async (fixture) => {
    const { job, assignment } = await claimedFromStarting(
      fixture,
      "issue423-session-cancel-silent",
    );
    await cancelRun(fixture, job.runId);
    await lapseLease(fixture, assignment.attemptId);
    assertEquals(await sessionStatus(fixture, job.sessionId), "interrupted");
  }));

Deno.test("a step's session is interrupted when its run is canceled and the worker answers canceled", () =>
  withWorkerFixture(async (fixture) => {
    const { worker, job, assignment } = await claimedFromStarting(
      fixture,
      "issue423-session-cancel-answered",
    );
    await cancelRun(fixture, job.runId);
    await postWorkerResult(
      fixture,
      worker,
      assignment,
      resultBody(assignment, {
        status: "canceled",
        cancellation: {
          processExited: true,
          exitedAt: new Date().toISOString(),
          cleanupStatus: "complete",
        },
      }),
      crypto.randomUUID(),
    );
    assertEquals(await sessionStatus(fixture, job.sessionId), "interrupted");
  }));

async function seededFromStarting(fixture: WorkerFixture) {
  const job = await seedFundedModelJob(
    fixture.pgDatabase,
    fixture.organizationId,
    fixture.principalId,
  );
  await fixture.pgDatabase.query(
    "update bakery.agent_sessions set status = 'starting' where id = $1",
    [job.sessionId],
  );
  return job;
}

Deno.test("a step's session is failed when its queued assignment payload is invalid", () =>
  withWorkerFixture(async (fixture) => {
    const job = await seededFromStarting(fixture);
    const fence = await fixture.pgDatabase.query<{ fence: string }>(
      "select current_fence::text as fence from bakery.jobs where id = $1",
      [job.jobId],
    );
    const rejected = await withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        markJobAssignmentPayloadInvalid(transaction, {
          organizationId: fixture.organizationId,
          jobId: job.jobId,
          currentFence: fence.rows[0].fence,
          metadata: {
            requestId: "issue423-session-invalid-payload",
            traceId: "issue423-session-invalid-payload",
          },
          principalId: null,
          invalidFields: ["agentConfig"],
        }),
    );
    assertEquals(rejected, true);
    assertEquals(await sessionStatus(fixture, job.sessionId), "failed");
  }));

Deno.test("a step's session is failed when the engine fails its step", () =>
  withWorkerFixture(async (fixture) => {
    const { job } = await claimedFromStarting(
      fixture,
      "issue423-session-engine-failure",
    );
    assertEquals(await sessionStatus(fixture, job.sessionId), "active");
    const repository = createBakeryPostgresWorkflowRepository({
      database: fixture.pgDatabase,
      maxAttempts: 1,
    });
    await repository.markEngineFailure(job.runId, "WORKFLOW_ENGINE_FAILURE");
    assertEquals(await sessionStatus(fixture, job.sessionId), "failed");
  }));

async function laneOfPlan(
  fixture: WorkerFixture,
  job: Readonly<{ taskId: string; applicationId: string }>,
): Promise<string> {
  const parentTaskId = crypto.randomUUID();
  const conversationId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.conversations (id, organization_id, application_id, title, created_by)
     values ($1, $2, $3, 'issue423 parent', $4)`,
    [
      conversationId,
      fixture.organizationId,
      job.applicationId,
      fixture.principalId,
    ],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.tasks (id, organization_id, application_id, conversation_id, title, description, task_type, status, priority, created_by)
     values ($1, $2, $3, $4, 'issue423 parent', '', 'epic', 'draft', 50, $5)`,
    [
      parentTaskId,
      fixture.organizationId,
      job.applicationId,
      conversationId,
      fixture.principalId,
    ],
  );
  const planId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.coordination_plans (id, organization_id, application_id, parent_task_id, revision, spec, digest, status, created_by)
     values ($1, $2, $3, $4, 1, '{}'::jsonb, $5, 'materialized', $6)`,
    [
      planId,
      fixture.organizationId,
      job.applicationId,
      parentTaskId,
      "c".repeat(64),
      fixture.principalId,
    ],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.coordination_lanes (organization_id, application_id, plan_id, lane_key, position, child_task_id, prerequisites, declared_outputs, lane_digest, status)
     values ($1, $2, $3, 'lane-0', 0, $4, '{}'::text[], '[]'::jsonb, $5, 'ready')`,
    [
      fixture.organizationId,
      job.applicationId,
      planId,
      job.taskId,
      "d".repeat(64),
    ],
  );
  return planId;
}

async function deleteCoordination(fixture: WorkerFixture) {
  for (const table of ["coordination_lanes", "coordination_plans"]) {
    await fixture.pgDatabase.query(
      `delete from bakery.${table} where organization_id = $1`,
      [fixture.organizationId],
    );
  }
}

function cancelPlan(fixture: WorkerFixture, planId: string) {
  return withPgTransaction(
    fixture.pgDatabase,
    (transaction) =>
      cancelCoordinationPlanCommand(
        {
          request: new Request("http://test/"),
          params: { id: planId },
          requestId: crypto.randomUUID(),
          traceId: crypto.randomUUID(),
          signal: new AbortController().signal,
          transaction,
          authority: {
            organizationId: fixture.organizationId,
            subject: { principalId: fixture.principalId },
          },
          commandMetadata: {},
        } as unknown as ActionContext,
        {},
      ),
  );
}

Deno.test("a step's session is interrupted when its plan lane is canceled with no live worker", () =>
  withWorkerFixture(async (fixture) => {
    const job = await seededFromStarting(fixture);
    try {
      const planId = await laneOfPlan(fixture, job);
      await cancelPlan(fixture, planId);
      assertEquals(await sessionStatus(fixture, job.sessionId), "interrupted");
    } finally {
      await deleteCoordination(fixture);
    }
  }));
