import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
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
      interrupt: true,
    });
  }));

test("pausing a run that is already paused is refused", () =>
  withWorkerFixture(async (fixture) => {
    const { job } = await pausedRun(fixture, "pause-twice");
    const again = await control(fixture, job.runId, "pause");
    assertEquals(again.status, 409, await again.clone().text());
    assertEquals(await runStatus(fixture, job.runId), "paused");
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
