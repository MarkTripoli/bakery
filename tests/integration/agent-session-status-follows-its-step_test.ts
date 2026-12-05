import { assertEquals } from "@std/assert";
import {
  claimAssignment,
  postWorkerResult,
  resultBody,
  withWorkerFixture,
} from "../helpers/worker-execution/scenarios.ts";
import {
  registeredWorker,
  seedFundedModelJob,
  type WorkerFixture,
} from "../helpers/worker-execution.ts";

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
