import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { openAuthFixture } from "../helpers/auth.ts";
import {
  claimAssignment,
  postWorkerResult,
  resultBody,
  type WorkerAssignment,
  withWorkerFixture,
} from "../helpers/worker-execution/scenarios.ts";
import { readExecutionState } from "../helpers/worker-execution.ts";
import { seedCheckScenario } from "../helpers/deterministic-checks/finalizer-fixture.ts";

function publishUnavailable() {
  return {
    type: "about:blank",
    title: "Artifact publication is temporarily unavailable",
    status: 503,
    detail: "The artifact byte boundary could not be reached.",
    code: "ARTIFACT_PUBLISH_UNAVAILABLE",
    requestId: crypto.randomUUID(),
    retryable: true,
  };
}

test("a check cut off by a server restart is requeued and its retry saves the check result (#2018)", async () => {
  await withWorkerFixture(async (fixture) => {
    const restarted = await openAuthFixture();
    try {
      const afterRestart = { ...fixture, app: restarted.app };
      let first: WorkerAssignment | undefined;
      const scenario = await seedCheckScenario(fixture, {
        reclaim: async (claimed, worker) => {
          first = claimed;
          await fixture.pgDatabase.query(
            `update bakery.jobs set max_attempts = 1
              where organization_id = $1 and id = $2`,
            [fixture.organizationId, claimed.jobId],
          );
          const stepBefore =
            (await readExecutionState(fixture.pgDatabase, claimed.jobId))
              .step.status;

          const failed = await postWorkerResult(
            afterRestart,
            worker,
            claimed,
            resultBody(claimed, {
              status: "failed",
              fault: publishUnavailable(),
            }),
            crypto.randomUUID(),
          );
          assertEquals(failed.status, 200, await failed.clone().text());

          const requeued = await readExecutionState(
            fixture.pgDatabase,
            claimed.jobId,
          );
          assertEquals(requeued.job.status, "queued");
          assert(BigInt(requeued.job.currentFence) > BigInt(claimed.fence));
          assertEquals(requeued.attempts.map((attempt) => attempt.status), [
            "failed",
          ]);
          assertEquals(requeued.step.status, stepBefore);

          return await claimAssignment(afterRestart, worker, {
            supportedActions: ["quality.check"],
          });
        },
      });
      assert(first !== undefined);
      const second = scenario.assignment;
      assert(second.attemptId !== first.attemptId);
      assert(BigInt(second.fence) > BigInt(first.fence));
      assertEquals(await scenario.rows(), []);

      const { report } = await scenario.honest();
      const completed = await postWorkerResult(
        afterRestart,
        scenario.worker,
        second,
        resultBody(second, { result: report as Record<string, unknown> }),
        crypto.randomUUID(),
      );
      assertEquals(completed.status, 200, await completed.clone().text());

      const saved = await scenario.state();
      assertEquals(saved.job.status, "completed");
      assertEquals(saved.step.status, "completed");
      assertEquals(saved.step.output, report);
      assertEquals(
        saved.attempts.map((attempt) => attempt.status).sort(),
        ["completed", "failed"],
      );
      const rows = await scenario.rows();
      assertEquals(rows.length, report.observations.length);
      assert(rows.every((row) => row.attempt_id === second.attemptId));
      assert(rows.every((row) => row.fence === second.fence));
    } finally {
      await restarted.close();
    }
  });
});
