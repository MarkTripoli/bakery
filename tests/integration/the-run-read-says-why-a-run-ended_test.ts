import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { readRunEndReason } from "../../apps/server/src/modules/workflow-adapter/limit-stop.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { appendAudit } from "../../packages/persistence/src/event-audit.ts";
import {
  type Seeded,
  seedPlanRun,
  setRow,
  state,
} from "../helpers/plan-run.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";
import { compiled, noop } from "../helpers/workflow-interpreter.ts";

const chain = () =>
  compiled([
    noop("first"),
    noop("second", { needs: ["first"], with: { carried: "$step.first.n" } }),
  ]);

async function endReasonOf(fixture: WorkerFixture, seeded: Seeded) {
  const { run } = await state(fixture, seeded);
  return await withPgTransaction(
    fixture.pgDatabase,
    (transaction) =>
      readRunEndReason(transaction, fixture.organizationId, {
        id: seeded.job.runId,
        status: run.status,
      }),
  );
}

async function endAudits(fixture: WorkerFixture, seeded: Seeded) {
  return (await fixture.pgDatabase.query<
    { operation: string; outcome: string; details: Record<string, unknown> }
  >(
    `select operation, outcome, details from bakery.audit_events
      where resource_id = $1
        and operation in ('workflow.plan_failed', 'workflow.plan_canceled')
      order by created_at, id`,
    [seeded.job.runId],
  )).rows;
}

async function haltOn(
  fixture: WorkerFixture,
  outcome: "failed" | "canceled",
): Promise<Seeded> {
  const seeded = await seedPlanRun(fixture, await chain());
  await setRow(fixture, seeded, seeded.firstKey, outcome);
  assertEquals(
    await seeded.repository.findNext(seeded.job.runId, seeded.owner),
    undefined,
  );
  return seeded;
}

test("a step that fails ends the run failed and the read names the halting step", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await haltOn(fixture, "failed");
    assertEquals((await state(fixture, seeded)).run.status, "failed");
    assertEquals(await endReasonOf(fixture, seeded), {
      code: "step_halted",
      stepKey: seeded.firstKey,
      stepOutcome: "failed",
    });
  }));

test("a canceled step ends the run canceled with a reason, audited as a cancel that succeeded", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await haltOn(fixture, "canceled");
    assertEquals((await state(fixture, seeded)).run.status, "canceled");
    assertEquals(await endAudits(fixture, seeded), [{
      operation: "workflow.plan_canceled",
      outcome: "succeeded",
      details: {
        code: "step_halted",
        runOutcome: "canceled",
        stepKey: seeded.firstKey,
        stepOutcome: "canceled",
      },
    }]);
    assertEquals(await endReasonOf(fixture, seeded), {
      code: "step_halted",
      stepKey: seeded.firstKey,
      stepOutcome: "canceled",
    });
  }));

test("a reopen after the end clears the reason", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await haltOn(fixture, "canceled");
    await withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        appendAudit(transaction, {
          organizationId: fixture.organizationId,
          principalId: null,
          operation: "runs.reopen",
          resourceType: "workflow_run",
          resourceId: seeded.job.runId,
          requestId: crypto.randomUUID(),
          traceId: crypto.randomUUID(),
          details: {},
        }),
    );
    assertEquals(await endReasonOf(fixture, seeded), null);
  }));

test("a plan that finishes has no end reason", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await chain());
    await setRow(fixture, seeded, seeded.firstKey, "completed", { n: 1 });
    const second = await seeded.repository.findNext(
      seeded.job.runId,
      seeded.owner,
    );
    await setRow(fixture, seeded, second?.stepKey ?? "", "completed", { n: 2 });
    await seeded.repository.findNext(seeded.job.runId, seeded.owner);
    assertEquals((await state(fixture, seeded)).run.status, "completed");
    assertEquals(await endReasonOf(fixture, seeded), null);
    assertEquals(await endAudits(fixture, seeded), []);
  }));
