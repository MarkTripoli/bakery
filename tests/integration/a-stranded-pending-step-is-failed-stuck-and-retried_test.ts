import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { createBakeryPostgresWorkflowRepository } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import type {
  EngineStepResult,
  EngineStepRunner,
} from "../../apps/server/src/modules/workflow-adapter/engine-steps.ts";
import { apiCall, expectJson } from "../helpers/fixed-coding-preset.ts";
import { seedPlanRun, setRow } from "../helpers/plan-run.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import {
  RUN_STEP_COLUMNS,
  type RunStepRow,
  toRunStep,
} from "../../apps/server/src/modules/work/run-query.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";
import { compiled, noop, REPO_ID } from "../helpers/workflow-interpreter.ts";

const SHA = "a".repeat(40);

const plan = () =>
  compiled([
    noop("first"),
    {
      id: "push",
      uses: "delivery.push_run_branch",
      needs: ["first"],
      with: { repositoryId: REPO_ID, headSha: SHA },
    },
  ]);

const PUSHED = { repositoryId: REPO_ID, branch: "bakery/run-x", headSha: SHA };

function answering(answers: EngineStepResult[]) {
  const seen: number[] = [];
  const runner: EngineStepRunner = {
    handles: () => true,
    pacing: () => ({ retryMs: 10_000, waitLimitMs: 60_000 }),
    run: () => {
      seen.push(seen.length);
      return Promise.resolve(
        answers[Math.min(seen.length - 1, answers.length - 1)]!,
      );
    },
  };
  return { runner, seen };
}

async function strandedAtThePush(
  fixture: WorkerFixture,
  runner: EngineStepRunner,
) {
  const seeded = await seedPlanRun(fixture, await plan());
  await setRow(fixture, seeded, seeded.firstKey, "completed", { n: 1 });
  const repository = createBakeryPostgresWorkflowRepository({
    database: fixture.pgDatabase,
    maxAttempts: 3,
    engineSteps: runner,
  });
  const key = await repository.findNext(seeded.job.runId, seeded.owner);
  assert(key !== undefined);
  assertEquals(key.stepKey, "push");
  assertEquals((await repository.admit(key, seeded.owner)).terminal, false);
  return { seeded, repository };
}

const pushStep = async (fixture: WorkerFixture, runId: string) =>
  (await fixture.pgDatabase.query<{
    id: string;
    status: string;
    iteration: number;
    code: string | null;
    limitMs: string | null;
  }>(
    `select id, status, iteration, error ->> 'code' as code,
            dispatch ->> 'stepWaitLimitMs' as "limitMs"
       from bakery.run_steps where run_id = $1 and step_key = 'push'
      order by iteration desc limit 1`,
    [runId],
  )).rows[0]!;

const runStatus = async (fixture: WorkerFixture, runId: string) =>
  (await fixture.pgDatabase.query<{ status: string }>(
    "select status from bakery.workflow_runs where id = $1",
    [runId],
  )).rows[0]!.status;

const strandPastItsLimit = (fixture: WorkerFixture, runId: string) =>
  fixture.pgDatabase.query(
    `update bakery.run_steps
        set dispatch = jsonb_set(dispatch, '{stepWaitingSince}',
                                 to_jsonb('2020-01-01T00:00:00.000Z'::text))
      where run_id = $1 and step_key = 'push'`,
    [runId],
  );

const loseTheEngineOwner = (fixture: WorkerFixture, runId: string) =>
  fixture.pgDatabase.query(
    `update bakery.workflow_runs
        set engine_owner_lease_expires_at = clock_timestamp() - interval '1 minute'
      where id = $1`,
    [runId],
  );

test("a pending step past its limit is left alone while its engine still holds the run (#2218)", () =>
  withWorkerFixture(async (fixture) => {
    const { runner } = answering([{ kind: "pending" }]);
    const { seeded, repository } = await strandedAtThePush(fixture, runner);
    const runId = seeded.job.runId;
    await strandPastItsLimit(fixture, runId);
    assertEquals(await repository.failStuckEngineSteps(50), []);
    assertEquals((await pushStep(fixture, runId)).status, "pending");
    assertEquals(await runStatus(fixture, runId), "running");
  }));

test("a pending step within its limit is picked up again after a restart and runs (#2218)", () =>
  withWorkerFixture(async (fixture) => {
    const { runner, seen } = answering([
      { kind: "pending" },
      { kind: "completed", output: PUSHED },
    ]);
    const { seeded, repository } = await strandedAtThePush(fixture, runner);
    const runId = seeded.job.runId;
    await loseTheEngineOwner(fixture, runId);
    await fixture.pgDatabase.query(
      `update bakery.workflow_runs
          set updated_at = clock_timestamp() - interval '1 minute'
        where id = $1`,
      [runId],
    );
    assertEquals(await repository.failStuckEngineSteps(50), []);
    const rearmed = await repository.rearmExpiredEngineOwners(50);
    assertEquals(rearmed.map((candidate) => candidate.runId), [runId]);
    const owner = await repository.acquireEngineOwner(
      runId,
      crypto.randomUUID(),
      600_000,
    );
    assert(owner !== undefined);
    const key = await repository.findNext(runId, owner);
    assertEquals(key?.stepKey, "push");
    assertEquals((await repository.admit(key!, owner)).terminal, true);
    assertEquals(seen.length, 2);
    assertEquals((await pushStep(fixture, runId)).status, "completed");
  }));

test("a pending step nobody looks at again reads as stuck once past its wait limit (#2218)", () =>
  withWorkerFixture(async (fixture) => {
    const { runner } = answering([{ kind: "pending" }]);
    const { seeded, repository } = await strandedAtThePush(fixture, runner);
    const runId = seeded.job.runId;
    const waiting = await pushStep(fixture, runId);
    assertEquals(waiting.status, "pending");
    assertEquals(waiting.limitMs, "60000");

    assertEquals(await repository.failStuckEngineSteps(50), []);
    assertEquals((await pushStep(fixture, runId)).status, "pending");

    await strandPastItsLimit(fixture, runId);
    await loseTheEngineOwner(fixture, runId);
    assertEquals(await repository.failStuckEngineSteps(50), [runId]);
    const stuck = await pushStep(fixture, runId);
    assertEquals(stuck.status, "failed");
    assertEquals(stuck.code, "ENGINE_STEP_TIMED_OUT");
    assertEquals(await runStatus(fixture, runId), "failed");
    assertEquals(await repository.failStuckEngineSteps(50), []);
  }));

test("a retry of a stuck pending step is accepted and the step runs again (#2218)", () =>
  withWorkerFixture(async (fixture) => {
    const { runner, seen } = answering([
      { kind: "pending" },
      { kind: "completed", output: PUSHED },
    ]);
    const { seeded } = await strandedAtThePush(fixture, runner);
    const runId = seeded.job.runId;
    await strandPastItsLimit(fixture, runId);
    await loseTheEngineOwner(fixture, runId);
    assertEquals(await runStatus(fixture, runId), "running");
    const stranded = await pushStep(fixture, runId);
    assertEquals(stranded.status, "pending");

    const retried = await expectJson<{ status: string }>(
      await apiCall(fixture, fixture, "POST", `/v1/runs/${runId}/retries`, {
        body: { fromStepId: stranded.id },
      }),
      201,
    );
    assertEquals(retried.status, "queued");
    const retired = await fixture.pgDatabase.query<
      { status: string; code: string | null }
    >(
      `select status, error ->> 'code' as code from bakery.run_steps
        where run_id = $1 and step_key = 'push' and iteration < 0`,
      [runId],
    );
    assertEquals(retired.rows, [{
      status: "failed",
      code: "ENGINE_STEP_TIMED_OUT",
    }]);

    const repository = createBakeryPostgresWorkflowRepository({
      database: fixture.pgDatabase,
      maxAttempts: 3,
      engineSteps: runner,
    });
    const owner = await repository.acquireEngineOwner(
      runId,
      crypto.randomUUID(),
      600_000,
    );
    assert(owner !== undefined);
    const key = await repository.findNext(runId, owner);
    assertEquals(key?.stepKey, "push");
    assertEquals((await repository.admit(key!, owner)).terminal, true);
    assertEquals(seen.length, 2);
    assertEquals((await pushStep(fixture, runId)).status, "completed");
  }));

test("a waiting step records why it waits, and its time-out carries that reason (#2221)", () =>
  withWorkerFixture(async (fixture) => {
    const { runner } = answering([
      { kind: "pending", reason: "remote_branch_read_exit_128" },
    ]);
    const { seeded, repository } = await strandedAtThePush(fixture, runner);
    const runId = seeded.job.runId;
    const reason = async () =>
      (await fixture.pgDatabase.query<{ reason: string | null }>(
        `select dispatch ->> 'stepWaitingReason' as reason
           from bakery.run_steps where run_id = $1 and step_key = 'push'`,
        [runId],
      )).rows[0]!.reason;
    assertEquals(await reason(), "remote_branch_read_exit_128");
    const readStep = async () =>
      toRunStep(
        (await fixture.pgDatabase.query<RunStepRow>(
          `select ${RUN_STEP_COLUMNS} from bakery.run_steps
            where run_id = $1 and step_key = 'push'`,
          [runId],
        )).rows[0]!,
      );
    assertEquals(
      (await readStep()).waitingReason,
      "remote_branch_read_exit_128",
    );
    await strandPastItsLimit(fixture, runId);
    const key = await repository.findNext(runId, seeded.owner);
    assertEquals((await repository.admit(key!, seeded.owner)).terminal, true);
    const failed = await fixture.pgDatabase.query<
      { status: string; code: string; waitingReason: string | null }
    >(
      `select status, error ->> 'code' as code,
              error ->> 'waitingReason' as "waitingReason"
         from bakery.run_steps where run_id = $1 and step_key = 'push'`,
      [runId],
    );
    assertEquals(failed.rows, [{
      status: "failed",
      code: "ENGINE_STEP_TIMED_OUT",
      waitingReason: "remote_branch_read_exit_128",
    }]);
    assertEquals("waitingReason" in await readStep(), false);
  }));
