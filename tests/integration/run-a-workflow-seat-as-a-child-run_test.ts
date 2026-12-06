import { assert, assertEquals } from "@std/assert";
import { reserveToolCallCost } from "../../apps/server/src/modules/work/budget.ts";
import { stopRun } from "../../apps/server/src/modules/work/human-approval-store.ts";
import { WALL_CLOCK_EXHAUSTED_OUTCOME } from "../../apps/server/src/modules/work/working-time-stop.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import {
  apiCall,
  expectJson,
  presetBudgetEnv,
  presetBudgetPolicy,
  seedFundedCodingAgent,
  seedPresetRepository,
} from "../helpers/fixed-coding-preset.ts";
import { publishWorkflow } from "../helpers/pinned-rules.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

type Engine = ReturnType<typeof createBakeryPostgresWorkflowRepository>;

async function startTeamWithWorkflowSeat(fixture: WorkerFixture) {
  const agent = await seedFundedCodingAgent(fixture, fixture, "seat");
  const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
    agentVersionId: agent,
  });
  const child = await publishWorkflow(fixture, fixture, "research", {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    name: "research",
    description: "Looks one topic up and says what it found.",
    inputs: { topic: { type: "string", required: true } },
    steps: [{ id: "look", uses: "workflow.noop", with: {} }],
  });
  const task = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", "/v1/tasks", {
      body: {
        applicationId: repository.applicationId,
        taskType: "maintenance",
        title: "Team note",
        description: "A workflow fills one seat.",
      },
    }),
    201,
  );
  const { versionId } = await publishWorkflow(fixture, fixture, "seat-team", {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    name: "seat-team",
    description: "A research workflow fills the first seat.",
    steps: [{
      id: "team",
      route: {
        entry: "research",
        maxHops: 4,
        exits: ["done"],
        seats: [{
          id: "research",
          call: {
            workflow: child.versionId,
            with: { topic: "$handoff.summary" },
          },
          handsTo: ["done"],
        }],
      },
    }],
  });
  const run = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", `/v1/tasks/${task.id}/runs`, {
      body: {
        workflowVersionId: versionId,
        executionMode: "cloud_only",
        budgetLimitUsd: "20.00",
        inputs: {},
      },
    }),
    201,
  );
  const engine = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 3,
    budgetPolicy: presetBudgetPolicy,
  });
  const owner = await engine.acquireEngineOwner(
    run.id,
    crypto.randomUUID(),
    300_000,
  );
  assert(owner !== undefined);
  return { engine, owner, runId: run.id };
}

async function visitSeat(
  team: Awaited<ReturnType<typeof startTeamWithWorkflowSeat>>,
) {
  const key = await team.engine.findNext(team.runId, team.owner);
  assert(key !== undefined);
  return key;
}

async function childOf(fixture: WorkerFixture, runId: string) {
  const found = await fixture.pgDatabase.query<
    { id: string; status: string; spawnedBy: string | null }
  >(
    `select child.id, child.status, child.spawned_by_run_id as "spawnedBy"
       from bakery.workflow_runs child
       join bakery.run_steps step
         on step.organization_id = child.organization_id
        and step.id = child.parent_step_id
      where step.run_id = $1`,
    [runId],
  );
  assertEquals(found.rows.length, 1);
  return found.rows[0]!;
}

async function finishNoopSteps(
  engine: Engine,
  database: WorkerFixture["pgDatabase"],
  runId: string,
) {
  const owner = await engine.acquireEngineOwner(
    runId,
    crypto.randomUUID(),
    300_000,
  );
  assert(owner !== undefined);
  for (let turn = 0; turn < 8; turn += 1) {
    const key = await engine.findNext(runId, owner);
    if (key === undefined) return;
    await database.query(
      `update bakery.run_steps
          set status = 'completed', output = '{}'::jsonb, finished_at = now()
        where run_id = $1 and step_key = $2`,
      [runId, key.stepKey],
    );
  }
}

async function cancelRun(fixture: WorkerFixture, runId: string) {
  return await apiCall(fixture, fixture, "POST", `/v1/runs/${runId}/controls`, {
    body: { action: "cancel" },
  });
}

async function stopParent(fixture: WorkerFixture, runId: string) {
  const parent = await fixture.pgDatabase.query<{
    taskId: string;
    stepId: string;
    applicationId: string;
    repositoryId: string | null;
    conversationId: string;
  }>(
    `select run.task_id as "taskId", step.id as "stepId",
            task.application_id as "applicationId",
            task.repository_id as "repositoryId",
            task.conversation_id as "conversationId"
       from bakery.workflow_runs run
       join bakery.tasks task
         on task.organization_id = run.organization_id
        and task.id = run.task_id
       join bakery.run_steps step
         on step.organization_id = run.organization_id
        and step.run_id = run.id
      where run.id = $1`,
    [runId],
  );
  const row = parent.rows[0]!;
  await withPgTransaction(
    fixture.pgDatabase,
    (transaction) =>
      stopRun(transaction, {
        organizationId: fixture.organizationId,
        runId,
        taskId: row.taskId,
        outcome: WALL_CLOCK_EXHAUSTED_OUTCOME,
        reason: "The run used up its working time.",
        runStepId: row.stepId,
        decidedBy: fixture.principalId,
        traceId: crypto.randomUUID().replaceAll("-", ""),
        applicationId: row.applicationId,
        repositoryId: row.repositoryId,
        conversationId: row.conversationId,
      }),
  );
}

async function parentWakes(
  fixture: WorkerFixture,
  parentRunId: string,
  childRunId: string,
): Promise<number> {
  const wakes = await fixture.pgDatabase.query<{ count: string }>(
    `select count(*)::text as count
       from bakery.outbox outbox
       join bakery.domain_events event on event.id = outbox.event_id
      where outbox.delivery_key = $1 and event.event_type = 'run.requested'`,
    [`run:${parentRunId}:child:${childRunId}`],
  );
  return Number(wakes.rows[0]!.count);
}

async function seatStep(fixture: WorkerFixture, runId: string) {
  const steps = await expectJson<{
    items: {
      stepKey: string;
      status: string;
      output: { handoff?: { to: string; summary: string } } | null;
      error: { code?: string; message?: string } | null;
      childRun: { id: string; workflowName: string } | null;
    }[];
  }>(await apiCall(fixture, fixture, "GET", `/v1/runs/${runId}/steps`), 200);
  return steps.items[0]!;
}

Deno.test({
  name:
    "a workflow seat runs its workflow as a child run and hands the child's outputs on",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const team = await startTeamWithWorkflowSeat(fixture);
      const key = await visitSeat(team);
      const waiting = await seatStep(fixture, team.runId);
      assertEquals(waiting.status, "waiting");
      const child = await childOf(fixture, team.runId);
      assertEquals(child.spawnedBy, team.runId);
      assertEquals(waiting.childRun?.id, child.id);
      const childRead = await expectJson<{ parentRun: { id: string } | null }>(
        await apiCall(fixture, fixture, "GET", `/v1/runs/${child.id}`),
        200,
      );
      assertEquals(childRead.parentRun?.id, team.runId);
      await finishNoopSteps(team.engine, fixture.pgDatabase, child.id);
      assertEquals((await childOf(fixture, team.runId)).status, "completed");
      assertEquals(await parentWakes(fixture, team.runId, child.id), 1);
      assert(await team.engine.settleChildRunWait(key, team.owner));
      const settled = await seatStep(fixture, team.runId);
      assertEquals(settled.status, "completed");
      assertEquals(settled.output?.handoff, { to: "done", summary: "{}" });
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name: "cancelling the parent run cancels its open child run",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const team = await startTeamWithWorkflowSeat(fixture);
      await visitSeat(team);
      const child = await childOf(fixture, team.runId);
      await team.engine.releaseEngineOwner(team.owner);
      const canceled = await cancelRun(fixture, team.runId);
      assert(canceled.status < 300, String(canceled.status));
      assertEquals((await childOf(fixture, team.runId)).status, "canceled");
      assertEquals(child.spawnedBy, team.runId);
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name: "stopping the parent run cancels its open child run",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const team = await startTeamWithWorkflowSeat(fixture);
      await visitSeat(team);
      await team.engine.releaseEngineOwner(team.owner);
      await stopParent(fixture, team.runId);
      assertEquals((await childOf(fixture, team.runId)).status, "canceled");
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name: "a parent plan run that fails cancels its open child run",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const team = await startTeamWithWorkflowSeat(fixture);
      await visitSeat(team);
      await team.engine.finishPlanRun(team.runId, "failed", team.owner);
      const parent = await fixture.pgDatabase.query<{ status: string }>(
        "select status from bakery.workflow_runs where id = $1",
        [team.runId],
      );
      assertEquals(parent.rows[0]!.status, "failed");
      assertEquals((await childOf(fixture, team.runId)).status, "canceled");
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name: "cancelling a child run fails its parent's seat with a sentence",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const team = await startTeamWithWorkflowSeat(fixture);
      const key = await visitSeat(team);
      const child = await childOf(fixture, team.runId);
      const canceled = await cancelRun(fixture, child.id);
      assert(canceled.status < 300, String(canceled.status));
      assertEquals(await parentWakes(fixture, team.runId, child.id), 1);
      assert(await team.engine.settleChildRunWait(key, team.owner));
      const failed = await seatStep(fixture, team.runId);
      assertEquals(failed.status, "failed");
      assertEquals(failed.error?.code, "WORKFLOW_CHILD_RUN_STOPPED");
      assertEquals(
        failed.error?.message,
        "research stopped: Its run was canceled.",
      );
    }, { env: presetBudgetEnv }),
});

Deno.test({
  name: "a child run's spend counts against its parent's budget",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withWorkerFixture(async (fixture) => {
      const team = await startTeamWithWorkflowSeat(fixture);
      await visitSeat(team);
      const child = await childOf(fixture, team.runId);
      await fixture.pgDatabase.query(
        `insert into bakery.budget_accounts (
           organization_id, scope, run_id, period_start, period_end, limit_usd,
           reserved_usd, settled_usd
         ) values ($1, 'run', $2, now() - interval '1 day',
           now() + interval '1 day', 20, 0, 19.999)`,
        [fixture.organizationId, child.id],
      );
      const step = await seatStep(fixture, team.runId);
      assertEquals(step.childRun?.workflowName, "research");
      const seat = await fixture.pgDatabase.query<{ id: string }>(
        `select id from bakery.run_steps where run_id = $1`,
        [team.runId],
      );
      const refusal = await withPgTransaction(
        fixture.pgDatabase,
        (transaction) =>
          reserveToolCallCost(transaction, {
            organizationId: fixture.organizationId,
            runId: team.runId,
            runStepId: seat.rows[0]!.id,
            action: "tool.call",
            maxCostUsd: 0.01,
            contentDigest: "a".repeat(64),
            policy: presetBudgetPolicy,
          }),
      ).then(() => undefined, (error: unknown) => error);
      assert(refusal instanceof StandardError, String(refusal));
      assertEquals(refusal.params?.reason, "budget_cap_exceeded");
    }, { env: presetBudgetEnv }),
});
