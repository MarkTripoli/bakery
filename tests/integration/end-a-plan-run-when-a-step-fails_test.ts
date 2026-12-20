import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { closeWorkerStep } from "../../apps/server/src/modules/execution/step-finalize.ts";
import { endPlanRunAfterStepFailure } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { readRunEndReason } from "../../apps/server/src/modules/workflow-adapter/limit-stop.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { audit, seedPlanRun, setRow, state } from "../helpers/plan-run.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { compiled, noop } from "../helpers/workflow-interpreter.ts";

const chain = () =>
  compiled([
    noop("first"),
    noop("second", { needs: ["first"], with: { carried: "$step.first.n" } }),
  ]);

const repeating = () =>
  compiled([{
    id: "loop",
    repeat: {
      max: 3,
      seed: { currentCandidate: { n: 0 } },
      until: "$repeat.currentCandidate.n >= 2",
      steps: [noop("bump", { with: { n: "$repeat.currentCandidate.n" } })],
      outputs: { currentCandidate: { n: "$step.loop.bump.next" } },
    },
  }, noop("report", { with: { outcome: "$step.loop.outcome" } })]);

test("a failed build step ends the run at once and names the step as its reason", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    await setRow(fixture, seeded, seeded.firstKey, "failed");
    const ended = await withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        endPlanRunAfterStepFailure(transaction, seeded.job.runId),
    );
    assertEquals(ended, true);
    const end = await state(fixture, seeded);
    assertEquals(end.run.status, "failed");
    assertEquals(end.run.owner, null);
    assertEquals(end.task.status, "failed");
    const reason = await withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        readRunEndReason(transaction, fixture.organizationId, {
          id: seeded.job.runId,
          status: "failed",
        }),
    );
    assertEquals(reason?.code, "step_halted");
    assertEquals(reason?.stepKey, seeded.firstKey);
  }));

test("a worker reporting a failed step ends the plan run in the same transaction", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    await withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        closeWorkerStep(transaction, "agent.model", {
          finished: {
            organizationId: fixture.organizationId,
            id: crypto.randomUUID(),
            jobId: seeded.job.jobId,
          },
          status: "failed",
          input: { fault: { code: "BUILD_FAILED", retryable: false } },
          principalId: fixture.principalId,
          metadata: {
            requestId: crypto.randomUUID(),
            traceId: crypto.randomUUID(),
          },
          runStepId: seeded.job.runStepId,
        }),
    );
    const end = await state(fixture, seeded);
    assertEquals(end.run.status, "failed");
    assertEquals(end.task.status, "failed");
    assertEquals(await audit(fixture, seeded), ["step_halted"]);
  }));

test("a run that is already failed is left as it is when the fallback looks at it again", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    await setRow(fixture, seeded, seeded.firstKey, "failed");
    await withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        endPlanRunAfterStepFailure(transaction, seeded.job.runId),
    );
    const again = await withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        endPlanRunAfterStepFailure(transaction, seeded.job.runId),
    );
    assertEquals(again, false);
    assertEquals((await state(fixture, seeded)).run.status, "failed");
    assertEquals(await audit(fixture, seeded), ["step_halted"]);
  }));

test("a failed repeat iteration does not end the run", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await repeating());
    await setRow(fixture, seeded, seeded.firstKey, "failed");
    const ended = await withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        endPlanRunAfterStepFailure(transaction, seeded.job.runId),
    );
    assertEquals(ended, false);
    assertEquals((await state(fixture, seeded)).run.status, "running");
  }));
