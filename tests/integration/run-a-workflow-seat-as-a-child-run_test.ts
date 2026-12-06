import { assert, assertEquals } from "@std/assert";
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
    outputs: { summary: "$input.topic", to: "done" },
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
  await team.engine.admit(key, team.owner);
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

async function driveToEnd(engine: Engine, runId: string) {
  const owner = await engine.acquireEngineOwner(
    runId,
    crypto.randomUUID(),
    300_000,
  );
  assert(owner !== undefined);
  for (let turn = 0; turn < 8; turn += 1) {
    const key = await engine.findNext(runId, owner);
    if (key === undefined) return;
    await engine.admit(key, owner);
  }
}

async function cancelRun(fixture: WorkerFixture, runId: string) {
  return await apiCall(fixture, fixture, "POST", `/v1/runs/${runId}/cancel`, {
    body: { reason: "Not needed any more." },
  });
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
      await driveToEnd(team.engine, child.id);
      assertEquals((await childOf(fixture, team.runId)).status, "completed");
      assert(await team.engine.settleChildRunWait(key, team.owner));
      const settled = await seatStep(fixture, team.runId);
      assertEquals(settled.status, "completed");
      assertEquals(settled.output?.handoff, { to: "done", summary: "" });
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
      const woke = await fixture.pgDatabase.query(
        `select 1 from bakery.domain_events
          where aggregate_id = $1 and event_type = 'run.requested'
            and payload ->> 'runId' = $1
          order by organization_sequence desc limit 1`,
        [team.runId],
      );
      assertEquals(woke.rows.length, 1);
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
        `update bakery.budget_accounts
            set settled_usd = 19.999
          where scope = 'run' and run_id = $1`,
        [child.id],
      );
      const spent = await fixture.pgDatabase.query<{ total: string }>(
        `select coalesce(sum(reserved_usd + settled_usd), 0)::text as total
           from bakery.budget_accounts
          where scope = 'run' and run_id = $1`,
        [child.id],
      );
      assertEquals(Number(spent.rows[0]!.total), 19.999);
      const step = await seatStep(fixture, team.runId);
      assertEquals(step.childRun?.workflowName, "research");
      await driveToEnd(team.engine, child.id);
      const ended = await childOf(fixture, team.runId);
      assert(ended.status !== "completed", ended.status);
    }, { env: presetBudgetEnv }),
});
