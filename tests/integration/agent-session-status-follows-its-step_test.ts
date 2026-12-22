import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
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
  workerRequest,
} from "../helpers/worker-execution.ts";
import { withPgTransaction } from "../../packages/persistence/src/postgres.ts";
import {
  markJobAssignmentPayloadInvalid,
  reclaimExpiredAttempts,
} from "../../packages/persistence/src/attempts.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { cancelCoordinationPlanCommand } from "../../apps/server/src/modules/work/coordination-command.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import {
  apiCall,
  createPresetTask,
  expectJson,
  presetBudgetEnv,
  presetBudgetPolicy,
  seedFundedCodingAgent,
  seedPresetRepository,
  startPresetRun,
} from "../helpers/fixed-coding-preset.ts";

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

test("a step's session turns active when a worker claims the step and finished when its result lands", () =>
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

test("a step's session is failed when its step fails for good", () =>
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

async function openOutput(
  fixture: WorkerFixture,
  worker: Awaited<ReturnType<typeof registeredWorker>>,
  assignment: Awaited<ReturnType<typeof claimAssignment>>,
): Promise<Response> {
  const protocolVersion = (await fixture.pgDatabase.query<{ version: number }>(
    "select protocol_version as version from bakery.worker_hosts where id = $1",
    [worker.registration.workerHostId],
  )).rows[0]?.version;
  assert(protocolVersion !== undefined);
  return await workerRequest(
    fixture,
    worker.credential,
    `/v1/worker/attempts/${assignment.attemptId}/output-bindings`,
    {
      leaseToken: assignment.leaseToken,
      fence: assignment.fence,
      workerSessionId: worker.registration.workerSessionId,
      workerSessionGeneration: worker.registration.workerSessionGeneration,
    },
    {
      idempotencyKey: crypto.randomUUID(),
      headers: {
        "X-Bakery-Worker-Protocol-Version": String(protocolVersion),
      },
    },
  );
}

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

test("a step's session is failed when its lease lapses with no attempts left", () =>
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

test("a step whose lease lapses for good closes its output, so its messages stay readable (#2257)", () =>
  withWorkerFixture(async (fixture) => {
    const { worker, job, assignment } = await claimedFromStarting(
      fixture,
      "issue2257-output-lease-exhausted",
    );
    const opened = await openOutput(fixture, worker, assignment);
    assertEquals(opened.status, 200, await opened.clone().text());
    const binding = await opened.json() as { sessionId: string };
    await fixture.pgDatabase.query(
      "update bakery.jobs set max_attempts = 1 where id = $1",
      [job.jobId],
    );
    await lapseLease(fixture, assignment.attemptId);
    assertEquals(await sessionStatus(fixture, job.sessionId), "failed");
    const stream = (await fixture.pgDatabase.query<{
      closed: boolean;
      archive_failure: string | null;
      history_expires_at: Date | null;
    }>(
      `select closed, archive_failure, history_expires_at
         from bakery.session_output_streams where id = $1`,
      [binding.sessionId],
    )).rows[0];
    assertEquals(stream?.closed, true);
    assertEquals(stream?.archive_failure, "finalization_authority_unavailable");
    assert(stream?.history_expires_at !== null);
  }));

test("a step's session is interrupted when its run is canceled while waiting for a retry", () =>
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

test("a step's session is interrupted when its run is canceled and the worker never answers", () =>
  withWorkerFixture(async (fixture) => {
    const { job, assignment } = await claimedFromStarting(
      fixture,
      "issue423-session-cancel-silent",
    );
    await cancelRun(fixture, job.runId);
    await lapseLease(fixture, assignment.attemptId);
    assertEquals(await sessionStatus(fixture, job.sessionId), "interrupted");
  }));

test("a step's session is interrupted when its run is canceled and the worker answers canceled", () =>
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

test("a step's session is failed when its queued assignment payload is invalid", () =>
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

test("a step's session is failed when the engine fails its step", () =>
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
  const repositoryId = (await fixture.pgDatabase.query<{
    repository_id: string;
  }>(
    "select repository_id from bakery.tasks where organization_id = $1 and id = $2",
    [fixture.organizationId, job.taskId],
  )).rows[0].repository_id;
  const parentTaskId = crypto.randomUUID();
  const conversationId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.conversations (id, organization_id, application_id, repository_id, title, created_by)
     values ($1, $2, $3, $4, 'issue423 parent', $5)`,
    [
      conversationId,
      fixture.organizationId,
      job.applicationId,
      repositoryId,
      fixture.principalId,
    ],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.tasks (id, organization_id, application_id, repository_id, conversation_id, title, description, task_type, status, priority, created_by)
     values ($1, $2, $3, $4, $5, 'issue423 parent', '', 'epic', 'draft', 50, $6)`,
    [
      parentTaskId,
      fixture.organizationId,
      job.applicationId,
      repositoryId,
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
    `insert into bakery.coordination_lanes (organization_id, application_id, plan_id, lane_key, position, repository_id, child_task_id, prerequisites, declared_outputs, lane_digest, status)
     values ($1, $2, $3, 'lane-0', 0, $4, $5, '{}'::text[], '[]'::jsonb, $6, 'ready')`,
    [
      fixture.organizationId,
      job.applicationId,
      planId,
      repositoryId,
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

test("a step's session is interrupted when its plan lane is canceled with no live worker", () =>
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

type PresetFixture = Parameters<Parameters<typeof withWorkerFixture>[0]>[0];

async function queuedStepWithStartingSession(fixture: PresetFixture) {
  const agent = await seedFundedCodingAgent(
    fixture,
    fixture,
    "issue423-session-takeover",
  );
  const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
    agentVersionId: agent,
  });
  const task = await createPresetTask(fixture, fixture, repository);
  const run = await expectJson<{ id: string }>(
    await startPresetRun(fixture, fixture, task, repository),
    201,
  );
  const workflow = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 1,
    budgetPolicy: presetBudgetPolicy,
  });
  const owner = await workflow.acquireEngineOwner(
    run.id,
    crypto.randomUUID(),
    60_000,
  );
  assert(owner);
  const key = await workflow.findNext(run.id, owner);
  assert(key !== undefined, "the run has a first step");
  const admission = await workflow.admit(key, owner);
  assert(admission.jobId, "the first step is admitted with a job");
  await fixture.pgDatabase.query(
    `insert into bakery.agent_sessions (
       organization_id, run_step_id, conversation_id, agent_version_id,
       harness, status
     )
     select job.organization_id, job.run_step_id, task.conversation_id,
            coalesce(job.agent_version_id, $2), 'codex', 'starting'
       from bakery.jobs job
       join bakery.run_steps step
         on step.organization_id = job.organization_id and step.id = job.run_step_id
       join bakery.workflow_runs run
         on run.organization_id = step.organization_id and run.id = step.run_id
       join bakery.tasks task
         on task.organization_id = run.organization_id and task.id = run.task_id
      where job.id = $1
        and not exists (
          select 1 from bakery.agent_sessions existing
           where existing.organization_id = job.organization_id
             and existing.run_step_id = job.run_step_id
        )`,
    [admission.jobId, agent],
  );
  const session = await fixture.pgDatabase.query<
    { id: string; status: string; taskId: string }
  >(
    `select session.id, session.status, run.task_id as "taskId"
       from bakery.jobs job
       join bakery.agent_sessions session
         on session.organization_id = job.organization_id
        and session.run_step_id = job.run_step_id
       join bakery.run_steps step
         on step.organization_id = job.organization_id and step.id = job.run_step_id
       join bakery.workflow_runs run
         on run.organization_id = step.organization_id and run.id = step.run_id
      where job.id = $1`,
    [admission.jobId],
  );
  assertEquals(session.rows.length, 1);
  assertEquals(session.rows[0].status, "starting");
  return {
    runId: run.id,
    stepKey: key.stepKey,
    sessionId: session.rows[0].id,
    taskId: session.rows[0].taskId,
  };
}

async function artifactVersionOf(fixture: PresetFixture, taskId: string) {
  const artifact = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.artifacts (organization_id, task_id, artifact_type, name)
     values ($1, $2, 'brief', $3) returning id`,
    [
      fixture.organizationId,
      taskId,
      `issue423-takeover-${crypto.randomUUID()}`,
    ],
  );
  const version = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.artifact_versions (
       organization_id, artifact_id, task_id, author_id, revision, content,
       sha256, size_bytes, media_type
     ) values ($1, $2, $3, $4, 1, $5, $6, 3, 'application/json')
     returning id`,
    [
      fixture.organizationId,
      artifact.rows[0].id,
      taskId,
      fixture.principalId,
      new Uint8Array([1, 2, 3]),
      "ab".repeat(32),
    ],
  );
  return { artifactId: artifact.rows[0].id, versionId: version.rows[0].id };
}

test("a step's session is finished when a person takes over and completes its queued step", () =>
  withWorkerFixture(async (fixture) => {
    const step = await queuedStepWithStartingSession(fixture);
    const artifact = await artifactVersionOf(fixture, step.taskId);
    const response = await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/runs/${step.runId}/steps/${step.stepKey}/takeover`,
      {
        body: {
          mode: "complete",
          artifactId: artifact.artifactId,
          versionId: artifact.versionId,
          reason: "The agent was stuck; I wrote the brief.",
        },
      },
    );
    assertEquals(response.status, 201, await response.text());
    assertEquals(await sessionStatus(fixture, step.sessionId), "finished");
  }, { env: presetBudgetEnv }));
