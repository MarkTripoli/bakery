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
import { reclaimExpiredAttempts } from "../../packages/persistence/src/attempts.ts";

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
