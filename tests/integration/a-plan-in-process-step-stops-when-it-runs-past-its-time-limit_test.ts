import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import type {
  EngineStepResult,
  EngineStepRunner,
} from "../../apps/server/src/modules/workflow-adapter/engine-steps.ts";
import { seedPlanRun, setRow } from "../helpers/plan-run.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";
import { fundedModelPolicy } from "../helpers/funded-model-job.ts";
import { compiled, noop } from "../helpers/workflow-interpreter.ts";
import {
  GITHUB_ACTION,
  GITHUB_ARGS,
  seededEffectRig,
} from "../helpers/external-effects.ts";

const STEP_RUNS_FOR_MS = 1_600;

function slowRunner(result: EngineStepResult): EngineStepRunner {
  return {
    handles: (action) => action === "tool.call",
    run: async () => {
      await new Promise((resolve) => setTimeout(resolve, STEP_RUNS_FOR_MS));
      return result;
    },
  };
}

async function atTheSlowStep(fixture: WorkerFixture, runner: EngineStepRunner) {
  const rig = await seededEffectRig(
    fixture.pgDatabase,
    fixture.organizationId,
    fixture.principalId,
  );
  const seeded = await seedPlanRun(
    fixture,
    await compiled([
      noop("first"),
      {
        id: "comment",
        uses: "tool.call",
        needs: ["first"],
        timeout: "1s",
        with: {
          connectionId: rig.connectionId,
          tool: GITHUB_ACTION,
          toolVersion: 1,
          resourceId: rig.resourceId,
          arguments: { $literal: { ...GITHUB_ARGS } },
        },
        effectKey: ["comment", "$input.target"],
        limits: { maxCostUsd: 0.1 },
      },
    ], { target: { type: "uuid", required: true } }),
    { inputs: { target: rig.resourceId } },
  );
  await setRow(fixture, seeded, seeded.firstKey, "completed", { n: 1 });
  const repository = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 3,
    engineSteps: runner,
    budgetPolicy: fundedModelPolicy,
  });
  const key = await repository.findNext(seeded.job.runId, seeded.owner);
  if (key === undefined) throw new Error("the comment step was not due");
  return { seeded, repository, key };
}

const runOf = async (fixture: WorkerFixture, runId: string) =>
  (await fixture.pgDatabase.query<
    { status: string; outcome: string | null; reason: string | null }
  >(
    `select status, outcome, outcome_reason as reason
       from bakery.workflow_runs where organization_id = $1 and id = $2`,
    [fixture.organizationId, runId],
  )).rows[0];

const stepStatus = async (fixture: WorkerFixture, runId: string) =>
  (await fixture.pgDatabase.query<{ status: string }>(
    `select status from bakery.run_steps
      where run_id = $1 and step_key = 'comment'`,
    [runId],
  )).rows[0].status;

test("an in-process step that runs past its time limit stops the run with the same reason", () =>
  withWorkerFixture(async (fixture) => {
    const { seeded, repository, key } = await atTheSlowStep(
      fixture,
      slowRunner({ kind: "completed", output: { accepted: true } }),
    );
    assertEquals(await repository.admit(key, seeded.owner), {
      key,
      terminal: true,
    });
    assertEquals(await runOf(fixture, seeded.job.runId), {
      status: "canceled",
      outcome: "step_time_exhausted",
      reason:
        "A step ran past its time limit. Comment had 1 second, so Bakery stopped the run. Read the step, then start a new run.",
    });
    assertEquals(
      await stepStatus(fixture, seeded.job.runId) === "completed",
      false,
    );
  }));

test("an in-process step does not count the time a person held the run", () =>
  withWorkerFixture(async (fixture) => {
    const { seeded, repository, key } = await atTheSlowStep(
      fixture,
      slowRunner({ kind: "completed", output: { accepted: true } }),
    );
    await fixture.pgDatabase.query(
      `insert into bakery.run_waits
         (organization_id, run_id, step_key, kind, started_at, ended_at)
       values ($1, $2, 'plan_signoff', 'human.approval',
               now() - interval '10 minutes', null)`,
      [fixture.organizationId, seeded.job.runId],
    );
    await repository.admit(key, seeded.owner);
    assertEquals(await stepStatus(fixture, seeded.job.runId), "completed");
    assertEquals((await runOf(fixture, seeded.job.runId)).outcome, null);
  }));
