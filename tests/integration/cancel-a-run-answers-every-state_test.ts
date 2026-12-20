import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { adminRequest } from "../helpers/worker-execution.ts";
import { seedPlanRun } from "../helpers/plan-run.ts";
import { compiled } from "../helpers/workflow-interpreter.ts";

type Fixture = Parameters<Parameters<typeof withWorkerFixture>[0]>[0];

async function cancel(fixture: Fixture, runId: string) {
  const response = await adminRequest(
    fixture,
    `/v1/runs/${runId}/controls`,
    { action: "cancel" },
    { idempotencyKey: crypto.randomUUID() },
  );
  return {
    status: response.status,
    body: JSON.parse(await response.text()) as Record<string, unknown>,
  };
}

test("cancel answers 2xx for a running run, 409 ALREADY_TERMINAL for an ended one and 404 for an unknown one", () =>
  withWorkerFixture(async (fixture) => {
    const document = await compiled([
      { id: "hold", wait: { duration: "1h" } },
    ], {});
    const seeded = await seedPlanRun(fixture, document, { inputs: {} });
    const runId = seeded.job.runId;

    const running = await cancel(fixture, runId);
    assertEquals([running.status, running.body.status], [201, "canceled"]);

    const ended = await cancel(fixture, runId);
    assertEquals(
      [ended.status, ended.body.code],
      [409, "ALREADY_TERMINAL"],
    );

    const unknown = await cancel(fixture, crypto.randomUUID());
    assertEquals(unknown.status, 404);
  }));
