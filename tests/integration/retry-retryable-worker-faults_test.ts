import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import {
  claimAssignment,
  postWorkerResult,
  type RegisteredWorker,
  resultBody,
  withWorkerFixture,
  type WorkerAssignment,
} from "../helpers/worker-execution/scenarios.ts";
import { errorFault } from "../../apps/worker/src/supervisor-support.ts";
import { seedEligibleNonmodelJob } from "../helpers/worker-execution/nonmodel-job.ts";
import { rm } from "node:fs/promises";
import { makeTempDir } from "../helpers/temp.ts";
import { batch, clientFor, event } from "../helpers/output-ingestion.ts";
import {
  fastSleep,
  supervisorConfig,
  waitForCondition,
} from "../helpers/worker-execution/recovery-support.ts";
import {
  WorkerApiClient,
  WorkerRequestError,
} from "../../apps/worker/src/client.ts";
import type { WorkerExecutor } from "../../apps/worker/src/executor.ts";
import { RegistrationStore } from "../../apps/worker/src/registration.ts";
import { EventSpool } from "../../apps/worker/src/spool.ts";
import { WorkerSupervisor } from "../../apps/worker/src/supervisor.ts";
import {
  adminRequest,
  expireAndSupersedeAttempt,
  readExecutionState,
  registeredWorker,
  seedFundedModelJob,
  type WorkerFixture,
  workerFixtureCapabilities,
  workerRequest,
} from "../helpers/worker-execution.ts";

function fault(retryable: boolean, code = "CLAUDE_HARNESS_TIMEOUT") {
  return {
    type: "about:blank",
    title: "Harness timed out",
    status: 504,
    detail: "The harness hit its time limit.",
    code,
    requestId: crypto.randomUUID(),
    retryable,
  };
}

async function failAttempt(
  fixture: WorkerFixture,
  worker: RegisteredWorker,
  assignment: WorkerAssignment,
  retryable: boolean,
  code?: string,
): Promise<Response> {
  return await postWorkerResult(
    fixture,
    worker,
    assignment,
    resultBody(assignment, {
      status: "failed",
      fault: fault(retryable, code),
    }),
    crypto.randomUUID(),
  );
}

async function lifecycle(
  fixture: WorkerFixture,
  job: { jobId: string; runId: string; taskId: string },
) {
  const row = (await fixture.pgDatabase.query<{
    jobStatus: string;
    runStatus: string;
    stepStatus: string;
    taskStatus: string;
    maxAttempts: number;
  }>(
    `select job.status as "jobStatus", run.status as "runStatus",
            step.status as "stepStatus", task.status as "taskStatus",
            job.max_attempts as "maxAttempts"
       from bakery.jobs job
       join bakery.run_steps step on step.id = job.run_step_id
       join bakery.workflow_runs run on run.id = step.run_id
       join bakery.tasks task on task.id = run.task_id
      where job.id = $1 and run.id = $2 and task.id = $3`,
    [job.jobId, job.runId, job.taskId],
  )).rows[0];
  assert(row !== undefined);
  return row;
}

async function jobEventCount(
  fixture: WorkerFixture,
  jobId: string,
  eventType: string,
): Promise<number> {
  return Number(
    (await fixture.pgDatabase.query<{ count: string }>(
      `select count(*)::text as count from bakery.domain_events
      where organization_id = $1 and aggregate_id = $2 and event_type = $3`,
      [fixture.organizationId, jobId, eventType],
    )).rows[0]?.count,
  );
}

async function intentStatuses(
  fixture: WorkerFixture,
  runId: string,
): Promise<string[]> {
  return (await fixture.pgDatabase.query<{ status: string }>(
    `select status from bakery.budget_action_intents
      where organization_id = $1 and run_id = $2`,
    [fixture.organizationId, runId],
  )).rows.map((row) => row.status);
}

test("a retryable fault on attempt 1 requeues the job under a new fence", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "retry-fault-attempt-one",
    });
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    assertEquals((await lifecycle(fixture, job)).maxAttempts, 3);
    const first = await claimAssignment(fixture, worker);
    assertEquals(first.jobId, job.jobId);
    const heldBefore = await intentStatuses(fixture, job.runId);

    const response = await failAttempt(fixture, worker, first, true);
    assertEquals(response.status, 200);

    const state = await readExecutionState(fixture.pgDatabase, job.jobId);
    assertEquals(state.job.status, "queued");
    assertEquals(
      BigInt(state.job.currentFence),
      BigInt(first.fence) + 1n,
    );
    assertEquals(state.attempts.map((attempt) => attempt.status), ["failed"]);
    assertEquals(await lifecycle(fixture, job), {
      jobStatus: "queued",
      runStatus: "running",
      stepStatus: "running",
      // The fixture seeds the task as queued; a retry must not fail it.
      taskStatus: "queued",
      maxAttempts: 3,
    });
    assert(await jobEventCount(fixture, job.jobId, "job.updated") > 0);
    assertEquals(await jobEventCount(fixture, job.jobId, "job.completed"), 0);
    // No usage was reported, so the budget hold survives for the re-claim.
    assertEquals(await intentStatuses(fixture, job.runId), heldBefore);
    assert(heldBefore.every((status) => status === "held"));

    const second = await claimAssignment(fixture, worker);
    assertEquals(second.jobId, job.jobId);
    // The requeue bumped the fence and the claim bumped it again.
    assertEquals(BigInt(second.fence), BigInt(first.fence) + 2n);
  }));

test("the third retryable timeout is terminal with the timeout reason", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "retry-fault-attempt-three",
    });
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const fences: string[] = [];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const assignment = await claimAssignment(fixture, worker);
      assertEquals(assignment.jobId, job.jobId);
      fences.push(assignment.fence);
      assertEquals(
        (await failAttempt(fixture, worker, assignment, true)).status,
        200,
      );
      const status = (await lifecycle(fixture, job)).jobStatus;
      assertEquals(status, attempt < 3 ? "queued" : "failed");
    }
    assertEquals(fences, ["1", "3", "5"]);

    const state = await readExecutionState(fixture.pgDatabase, job.jobId);
    assertEquals(
      state.attempts.map((attempt) => [attempt.fence, attempt.status]),
      [["1", "failed"], ["3", "failed"], ["5", "failed"]],
    );
    assertEquals(state.step.status, "failed");
    assertEquals(
      (state.step.error as { code?: string }).code,
      "CLAUDE_HARNESS_TIMEOUT",
    );
    assertEquals(await lifecycle(fixture, job), {
      jobStatus: "failed",
      runStatus: "failed",
      stepStatus: "failed",
      taskStatus: "failed",
      maxAttempts: 3,
    });

    const claimKey = crypto.randomUUID();
    const fourth = await workerRequest(
      fixture,
      worker.credential,
      "/v1/worker/claims",
      {
        claimKey,
        workerHostId: worker.registration.workerHostId,
        capabilities: workerFixtureCapabilities,
      },
      { idempotencyKey: claimKey },
    );
    assertEquals(fourth.status, 204);

    const attempts = await adminRequest(
      fixture,
      `/v1/jobs/${job.jobId}/attempts?taskId=${job.taskId}`,
      undefined,
      { method: "GET" },
    );
    assertEquals(attempts.status, 200);
    const page = await attempts.json() as {
      items: Array<{ outcome: { reasonCode: string | null } }>;
    };
    assertEquals(page.items.length, 3);
    for (const item of page.items) {
      assertEquals(item.outcome.reasonCode, "timeout");
    }
  }));

test("a non-retryable fault is terminal on attempt 1", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "retry-fault-non-retryable",
    });
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const assignment = await claimAssignment(fixture, worker);
    assertEquals(
      (await failAttempt(fixture, worker, assignment, false)).status,
      200,
    );
    const state = await readExecutionState(fixture.pgDatabase, job.jobId);
    assertEquals(state.attempts.length, 1);
    assertEquals(await lifecycle(fixture, job), {
      jobStatus: "failed",
      runStatus: "failed",
      stepStatus: "failed",
      taskStatus: "failed",
      maxAttempts: 3,
    });
  }));

test("a retryable fault with max_attempts 1 is terminal outside a build or review step", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "retry-fault-single-attempt",
    });
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
      { maxAttempts: 1 },
    );
    const assignment = await claimAssignment(fixture, worker);
    await fixture.pgDatabase.query(
      `update bakery.jobs set action = 'delivery.open_pull_request'
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, job.jobId],
    );
    assertEquals(
      (await failAttempt(fixture, worker, assignment, true)).status,
      200,
    );
    assertEquals(await lifecycle(fixture, job), {
      jobStatus: "failed",
      runStatus: "failed",
      stepStatus: "failed",
      taskStatus: "failed",
      maxAttempts: 1,
    });
  }));

async function readyNow(fixture: WorkerFixture, jobId: string) {
  await fixture.pgDatabase.query(
    `update bakery.jobs set available_at = clock_timestamp()
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, jobId],
  );
}

for (
  const [step, action] of [
    ["build", "harness.implement"],
    ["fix", "harness.repair"],
    ["review", "review.independent"],
    ["verify", "agent.freeform"],
  ] as const
) {
  test(`a retryable fault on the only attempt of a ${step} step is retried twice after a pause the engine waits out, then is terminal (#2127)`, () =>
    withWorkerFixture(async (fixture) => {
      const worker = await registeredWorker(fixture, {
        name: `retry-step-fault-${step}`,
      });
      const job = await seedFundedModelJob(
        fixture.pgDatabase,
        fixture.organizationId,
        fixture.principalId,
        { maxAttempts: 1 },
      );
      const setAction = async (name: string) =>
        await fixture.pgDatabase.query(
          `update bakery.jobs set action = $3
            where organization_id = $1 and id = $2`,
          [fixture.organizationId, job.jobId, name],
        );
      const repository = createBakeryPostgresWorkflowRepository({
        database: fixture.pgDatabase,
        maxAttempts: 1,
      });
      const key = {
        runId: job.runId,
        stepKey: "worker",
        iteration: 0,
        actionVersion: job.workflowVersionId,
      };
      const heldBefore = await intentStatuses(fixture, job.runId);
      const statuses: string[] = [];
      const delays: number[] = [];
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        await readyNow(fixture, job.jobId);
        await setAction("harness.implement");
        const assignment = await claimAssignment(fixture, worker);
        assertEquals(assignment.jobId, job.jobId);
        await setAction(action);
        assertEquals(
          (await failAttempt(
            fixture,
            worker,
            assignment,
            true,
            "CLAUDE_HARNESS_CONTEXT_UNREADABLE",
          )).status,
          200,
        );
        const now = await lifecycle(fixture, job);
        statuses.push(now.jobStatus);
        if (now.jobStatus === "queued") {
          assertEquals(now.runStatus, "running");
          assertEquals(await intentStatuses(fixture, job.runId), heldBefore);
          const state = await repository.read(key);
          assert(state !== undefined && state !== null);
          assertEquals(state.terminalFailure, undefined);
          assertEquals(state.admission?.terminal, false);
          assert(state.nextRetryAt !== undefined);
          delays.push(
            Math.round((state.nextRetryAt.getTime() - Date.now()) / 10_000) *
              10,
          );
        }
      }
      assertEquals(statuses, ["queued", "queued", "failed"]);
      assertEquals(delays, [30, 30]);
      assertEquals(await lifecycle(fixture, job), {
        jobStatus: "failed",
        runStatus: "failed",
        stepStatus: "failed",
        taskStatus: "failed",
        maxAttempts: 3,
      });
    }));
}

test("a missing-commit fault on the only attempt is retried with one more attempt (#2009)", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "retry-fault-placement",
    });
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
      { maxAttempts: 1 },
    );
    const assignment = await claimAssignment(fixture, worker);
    assertEquals(
      (await failAttempt(
        fixture,
        worker,
        assignment,
        true,
        "CHECK_REVISION_UNAVAILABLE",
      )).status,
      200,
    );
    assertEquals(await lifecycle(fixture, job), {
      jobStatus: "queued",
      runStatus: "running",
      stepStatus: "running",
      taskStatus: "queued",
      maxAttempts: 2,
    });
    assertEquals((await claimAssignment(fixture, worker)).jobId, job.jobId);
  }));

test("a missing-commit fault stops being retried after three extra attempts (#2009)", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "retry-fault-placement-limit",
    });
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
      { maxAttempts: 1 },
    );
    const statuses: string[] = [];
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const assignment = await claimAssignment(fixture, worker);
      assertEquals(assignment.jobId, job.jobId);
      assertEquals(
        (await failAttempt(
          fixture,
          worker,
          assignment,
          true,
          "CHECK_REVISION_UNAVAILABLE",
        )).status,
        200,
      );
      statuses.push((await lifecycle(fixture, job)).jobStatus);
    }
    assertEquals(statuses, ["queued", "queued", "queued", "failed"]);
    assertEquals((await lifecycle(fixture, job)).maxAttempts, 4);
  }));

test("a check job that cannot find its commit goes back to the queue under a higher fence and another machine claims it (#2147)", () =>
  withWorkerFixture(async (fixture) => {
    const first = await registeredWorker(fixture, {
      name: "retry-check-first-machine",
    });
    const second = await registeredWorker(fixture, {
      name: "retry-check-second-machine",
    });
    const job = await seedEligibleNonmodelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    await fixture.pgDatabase.query(
      `update bakery.jobs set max_attempts = 1
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, job.jobId],
    );
    const claimed = await claimAssignment(fixture, first, {
      supportedActions: ["quality.check"],
    });
    assertEquals(claimed.jobId, job.jobId);
    assertEquals(
      (await failAttempt(
        fixture,
        first,
        claimed,
        true,
        "CHECK_REVISION_UNAVAILABLE",
      )).status,
      200,
    );

    const state = await readExecutionState(fixture.pgDatabase, job.jobId);
    assertEquals(state.job.status, "queued");
    assert(BigInt(state.job.currentFence) > BigInt(claimed.fence));
    assertEquals(state.attempts.map((attempt) => attempt.status), ["failed"]);
    const queued = await lifecycle(fixture, job);
    assertEquals(queued.jobStatus, "queued");
    assertEquals(queued.runStatus, "running");
    assert(queued.stepStatus !== "failed");
    assertEquals(queued.maxAttempts, 2);

    const again = await claimAssignment(fixture, second, {
      supportedActions: ["quality.check"],
    });
    assertEquals(again.jobId, job.jobId);
    assert(BigInt(again.fence) > BigInt(claimed.fence));
    const claimedAgain = await lifecycle(fixture, job);
    assertEquals(claimedAgain.jobStatus, "leased");
    assertEquals(claimedAgain.runStatus, "running");
  }));

test("an artifact publish fault on the only attempt is retried with one more attempt (#2032)", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "retry-fault-artifact-publish",
    });
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
      { maxAttempts: 1 },
    );
    const assignment = await claimAssignment(fixture, worker);
    assertEquals(
      (await failAttempt(
        fixture,
        worker,
        assignment,
        true,
        "ARTIFACT_PUBLISH_UNAVAILABLE",
      )).status,
      200,
    );
    assertEquals(await lifecycle(fixture, job), {
      jobStatus: "queued",
      runStatus: "running",
      stepStatus: "running",
      taskStatus: "queued",
      maxAttempts: 2,
    });
    assertEquals((await claimAssignment(fixture, worker)).jobId, job.jobId);
  }));

test("a busy fault requeues the job with a growing delay and shares the placement limit", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "retry-fault-busy-backoff",
    });
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
      { maxAttempts: 1 },
    );
    const delays: number[] = [];
    const statuses: string[] = [];
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await fixture.pgDatabase.query(
        `update bakery.jobs set available_at = clock_timestamp()
          where organization_id = $1 and id = $2`,
        [fixture.organizationId, job.jobId],
      );
      const assignment = await claimAssignment(fixture, worker);
      assertEquals(assignment.jobId, job.jobId);
      assertEquals(
        (await failAttempt(
          fixture,
          worker,
          assignment,
          true,
          "CLAUDE_HARNESS_BUSY",
        )).status,
        200,
      );
      statuses.push((await lifecycle(fixture, job)).jobStatus);
      if (attempt < 4) {
        const wait = (await fixture.pgDatabase.query<{ seconds: number }>(
          `select extract(epoch from (available_at - clock_timestamp()))
                    ::double precision as seconds
             from bakery.jobs where organization_id = $1 and id = $2`,
          [fixture.organizationId, job.jobId],
        )).rows[0]?.seconds;
        assert(wait !== undefined);
        delays.push(Math.round(wait / 10) * 10);
        const claimKey = crypto.randomUUID();
        const early = await workerRequest(
          fixture,
          worker.credential,
          "/v1/worker/claims",
          {
            claimKey,
            workerHostId: worker.registration.workerHostId,
            capabilities: workerFixtureCapabilities,
          },
          { idempotencyKey: claimKey },
        );
        assertEquals(early.status, 204);
      }
    }
    assertEquals(statuses, ["queued", "queued", "queued", "failed"]);
    assertEquals(delays, [30, 90, 180]);
    const state = await readExecutionState(fixture.pgDatabase, job.jobId);
    assertEquals(state.step.status, "failed");
    assertEquals(
      (state.step.error as { code?: string }).code,
      "CLAUDE_HARNESS_BUSY",
    );
    assertEquals((await lifecycle(fixture, job)).runStatus, "failed");
  }));

test("a busy fault is requeued at once while another machine is online", () =>
  withWorkerFixture(async (fixture) => {
    const busy = await registeredWorker(fixture, {
      name: "retry-fault-busy-machine",
    });
    const other = await registeredWorker(fixture, {
      name: "retry-fault-other-machine",
    });
    await fixture.pgDatabase.query(
      `update bakery.worker_hosts set last_heartbeat_at = clock_timestamp()
        where organization_id = $1 and id = any($2::uuid[])`,
      [fixture.organizationId, [
        busy.registration.workerHostId,
        other.registration.workerHostId,
      ]],
    );
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
      { maxAttempts: 1 },
    );
    const assignment = await claimAssignment(fixture, busy);
    assertEquals(
      (await failAttempt(
        fixture,
        busy,
        assignment,
        true,
        "CLAUDE_HARNESS_BUSY",
      )).status,
      200,
    );
    assertEquals((await lifecycle(fixture, job)).jobStatus, "queued");
    const ready = (await fixture.pgDatabase.query<{ ready: boolean }>(
      `select available_at <= clock_timestamp() as ready
         from bakery.jobs where organization_id = $1 and id = $2`,
      [fixture.organizationId, job.jobId],
    )).rows[0]?.ready;
    assertEquals(ready, true);
    assertEquals((await claimAssignment(fixture, other)).jobId, job.jobId);
  }));

test("a retryable fault after a cancel request is not requeued", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "retry-fault-after-cancel",
    });
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const assignment = await claimAssignment(fixture, worker);
    await fixture.pgDatabase.query(
      `update bakery.jobs set cancel_requested_at = current_timestamp
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, job.jobId],
    );
    const response = await failAttempt(fixture, worker, assignment, true);
    assertEquals(response.status, 409);
    assertEquals((await response.json()).code, "CANCEL_REQUESTED");
    assert((await lifecycle(fixture, job)).jobStatus !== "queued");
  }));

test("the workflow engine reads a requeued job after a retryable failure as not terminal", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "retry-fault-engine-read",
    });
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const key = {
      runId: job.runId,
      stepKey: "worker",
      iteration: 0,
      actionVersion: job.workflowVersionId,
    };
    const repository = createBakeryPostgresWorkflowRepository({
      database: fixture.pgDatabase,
      maxAttempts: 3,
    });
    const assignment = await claimAssignment(fixture, worker);
    assertEquals(
      (await failAttempt(fixture, worker, assignment, true)).status,
      200,
    );
    const state = await repository.read(key);
    assert(state !== undefined && state !== null);
    // The failed last attempt of a queued job is a retry, not the step end.
    assertEquals(state.terminalFailure, undefined);
    assertEquals(state.attempts, 1);
    assertEquals(state.liveAttempts, 0);
    assertEquals(state.admission?.terminal, false);
    assertEquals(state.admission?.jobId, job.jobId);
  }));

async function openOutput(
  fixture: WorkerFixture,
  worker: RegisteredWorker,
  assignment: WorkerAssignment,
): Promise<Response> {
  const protocolVersion = (await fixture.pgDatabase.query<{ version: number }>(
    `select protocol_version as version from bakery.worker_hosts where id = $1`,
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

test("a retried attempt binds output to the stream the failed attempt left open", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "retry-fault-output-binding",
    });
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const first = await claimAssignment(fixture, worker);
    const opened = await openOutput(fixture, worker, first);
    assertEquals(opened.status, 200);
    const firstBinding = await opened.json() as { sessionId: string };

    // The worker leaves the stream open for a failure the server will retry.
    assertEquals((await failAttempt(fixture, worker, first, true)).status, 200);
    assertEquals((await lifecycle(fixture, job)).jobStatus, "queued");
    const stream = (await fixture.pgDatabase.query<{ closed: boolean }>(
      `select closed from bakery.session_output_streams where id = $1`,
      [firstBinding.sessionId],
    )).rows[0];
    assertEquals(stream?.closed, false);

    // The second attempt opens a new producer generation on the same stream.
    const second = await claimAssignment(fixture, worker);
    const reopened = await openOutput(fixture, worker, second);
    assertEquals(reopened.status, 200);
    const secondBinding = await reopened.json() as {
      sessionId: string;
      writerGeneration: string;
    };
    assertEquals(secondBinding.sessionId, firstBinding.sessionId);
    assertEquals(secondBinding.writerGeneration, "2");
  }));

test("a fenced attempt cannot write late and the retry writes to a successor of its closed stream (#2296)", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "restart-closed-output-stream",
    });
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const client = clientFor(fixture, worker.credential);
    const proofOf = (assignment: WorkerAssignment) => ({
      leaseToken: assignment.leaseToken,
      fence: assignment.fence,
      workerSessionId: worker.registration.workerSessionId,
      workerSessionGeneration: worker.registration.workerSessionGeneration,
    });
    const writeAndClose = async (assignment: WorkerAssignment) => {
      const proof = proofOf(assignment);
      const binding = (await client.openOutput(
        assignment.attemptId,
        proof,
        crypto.randomUUID(),
      )).value;
      await client.postEvents(assignment.attemptId, {
        ...proof,
        events: [event(await batch(binding))],
      });
      await client.closeOutput(assignment.attemptId, {
        ...proof,
        sessionId: binding.sessionId,
        writerGeneration: binding.writerGeneration,
        capture: "complete",
        reason: "clean-end",
      }, crypto.randomUUID());
      return binding.sessionId;
    };

    const first = await claimAssignment(fixture, worker);
    const closedStream = await writeAndClose(first);
    await expireAndSupersedeAttempt(fixture.pgDatabase, job.jobId);

    const late = await assertRejects(
      () =>
        client.openOutput(
          first.attemptId,
          proofOf(first),
          crypto.randomUUID(),
        ),
      WorkerRequestError,
    );
    assertEquals(late.code, "LEASE_FENCED");

    await readyNow(fixture, job.jobId);
    const second = await claimAssignment(fixture, worker);
    assertEquals(second.jobId, job.jobId);
    const successorStream = await writeAndClose(second);
    assert(successorStream !== closedStream);

    const completed = await postWorkerResult(
      fixture,
      worker,
      second,
      resultBody(second, {
        localSeq: "2",
        result: {
          headSha: "head",
          baseSha: "base",
          sessionId: job.sessionId,
          artifacts: [],
        },
      }),
      crypto.randomUUID(),
    );
    assertEquals(completed.status, 200);
    assertEquals((await lifecycle(fixture, job)).jobStatus, "completed");
  }));

test("a worker behind 60 s of 503 keeps its lease and completes its job (#2296)", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "restart-behind-proxy",
    });
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const directory = await makeTempDir({ prefix: "restart-behind-proxy-" });
    const registrationStore = new RegistrationStore(
      `${directory}/registration.json`,
    );
    await registrationStore.saveRegistered(
      worker.credential,
      worker.registration,
    );
    let recoversAt: number | undefined;
    const executor: WorkerExecutor = {
      capturesNativeOutput: true,
      supportedActions: ["harness.implement"],
      async execute(_assignment, _signal, output) {
        await output!.write("stdout", new TextEncoder().encode("done\n"));
        return {
          status: "completed",
          result: {
            headSha: "head",
            baseSha: "base",
            sessionId: job.sessionId,
            artifacts: [],
          },
        };
      },
    };
    const supervisor = new WorkerSupervisor({
      config: {
        ...supervisorConfig(directory),
        serverUrl: fixture.config.publicBaseUrl,
      },
      client: new WorkerApiClient({
        baseUrl: fixture.config.publicBaseUrl,
        credential: worker.credential,
        logger: () => {},
        fetcher: async (input, init) => {
          if (new URL(String(input)).pathname.endsWith("/output-bindings")) {
            recoversAt ??= Date.now() + 60_000;
          }
          if (recoversAt !== undefined && Date.now() < recoversAt) {
            return Response.json(
              {
                code: "DEPENDENCY_UNAVAILABLE",
                detail: "Bakery is restarting",
              },
              { status: 503 },
            );
          }
          return await fixture.app.fetch(new Request(input, init));
        },
      }),
      registrationStore,
      spool: await EventSpool.open({
        path: `${directory}/spool.json`,
        maxRecords: 100,
        maxBytes: 1024 * 1024,
      }),
      executor,
      sleep: fastSleep,
    });
    const running = supervisor.run();
    try {
      await waitForCondition(
        async () =>
          ["completed", "failed"].includes(
            (await lifecycle(fixture, job)).jobStatus,
          ),
        "RESTARTED_JOB_SETTLED",
        120_000,
      );
      assertEquals((await lifecycle(fixture, job)).jobStatus, "completed");
      const state = await readExecutionState(fixture.pgDatabase, job.jobId);
      assertEquals(state.attempts.map((attempt) => attempt.fence), ["1"]);
    } finally {
      supervisor.requestStop("TEST_COMPLETE");
      await running;
      await rm(directory, { recursive: true });
    }
  }));

test("a terminal retryable failure still closes the output stream", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "retry-fault-terminal-close",
    });
    await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    let sessionId = "";
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const assignment = await claimAssignment(fixture, worker);
      const opened = await openOutput(fixture, worker, assignment);
      assertEquals(opened.status, 200);
      sessionId = (await opened.json() as { sessionId: string }).sessionId;
      assertEquals(
        (await failAttempt(fixture, worker, assignment, true)).status,
        200,
      );
    }
    const stream = (await fixture.pgDatabase.query<{
      closed: boolean;
      archive_failure: string | null;
    }>(
      `select closed, archive_failure from bakery.session_output_streams
        where id = $1`,
      [sessionId],
    )).rows[0];
    assertEquals(stream?.closed, true);
    // A close without finalization authority would lose the transcript and
    // record this failure; the terminal close must keep authority.
    assertEquals(stream?.archive_failure, null);
  }));

test("a worker request deadline on the only attempt of a verify step is retried within the step budget, then is terminal (#2153)", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "retry-worker-request-deadline",
    });
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
      { maxAttempts: 1 },
    );
    const setAction = async (name: string) =>
      await fixture.pgDatabase.query(
        `update bakery.jobs set action = $3
          where organization_id = $1 and id = $2`,
        [fixture.organizationId, job.jobId, name],
      );
    const statuses: string[] = [];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await readyNow(fixture, job.jobId);
      await setAction("harness.implement");
      const assignment = await claimAssignment(fixture, worker);
      assertEquals(assignment.jobId, job.jobId);
      await setAction("agent.freeform");
      const response = await postWorkerResult(
        fixture,
        worker,
        assignment,
        resultBody(assignment, {
          status: "failed",
          fault: errorFault(
            "WORKER_EXECUTION_FAILED",
            "The worker executor failed: WORKER_REQUEST_DEADLINE.",
            undefined,
            "WORKER_REQUEST_DEADLINE",
          ) as Record<string, unknown>,
        }),
        crypto.randomUUID(),
      );
      assertEquals(response.status, 200);
      const now = await lifecycle(fixture, job);
      statuses.push(now.jobStatus);
      if (now.jobStatus === "queued") assertEquals(now.runStatus, "running");
    }
    assertEquals(statuses, ["queued", "queued", "failed"]);
    const state = await readExecutionState(fixture.pgDatabase, job.jobId);
    assertEquals(
      (state.step.error as { code?: string }).code,
      "WORKER_EXECUTION_FAILED",
    );
    assertEquals((await lifecycle(fixture, job)).runStatus, "failed");
  }));
