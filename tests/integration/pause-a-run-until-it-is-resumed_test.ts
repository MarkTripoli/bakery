import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import { RunPausedError } from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import { answer, contentDraftStep } from "../helpers/claim-plan-step.ts";
import { presetBudgetEnv } from "../helpers/fixed-coding-preset.ts";
import {
  probeAnswer,
  publishProbedDraftKind,
  tickWithProbeStub,
} from "../helpers/probe-tick.ts";
import {
  claimAssignment,
  withWorkerFixture,
} from "../helpers/worker-execution/scenarios.ts";
import {
  adminRequest,
  registeredWorker,
  seedFundedModelJob,
  type WorkerFixture,
  workerFixtureCapabilities,
  workerRequest,
} from "../helpers/worker-execution.ts";

type RunControl = "pause" | "resume" | "cancel";

async function advertiseSteering(fixture: WorkerFixture): Promise<void> {
  await fixture.pgDatabase.query(
    `update bakery.worker_hosts
        set adapter_capabilities = '["steer","follow_up"]'::jsonb
      where organization_id = $1`,
    [fixture.organizationId],
  );
}

function control(
  fixture: WorkerFixture,
  runId: string,
  action: RunControl,
): Promise<Response> {
  return adminRequest(
    fixture,
    `/v1/runs/${runId}/controls`,
    { action },
    { idempotencyKey: `pause-resume-${action}-${crypto.randomUUID()}` },
  );
}

async function runStatus(
  fixture: WorkerFixture,
  runId: string,
): Promise<string> {
  const result = await fixture.pgDatabase.query<{ status: string }>(
    "select status from bakery.workflow_runs where id = $1",
    [runId],
  );
  return result.rows[0].status;
}

async function offered(
  fixture: WorkerFixture,
  runId: string,
): Promise<Record<string, boolean>> {
  const response = await adminRequest(
    fixture,
    `/v1/runs/${runId}/controls`,
    undefined,
    { method: "GET" },
  );
  assertEquals(response.status, 200);
  const body = await response.json() as {
    actions: { action: string; canRequest: boolean }[];
  };
  return Object.fromEntries(
    body.actions.map(({ action, canRequest }) => [action, canRequest]),
  );
}

async function controlReason(
  fixture: WorkerFixture,
  runId: string,
  action: string,
): Promise<string | undefined> {
  const response = await adminRequest(
    fixture,
    `/v1/runs/${runId}/controls`,
    undefined,
    { method: "GET" },
  );
  const body = await response.json() as {
    actions: { action: string; reason: string }[];
  };
  return body.actions.find((entry) => entry.action === action)?.reason;
}

const pauseReason = (fixture: WorkerFixture, runId: string) =>
  controlReason(fixture, runId, "pause");

const interruptReason = (fixture: WorkerFixture, runId: string) =>
  controlReason(fixture, runId, "interrupt");

async function pausedRun(fixture: WorkerFixture, name: string) {
  const worker = await registeredWorker(fixture, { name });
  await advertiseSteering(fixture);
  const job = await seedFundedModelJob(
    fixture.pgDatabase,
    fixture.organizationId,
    fixture.principalId,
  );
  const assignment = await claimAssignment(fixture, worker);
  assertEquals(assignment.jobId, job.jobId);
  const paused = await control(fixture, job.runId, "pause");
  assertEquals(paused.status, 201, await paused.clone().text());
  return { worker, job, assignment, paused };
}

test("pausing a run with a live attempt sets it paused and offers resume", () =>
  withWorkerFixture(async (fixture) => {
    const { job, paused } = await pausedRun(fixture, "pause-sets-paused");
    assertEquals((await paused.json()).status, "paused");
    assertEquals(await runStatus(fixture, job.runId), "paused");
    assertEquals(await offered(fixture, job.runId), {
      pause: false,
      resume: true,
      cancel: true,
      interrupt: false,
    });
  }));

test("pausing a run that is already paused is refused", () =>
  withWorkerFixture(async (fixture) => {
    const { job } = await pausedRun(fixture, "pause-twice");
    const again = await control(fixture, job.runId, "pause");
    assertEquals(again.status, 409, await again.clone().text());
    assertEquals(await runStatus(fixture, job.runId), "paused");
    assertEquals(await pauseReason(fixture, job.runId), "already_paused");
    assertEquals(await interruptReason(fixture, job.runId), "already_paused");
  }));

test("resuming a paused run returns it to running and asks the engine to continue", () =>
  withWorkerFixture(async (fixture) => {
    const { job } = await pausedRun(fixture, "resume-wakes-engine");
    const resumed = await control(fixture, job.runId, "resume");
    assertEquals(resumed.status, 201, await resumed.clone().text());
    const body = await resumed.json() as { status: string; version: number };
    assertEquals(body.status, "running");
    assertEquals(await runStatus(fixture, job.runId), "running");
    assertEquals(await offered(fixture, job.runId), {
      pause: true,
      resume: true,
      cancel: true,
      interrupt: true,
    });
    const wake = await fixture.pgDatabase.query<{ delivery_key: string }>(
      `select outbox.delivery_key
         from bakery.outbox as outbox
         join bakery.domain_events as event on event.id = outbox.event_id
        where event.organization_id = $1 and event.aggregate_id = $2
          and event.event_type = 'run.requested'
          and outbox.delivery_key like 'run:%:resume:%'`,
      [fixture.organizationId, job.runId],
    );
    assertEquals(wake.rows.map((row) => row.delivery_key), [
      `run:${job.runId}:resume:${body.version}`,
    ]);
  }));

test("a job queued while its run is paused is claimed only after resume", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "paused-run-not-claimed",
    });
    const job = await seedFundedModelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    await fixture.pgDatabase.query(
      "update bakery.workflow_runs set status = 'paused' where id = $1",
      [job.runId],
    );
    const claimKey = crypto.randomUUID();
    const refused = await workerRequest(
      fixture,
      worker.credential,
      "/v1/worker/claims",
      {
        claimKey,
        workerHostId: worker.registration.workerHostId,
        capabilities: workerFixtureCapabilities,
      },
      { idempotencyKey: claimKey },
    );
    assertEquals(refused.status, 204);
    await fixture.pgDatabase.query(
      "update bakery.workflow_runs set status = 'running' where id = $1",
      [job.runId],
    );
    const assignment = await claimAssignment(fixture, worker);
    assertEquals(assignment.jobId, job.jobId);
  }));

test("a paused run can be canceled", () =>
  withWorkerFixture(async (fixture) => {
    const { job } = await pausedRun(fixture, "cancel-from-paused");
    assertEquals(await runStatus(fixture, job.runId), "paused");
    const canceled = await control(fixture, job.runId, "cancel");
    assertEquals(canceled.status, 201, await canceled.clone().text());
    assertEquals((await canceled.json()).status, "canceled");
    assertEquals(await runStatus(fixture, job.runId), "canceled");
  }));

test("a paused run with no live attempt still resumes and releases its paused host", () =>
  withWorkerFixture(async (fixture) => {
    const { job, assignment } = await pausedRun(fixture, "resume-no-attempt");
    await fixture.pgDatabase.query(
      `update bakery.job_attempts
          set status = 'lost', ended_at = current_timestamp
        where id = $1`,
      [assignment.attemptId],
    );
    assert((await offered(fixture, job.runId)).resume);
    const resumed = await control(fixture, job.runId, "resume");
    assertEquals(resumed.status, 201, await resumed.clone().text());
    assertEquals((await resumed.json()).status, "running");
    const commands = await fixture.pgDatabase.query<{ action: string }>(
      `select command.payload ->> 'controlAction' as action
         from bakery.worker_commands as command
        where command.attempt_id = $1
        order by command.created_at, command.id`,
      [assignment.attemptId],
    );
    assertEquals(commands.rows.map((row) => row.action), ["pause", "resume"]);
  }));

async function pausedDraft(fixture: WorkerFixture) {
  await publishProbedDraftKind(fixture);
  const draft = await contentDraftStep(fixture);
  await advertiseSteering(fixture);
  const outcome = await answer(draft, "A draft.");
  assert(outcome.status === "completed", JSON.stringify(outcome));
  const key = await draft.engine.findNext(draft.runId, draft.owner);
  assert(key);
  const paused = await control(fixture, draft.runId, "pause");
  assertEquals(paused.status, 201, await paused.clone().text());
  return { ...draft, outcome, key };
}

async function draftState(fixture: WorkerFixture, jobId: string) {
  const found = await fixture.pgDatabase.query<
    { step: string; job: string; run: string }
  >(
    `select step.status as step, job.status as job, run.status as run
       from bakery.jobs job
       join bakery.run_steps step on step.id = job.run_step_id
       join bakery.workflow_runs run on run.id = step.run_id
      where job.id = $1`,
    [jobId],
  );
  return found.rows[0];
}

test("a paused run accepts the finished step of its live attempt and stays paused", () =>
  withWorkerFixture(async (fixture) => {
    const held = await pausedDraft(fixture);
    await held.complete(held.outcome);
    assertEquals(await draftState(fixture, held.assignment.jobId), {
      step: "waiting",
      job: "completed",
      run: "paused",
    });

    await tickWithProbeStub(fixture, probeAnswer("text/markdown"));
    assertEquals(await runStatus(fixture, held.runId), "paused");
    assert(!await held.engine.findNext(held.runId, held.owner));

    const resumed = await control(fixture, held.runId, "resume");
    assertEquals(resumed.status, 201, await resumed.clone().text());
    assertEquals(await runStatus(fixture, held.runId), "running");
    const next = await held.engine.findNext(held.runId, held.owner);
    assert(next);
    assert(next.stepKey !== held.key.stepKey);
  }, { env: presetBudgetEnv }));

test("the engine does not start a step of a run that was paused after it chose the step", () =>
  withWorkerFixture(async (fixture) => {
    const held = await pausedDraft(fixture);
    await held.complete(held.outcome);
    await tickWithProbeStub(fixture, probeAnswer("text/markdown"));
    const resumed = await control(fixture, held.runId, "resume");
    assertEquals(resumed.status, 201, await resumed.clone().text());
    const next = await held.engine.findNext(held.runId, held.owner);
    assert(next);
    await fixture.pgDatabase.query(
      "update bakery.workflow_runs set status = 'paused' where id = $1",
      [held.runId],
    );

    await assertRejects(
      () => held.engine.admit(next, held.owner),
      RunPausedError,
    );
    const started = await fixture.pgDatabase.query<{ status: string }>(
      `select status from bakery.run_steps
        where run_id = $1 and step_key = $2`,
      [held.runId, next.stepKey],
    );
    assertEquals(started.rows.map((row) => row.status), ["pending"]);
    assertEquals(await runStatus(fixture, held.runId), "paused");

    await fixture.pgDatabase.query(
      "update bakery.workflow_runs set status = 'running' where id = $1",
      [held.runId],
    );
    await held.engine.admit(next, held.owner);
    const admitted = await fixture.pgDatabase.query<{ status: string }>(
      `select status from bakery.run_steps
        where run_id = $1 and step_key = $2`,
      [held.runId, next.stepKey],
    );
    assert(admitted.rows[0].status !== "pending");
  }, { env: presetBudgetEnv }));
