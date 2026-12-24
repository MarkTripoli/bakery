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

const check = {
  id: "check",
  needs: ["build"],
  uses: "quality.check",
  with: {
    repositoryId: "$input.repositoryId",
    revision: "1".repeat(40),
    checks: ["magic.numbers"],
  },
};

async function buildThenWaiting(
  fixture: WorkerFixture,
  next: Readonly<{ id: string }>,
) {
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
      next,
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
  assertEquals(key?.stepKey, next.id);
  const admitted = await build.engine.admit(key!, build.owner);
  assert(admitted.jobId !== undefined, JSON.stringify(admitted));
  const hostOf = await fixture.pgDatabase.query<{ worker_host_id: string }>(
    `select worker_host_id from bakery.job_attempts
      where organization_id = $1 and id = $2 and status = 'completed'`,
    [fixture.organizationId, holder.attemptId],
  );
  assertEquals(hostOf.rows.length, 1, "the build attempt completed");
  return {
    holderHostId: hostOf.rows[0].worker_host_id,
    nextJobId: admitted.jobId,
    runId: run.id,
    claimOnHolder: build.claim,
  };
}

async function buildThenReviewWaiting(fixture: WorkerFixture) {
  const { nextJobId, ...waiting } = await buildThenWaiting(
    fixture,
    freeform("look", "reviewer", "build"),
  );
  return { ...waiting, lookJobId: nextJobId };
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

async function checkHeldPastTheOrdinaryWindow(fixture: WorkerFixture) {
  const waiting = await buildThenWaiting(fixture, check);
  const other = await otherMachine(fixture);
  await heardAt(fixture, waiting.holderHostId, "clock_timestamp()");
  await waitedFor(fixture, waiting.nextJobId, RUN_HOLDER_WAIT_SECONDS + 60);
  return { ...waiting, other };
}

const waitedFor = (fixture: WorkerFixture, jobId: string, seconds: number) =>
  fixture.pgDatabase.query(
    `update bakery.jobs
        set available_at = clock_timestamp() - make_interval(secs => $3)
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, jobId, seconds],
  );

async function readSlotWait(fixture: WorkerFixture, runId: string) {
  const run = await expectJson<
    { slotWaitMachine?: string; slotWaitPlace?: number }
  >(await apiCall(fixture, fixture, "GET", `/v1/runs/${runId}`), 200);
  return { machine: run.slotWaitMachine, place: run.slotWaitPlace };
}

const NO_WAIT = { machine: undefined, place: undefined };

test("a check stays with the machine holding the run's commit past the ordinary window (#2389)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await checkHeldPastTheOrdinaryWindow(fixture);
    assertEquals(await waiting.other.claim(), null);
    const claimed = await waiting.claimOnHolder("quality.check");
    assertEquals(claimed.assignment.jobId, waiting.nextJobId);
    const unavailable = await fixture.pgDatabase.query(
      `select id from bakery.job_attempts
        where organization_id = $1 and job_id = $2
          and result->'fault'->>'code' = 'CHECK_REVISION_UNAVAILABLE'`,
      [fixture.organizationId, waiting.nextJobId],
    );
    assertEquals(unavailable.rows.length, 0);
  }, { env: presetBudgetEnv }));

test("a run whose check is held reads the holder's name and no place in line (#2389)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await checkHeldPastTheOrdinaryWindow(fixture);
    const holder = await fixture.pgDatabase.query<{ name: string }>(
      `select name from bakery.worker_hosts
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, waiting.holderHostId],
    );
    assertEquals(await readSlotWait(fixture, waiting.runId), {
      machine: holder.rows[0]?.name,
      place: undefined,
    });
  }, { env: presetBudgetEnv }));

test("a check goes to another machine once it has waited past the commit-bound window (#2389)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await checkHeldPastTheOrdinaryWindow(fixture);
    await waitedFor(
      fixture,
      waiting.nextJobId,
      COMMIT_BOUND_HOLDER_WAIT_SECONDS + 60,
    );
    assertEquals(await readSlotWait(fixture, waiting.runId), NO_WAIT);
    assertEquals((await waiting.other.claim())?.jobId, waiting.nextJobId);
  }, { env: presetBudgetEnv }));

test("an offline holder releases its held check and the run reads no wait (#2389)", () =>
  withWorkerFixture(async (fixture) => {
    const waiting = await checkHeldPastTheOrdinaryWindow(fixture);
    await heardAt(
      fixture,
      waiting.holderHostId,
      "clock_timestamp() - interval '1 hour'",
    );
    assertEquals(await readSlotWait(fixture, waiting.runId), NO_WAIT);
    assertEquals((await waiting.other.claim())?.jobId, waiting.nextJobId);
  }, { env: presetBudgetEnv }));

async function seedJobRoute(fixture: WorkerFixture, jobId: string) {
  const accountId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.model_provider_accounts (
       id, organization_id, provider, billing_identity, identity_hash,
       billing_route, display_identity
     )
     select $3::uuid, organization_id, billing->>'provider',
            billing->>'billingAccountId', $4::text, 'api', 'quota-block'
       from bakery.jobs
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, jobId, accountId, `quota-${accountId}`],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.provider_routes (
       id, organization_id, provider, endpoint, model, harness, billing_route,
       credential_location, status, health, provider_account_id
     )
     select $3::uuid, organization_id, billing->>'provider',
            'https://api.provider.example/v1', billing->>'model',
            agent_config->>'harness', 'api_metered', 'harness_host', 'active',
            'healthy', $4::uuid
       from bakery.jobs
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, jobId, crypto.randomUUID(), accountId],
  );
}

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
    await seedJobRoute(fixture, waiting.lookJobId);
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
