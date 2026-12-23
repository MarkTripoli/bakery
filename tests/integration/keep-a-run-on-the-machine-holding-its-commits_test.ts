import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { answer, claimAt } from "../helpers/claim-plan-step.ts";
import {
  apiCall,
  createPresetTask,
  expectJson,
  presetBudgetEnv,
  seedFundedCodingAgent,
} from "../helpers/fixed-coding-preset.ts";
import { publishWorkflow } from "../helpers/pinned-rules.ts";
import { onboardObserved } from "../helpers/review-repair/preset-integration-cases.ts";
import {
  registeredWorker,
  type WorkerFixture,
  workerFixtureCapabilities,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import {
  COMMIT_BOUND_HOLDER_WAIT_SECONDS,
  RUN_HOLDER_WAIT_SECONDS,
} from "../../packages/persistence/src/claims.ts";

const freeform = (id: string, role: "writer" | "reviewer", needs: string) => ({
  id,
  needs: [needs],
  uses: "agent.freeform",
  role,
  with: {
    prompt: "Do the step.",
    maxTurns: 5,
    timeout: "10m",
    maxCostUsd: 1,
    allowedTools: ["read"],
  },
});

async function otherMachine(fixture: WorkerFixture) {
  const worker = await registeredWorker(fixture, { slots: 1 });
  const client = new WorkerApiClient({
    baseUrl: fixture.config.publicBaseUrl,
    credential: worker.credential,
    fetcher: async (input, init) =>
      await fixture.app.fetch(new Request(input, init)),
  });
  const claim = async () =>
    (await client.claim({
      claimKey: crypto.randomUUID(),
      workerHostId: worker.registration.workerHostId,
      capabilities: [...workerFixtureCapabilities],
      workerSessionId: worker.registration.workerSessionId,
      workerSessionGeneration: worker.registration.workerSessionGeneration,
    })).value;
  return { claim, hostId: worker.registration.workerHostId };
}

async function buildThenReviewWaiting(fixture: WorkerFixture) {
  const agent = await seedFundedCodingAgent(fixture, fixture, "build");
  const repository = await onboardObserved(
    fixture,
    Object.fromEntries(
      [
        "agent.freeform",
        "harness.implement",
        "harness.repair",
        "review.independent",
      ].map((action) => [action, agent]),
    ),
  );
  const task = await createPresetTask(fixture, fixture, repository);
  const published = await publishWorkflow(fixture, fixture, "build-review", {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    name: "build-review",
    agents: { "agent.freeform": agent },
    inputs: {
      repositoryId: { type: "uuid", required: true },
      brief: { type: "TaskBrief", required: true },
    },
    steps: [
      {
        id: "brief",
        uses: "task.brief",
        with: { brief: "$input.brief", repositoryId: "$input.repositoryId" },
      },
      freeform("build", "writer", "brief"),
      freeform("look", "reviewer", "build"),
    ],
  });
  const run = await expectJson<{ id: string }>(
    await apiCall(fixture, fixture, "POST", `/v1/tasks/${task.id}/runs`, {
      body: {
        workflowVersionId: published.versionId,
        executionMode: "repository",
        repositoryProfileId: repository.profileId,
        budgetLimitUsd: "12.00",
        inputs: {
          repositoryId: repository.repositoryId,
          brief: {
            title: "Add upload retry",
            description: "Retry failed uploads twice.",
            taskType: "feature",
          },
        },
      },
    }),
    201,
  );
  const build = await claimAt(fixture, run.id, "build");
  const holder = build.assignment;
  await build.complete(await answer(build, "Built it."));
  const key = await build.engine.findNext(run.id, build.owner);
  assertEquals(key?.stepKey, "look");
  const admitted = await build.engine.admit(key!, build.owner);
  assert(admitted.jobId !== undefined, JSON.stringify(admitted));
  const hostOf = await fixture.pgDatabase.query<{ worker_host_id: string }>(
    `select worker_host_id from bakery.job_attempts
      where organization_id = $1 and id = $2 and status = 'completed'`,
    [fixture.organizationId, holder.attemptId],
  );
  assertEquals(hostOf.rows.length, 1, "the build attempt completed");
  return {
    runId: run.id,
    holderHostId: hostOf.rows[0].worker_host_id,
    lookJobId: admitted.jobId,
    claimOnHolder: build.claim,
  };
}

const heardAt = (fixture: WorkerFixture, hostId: string, sql: string) =>
  fixture.pgDatabase.query(
    `update bakery.worker_hosts set last_heartbeat_at = ${sql}
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, hostId],
  );

test("a later step is not offered to another machine while the one holding the run's commits is online (#2005)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await buildThenReviewWaiting(fixture);
    const other = await otherMachine(fixture);
    await heardAt(fixture, waiting.holderHostId, "clock_timestamp()");
    assertEquals(await other.claim(), null);
    const look = await waiting.claimOnHolder("agent.freeform");
    assertEquals(look.assignment.jobId, waiting.lookJobId);
  }, { env: presetBudgetEnv }));

test("a holder whose heartbeat is late but not offline keeps the run's next step (#2009)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await buildThenReviewWaiting(fixture);
    const other = await otherMachine(fixture);
    await heardAt(
      fixture,
      waiting.holderHostId,
      "clock_timestamp() - interval '45 seconds'",
    );
    assertEquals(await other.claim(), null);
  }, { env: presetBudgetEnv }));

test("a later step goes to another machine once the holder stops heartbeating (#2005)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await buildThenReviewWaiting(fixture);
    const other = await otherMachine(fixture);
    await heardAt(
      fixture,
      waiting.holderHostId,
      "clock_timestamp() - interval '1 hour'",
    );
    assertEquals((await other.claim())?.jobId, waiting.lookJobId);
  }, { env: presetBudgetEnv }));

test("a later step goes to another machine once it has waited past the holder window (#2005)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await buildThenReviewWaiting(fixture);
    const other = await otherMachine(fixture);
    await heardAt(fixture, waiting.holderHostId, "clock_timestamp()");
    await fixture.pgDatabase.query(
      `update bakery.jobs
          set available_at = clock_timestamp() - make_interval(secs => $3)
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, waiting.lookJobId, RUN_HOLDER_WAIT_SECONDS + 60],
    );
    assertEquals((await other.claim())?.jobId, waiting.lookJobId);
  }, { env: presetBudgetEnv }));

test("a step pinned to another machine is not held for the run's holder (#2005)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await buildThenReviewWaiting(fixture);
    const other = await otherMachine(fixture);
    await heardAt(fixture, waiting.holderHostId, "clock_timestamp()");
    await fixture.pgDatabase.query(
      `update bakery.jobs
          set requirements = requirements || jsonb_build_object('workerHostId', $3::text)
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, waiting.lookJobId, other.hostId],
    );
    assertEquals((await other.claim())?.jobId, waiting.lookJobId);
  }, { env: presetBudgetEnv }));

test("a later step goes to another machine when the holder cannot run its action (#2005)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await buildThenReviewWaiting(fixture);
    const other = await otherMachine(fixture);
    await heardAt(fixture, waiting.holderHostId, "clock_timestamp()");
    await fixture.pgDatabase.query(
      `update bakery.job_attempts
          set claim_actions = '["harness.implement"]'::jsonb
        where organization_id = $1 and worker_host_id = $2`,
      [fixture.organizationId, waiting.holderHostId],
    );
    assertEquals((await other.claim())?.jobId, waiting.lookJobId);
  }, { env: presetBudgetEnv }));

test("a later step goes to another machine while the holder is draining (#2005)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await buildThenReviewWaiting(fixture);
    const other = await otherMachine(fixture);
    await heardAt(fixture, waiting.holderHostId, "clock_timestamp()");
    await fixture.pgDatabase.query(
      `update bakery.worker_hosts set status = 'draining'
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, waiting.holderHostId],
    );
    assertEquals((await other.claim())?.jobId, waiting.lookJobId);
  }, { env: presetBudgetEnv }));

const makeQueuedStepACheck = (fixture: WorkerFixture, jobId: string) =>
  fixture.pgDatabase.query(
    `update bakery.jobs set action = 'quality.check'
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, jobId],
  );

test("a check is not offered to a machine without the run's commit, and the holder gets it (#2389)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await buildThenReviewWaiting(fixture);
    const other = await otherMachine(fixture);
    await heardAt(fixture, waiting.holderHostId, "clock_timestamp()");
    await makeQueuedStepACheck(fixture, waiting.lookJobId);
    assertEquals(await other.claim(), null);
    const check = await waiting.claimOnHolder("quality.check");
    assertEquals(check.assignment.jobId, waiting.lookJobId);
  }, { env: presetBudgetEnv }));

async function slotWaitOfRun(fixture: WorkerFixture, runId: string) {
  const run = await expectJson<
    { slotWaitMachine?: string; slotWaitPlace?: number }
  >(
    await apiCall(fixture, fixture, "GET", `/v1/runs/${runId}`),
    200,
  );
  return { machine: run.slotWaitMachine, place: run.slotWaitPlace };
}

const NO_SLOT_WAIT = { machine: undefined, place: undefined };

async function holderName(fixture: WorkerFixture, hostId: string) {
  const holder = await fixture.pgDatabase.query<{ name: string }>(
    `select name from bakery.worker_hosts
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, hostId],
  );
  return holder.rows[0]!.name;
}

test("the run read names the machine a held check waits for, with no place in line (#2389)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await buildThenReviewWaiting(fixture);
    await heardAt(fixture, waiting.holderHostId, "clock_timestamp()");
    await makeQueuedStepACheck(fixture, waiting.lookJobId);
    assertEquals(await slotWaitOfRun(fixture, waiting.runId), {
      machine: await holderName(fixture, waiting.holderHostId),
      place: undefined,
    });
    await fixture.pgDatabase.query(
      `update bakery.worker_hosts set status = 'draining'
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, waiting.holderHostId],
    );
    assertEquals(await slotWaitOfRun(fixture, waiting.runId), NO_SLOT_WAIT);
  }, { env: presetBudgetEnv }));

test("the run read reports no wait when the holder lacks a capability the check requires (#2389)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await buildThenReviewWaiting(fixture);
    await heardAt(fixture, waiting.holderHostId, "clock_timestamp()");
    await makeQueuedStepACheck(fixture, waiting.lookJobId);
    await fixture.pgDatabase.query(
      `update bakery.jobs
          set requirements = jsonb_build_object(
            'capabilities', jsonb_build_array('capability-the-holder-lacks'))
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, waiting.lookJobId],
    );
    assertEquals(await slotWaitOfRun(fixture, waiting.runId), NO_SLOT_WAIT);
  }, { env: presetBudgetEnv }));

test("a check is released once the holder stops heartbeating (#2389)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await buildThenReviewWaiting(fixture);
    const other = await otherMachine(fixture);
    await heardAt(
      fixture,
      waiting.holderHostId,
      "clock_timestamp() - interval '1 hour'",
    );
    await makeQueuedStepACheck(fixture, waiting.lookJobId);
    assertEquals((await other.claim())?.jobId, waiting.lookJobId);
  }, { env: presetBudgetEnv }));

test("a check is released while the holder is draining (#2389)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await buildThenReviewWaiting(fixture);
    const other = await otherMachine(fixture);
    await heardAt(fixture, waiting.holderHostId, "clock_timestamp()");
    await makeQueuedStepACheck(fixture, waiting.lookJobId);
    assertEquals(await other.claim(), null);
    await fixture.pgDatabase.query(
      `update bakery.worker_hosts set status = 'draining'
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, waiting.holderHostId],
    );
    assertEquals((await other.claim())?.jobId, waiting.lookJobId);
  }, { env: presetBudgetEnv }));

test("a check is released once it has waited past the commit-bound holder window (#2389)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await buildThenReviewWaiting(fixture);
    const other = await otherMachine(fixture);
    await heardAt(fixture, waiting.holderHostId, "clock_timestamp()");
    await makeQueuedStepACheck(fixture, waiting.lookJobId);
    assertEquals(await other.claim(), null);
    await fixture.pgDatabase.query(
      `update bakery.jobs
          set available_at = clock_timestamp() - make_interval(secs => $3)
        where organization_id = $1 and id = $2`,
      [
        fixture.organizationId,
        waiting.lookJobId,
        COMMIT_BOUND_HOLDER_WAIT_SECONDS + 60,
      ],
    );
    assertEquals((await other.claim())?.jobId, waiting.lookJobId);
  }, { env: presetBudgetEnv }));

const blockJobRouteUntil = (
  fixture: WorkerFixture,
  jobId: string,
  untilSql: string,
) =>
  fixture.pgDatabase.query(
    `update bakery.provider_routes as pr
        set quota_blocked_until = ${untilSql}
       from bakery.jobs j, bakery.model_provider_accounts a
      where j.organization_id = $1 and j.id = $2
        and a.organization_id = j.organization_id
        and a.billing_identity = j.billing->>'billingAccountId'
        and pr.organization_id = a.organization_id
        and pr.provider_account_id = a.id
        and pr.harness = j.agent_config->>'harness'`,
    [fixture.organizationId, jobId],
  );

test("a queued job whose harness and account are quota blocked is not claimed until the reset time passes (#2339)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await buildThenReviewWaiting(fixture);
    const other = await otherMachine(fixture);
    await heardAt(
      fixture,
      waiting.holderHostId,
      "clock_timestamp() - interval '1 hour'",
    );
    const blocked = await blockJobRouteUntil(
      fixture,
      waiting.lookJobId,
      "clock_timestamp() + interval '1 hour'",
    );
    assert(
      (blocked.rowCount ?? 0) > 0,
      "the job's route carries the quota block",
    );
    assertEquals(await other.claim(), null);
    await blockJobRouteUntil(
      fixture,
      waiting.lookJobId,
      "clock_timestamp() - interval '1 second'",
    );
    assertEquals((await other.claim())?.jobId, waiting.lookJobId);
  }, { env: presetBudgetEnv }));

test("a placement-fault retry is not held for, or handed back to, the holder that faulted (#2044)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await buildThenReviewWaiting(fixture);
    const other = await otherMachine(fixture);
    await heardAt(fixture, waiting.holderHostId, "clock_timestamp()");
    const look = await waiting.claimOnHolder("agent.freeform");
    assertEquals(look.assignment.jobId, waiting.lookJobId);
    await look.complete({
      status: "failed",
      fault: {
        type: "about:blank",
        title: "Commit unavailable",
        status: 409,
        detail: "This machine does not have the commit.",
        code: "CHECK_REVISION_UNAVAILABLE",
        requestId: crypto.randomUUID(),
        retryable: true,
      },
    });
    const job = await fixture.pgDatabase.query<{ status: string }>(
      `select status from bakery.jobs where organization_id = $1 and id = $2`,
      [fixture.organizationId, waiting.lookJobId],
    );
    assertEquals(job.rows[0]?.status, "queued");
    assertEquals((await other.claim())?.jobId, waiting.lookJobId);
  }, { env: presetBudgetEnv }));
