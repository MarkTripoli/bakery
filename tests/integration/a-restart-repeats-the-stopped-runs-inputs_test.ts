import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  type CoordinationFixture,
  openCoordinationFixture,
} from "../helpers/coordination-fixture.ts";

async function startRun(
  fx: CoordinationFixture,
  taskId: string,
  extra: Record<string, unknown>,
) {
  const [task] = await fx.owner`
    select repository_profile_id as id from bakery.tasks
     where organization_id = ${fx.organizationId} and id = ${taskId}`;
  return await fx.sendTask(fx.developer, "POST", `/v1/tasks/${taskId}/runs`, {
    body: {
      repositoryProfileId: task.id,
      executionMode: "repository",
      budgetLimitUsd: "0.005000",
      ...extra,
    },
  });
}

async function stopRun(
  fx: CoordinationFixture,
  taskId: string,
  runId: string,
): Promise<void> {
  await fx.owner`
    update bakery.workflow_runs set status = 'failed'
     where organization_id = ${fx.organizationId} and id = ${runId}`;
  await fx.owner`
    update bakery.tasks set status = 'failed'
     where organization_id = ${fx.organizationId} and id = ${taskId}`;
}

async function inputsOf(fx: CoordinationFixture, runId: string) {
  const [run] = await fx.owner`
    select snapshot -> 'inputs' as inputs from bakery.workflow_runs
     where organization_id = ${fx.organizationId} and id = ${runId}`;
  return run.inputs;
}

async function workflowIdOf(fx: CoordinationFixture): Promise<string> {
  const [version] = await fx.owner`
    select workflow_id as id from bakery.workflow_versions
     where organization_id = ${fx.organizationId}
       and id = ${fx.workflowVersionId}`;
  return version.id;
}

test("a restart takes the stopped run's inputs once that run has ended", async () => {
  const fx = await openCoordinationFixture();
  try {
    const taskId = await fx.insertTask("restart inputs", { repo: "api" });
    const workflowId = await workflowIdOf(fx);
    const first = await startRun(fx, taskId, {
      workflowId,
      inputs: { taskId: crypto.randomUUID() },
    });
    assertEquals(first.status, 201, await first.clone().text());
    const stopped = await first.json() as { id: string };

    const early = await startRun(fx, taskId, {
      workflowId,
      restartOfRunId: stopped.id,
    });
    assertEquals(early.status, 409, await early.clone().text());

    await stopRun(fx, taskId, stopped.id);
    const doubled = await startRun(fx, taskId, {
      workflowId,
      restartOfRunId: stopped.id,
      inputs: {},
    });
    assertEquals(doubled.status, 422, await doubled.clone().text());

    const unknown = await startRun(fx, taskId, {
      workflowId,
      restartOfRunId: crypto.randomUUID(),
    });
    assertEquals(unknown.status, 404, await unknown.clone().text());

    const again = await startRun(fx, taskId, {
      workflowId,
      restartOfRunId: stopped.id,
    });
    assertEquals(again.status, 201, await again.clone().text());
    const restarted = await again.json() as { id: string };
    assertEquals(
      await inputsOf(fx, restarted.id),
      await inputsOf(fx, stopped.id),
    );
  } finally {
    await fx.close();
  }
});
