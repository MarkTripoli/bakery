import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  registeredWorker,
  type WorkerFixture,
  workerRequest,
} from "../helpers/worker-execution.ts";
import { seedEligibleNonmodelJob } from "../helpers/worker-execution/nonmodel-job.ts";
import {
  claimAssignment,
  resultBody,
  withWorkerFixture,
  type WorkerAssignment,
} from "../helpers/worker-execution/scenarios.ts";

const PIN = {
  provider: "anthropic",
  model: "claude-x",
  harness: "pi",
  billingRoute: "api",
  billingAccountId: "acct-exhausted",
};
const ORGANIZATION_KEY = "acct-organization-key";

type Seeded = {
  assignment: WorkerAssignment;
  worker: Awaited<ReturnType<typeof registeredWorker>>;
  taskId: string;
};

async function seedAttempt(
  fixture: WorkerFixture,
  pipeline: string,
): Promise<Seeded> {
  const worker = await registeredWorker(fixture, {
    name: `account-switch-${crypto.randomUUID().slice(0, 8)}`,
  });
  const job = await seedEligibleNonmodelJob(
    fixture.pgDatabase,
    fixture.organizationId,
    fixture.principalId,
  );
  const assignment = await claimAssignment(fixture, worker);
  await fixture.pgDatabase.query(
    `update bakery.jobs
        set action = 'harness.implement', agent_config = $3::jsonb,
            billing = $4::jsonb, max_attempts = 3
      where organization_id = $1 and id = $2`,
    [
      fixture.organizationId,
      assignment.jobId,
      JSON.stringify({ harness: PIN.harness }),
      JSON.stringify({
        provider: PIN.provider,
        model: PIN.model,
        billingRoute: PIN.billingRoute,
        billingAccountId: PIN.billingAccountId,
      }),
    ],
  );
  await fixture.pgDatabase.query(
    `update bakery.tasks set task_type = $3
      where organization_id = $1 and id = $2`,
    [fixture.organizationId, job.taskId, pipeline],
  );
  return { assignment, worker, taskId: job.taskId };
}

async function seedRoute(
  fixture: WorkerFixture,
  billingIdentity: string,
): Promise<string> {
  const accountId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.model_provider_accounts (
       id, organization_id, provider, billing_identity, identity_hash,
       billing_route, display_identity
     ) values ($1, $2, $3, $4, $5, 'api', 'switch')`,
    [
      accountId,
      fixture.organizationId,
      PIN.provider,
      billingIdentity,
      `h-${accountId}`,
    ],
  );
  const routeId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.provider_routes (
       id, organization_id, provider, endpoint, model, harness, billing_route,
       credential_location, status, health, provider_account_id
     ) values ($1, $2, $3, 'https://api.provider.example/v1', $4, $5,
       'api_metered', 'harness_host', 'active', 'healthy', $6)`,
    [
      routeId,
      fixture.organizationId,
      PIN.provider,
      PIN.model,
      PIN.harness,
      accountId,
    ],
  );
  return routeId;
}

function switchRule(pipeline: string) {
  return {
    id: crypto.randomUUID(),
    behaviour: "accountSwitching",
    scope: { level: "pipeline", pipeline },
    when: ["usage_limit_reached"],
    switchAccount: true,
    switchTo: ["organization_api_key"],
    locked: false,
  };
}

async function saveRules(fixture: WorkerFixture, rules: unknown[]) {
  await fixture.pgDatabase.query(
    `insert into bakery.organization_account_switching_rules (
       organization_id, rules
     ) values ($1, $2::jsonb)`,
    [fixture.organizationId, JSON.stringify(rules)],
  );
}

async function failOnQuota(fixture: WorkerFixture, seeded: Seeded) {
  const body = resultBody(seeded.assignment, {
    status: "failed",
    fault: {
      type: "about:blank",
      title: "Harness failed",
      status: 502,
      detail: "The provider says the usage limit is reached.",
      code: "quota_exceeded",
      requestId: crypto.randomUUID(),
      retryable: false,
    },
  });
  const response = await workerRequest(
    fixture,
    seeded.worker.credential,
    `/v1/worker/attempts/${seeded.assignment.attemptId}/result`,
    body,
    { idempotencyKey: crypto.randomUUID() },
  );
  assertEquals(response.status, 200, await response.text());
}

async function jobState(fixture: WorkerFixture, jobId: string) {
  return (await fixture.pgDatabase.query<{
    status: string;
    billing: { billingAccountId: string };
  }>(
    "select status, billing from bakery.jobs where id = $1",
    [jobId],
  )).rows[0]!;
}

async function decisions(fixture: WorkerFixture, jobId: string) {
  return (await fixture.pgDatabase.query<{
    task_id: string;
    pipeline: string;
    decision: {
      outcome: string;
      condition: string;
      appliedRule: { id: string } | null;
    };
    target_route_id: string | null;
    route_continuation_id: string | null;
    refused_reason: string | null;
  }>(
    `select task_id, pipeline, decision, target_route_id,
            route_continuation_id, refused_reason
       from bakery.account_switching_decisions where job_id = $1`,
    [jobId],
  )).rows;
}

test("account switching: a bug pipeline rule moves a task whose usage limit is reached to the organization key", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedAttempt(fixture, "bug");
    const source = await seedRoute(fixture, PIN.billingAccountId);
    const target = await seedRoute(fixture, ORGANIZATION_KEY);
    const rule = switchRule("bug");
    await saveRules(fixture, [rule]);

    await failOnQuota(fixture, seeded);

    const job = await jobState(fixture, seeded.assignment.jobId);
    assertEquals(job.status, "queued");
    assertEquals(job.billing.billingAccountId, ORGANIZATION_KEY);
    const recorded = await decisions(fixture, seeded.assignment.jobId);
    assertEquals(recorded.length, 1);
    const [decision] = recorded;
    assertEquals(decision!.task_id, seeded.taskId);
    assertEquals(decision!.pipeline, "bug");
    assertEquals(decision!.decision.outcome, "switch");
    assertEquals(decision!.decision.condition, "usage_limit_reached");
    assertEquals(decision!.decision.appliedRule?.id, rule.id);
    assertEquals(decision!.target_route_id, target);
    assertEquals(decision!.refused_reason, null);
    const continuation = (await fixture.pgDatabase.query<{
      id: string;
      source_route_id: string;
      target_route_id: string;
    }>(
      `select id, source_route_id, target_route_id
         from bakery.route_continuations where job_id = $1`,
      [seeded.assignment.jobId],
    )).rows;
    assertEquals(continuation.length, 1);
    assertEquals(continuation[0]!.id, decision!.route_continuation_id);
    assertEquals(continuation[0]!.source_route_id, source);
    assertEquals(continuation[0]!.target_route_id, target);
  }));

test("account switching: with no rule saved a task never switches and nothing is recorded", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedAttempt(fixture, "bug");
    await seedRoute(fixture, PIN.billingAccountId);
    await seedRoute(fixture, ORGANIZATION_KEY);

    await failOnQuota(fixture, seeded);

    const job = await jobState(fixture, seeded.assignment.jobId);
    assertEquals(job.status, "failed");
    assertEquals(job.billing.billingAccountId, PIN.billingAccountId);
    assertEquals(await decisions(fixture, seeded.assignment.jobId), []);
  }));

test("account switching: a rule on another pipeline leaves the task in place and the task records no rule applied", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedAttempt(fixture, "feature");
    await seedRoute(fixture, PIN.billingAccountId);
    await seedRoute(fixture, ORGANIZATION_KEY);
    await saveRules(fixture, [switchRule("bug")]);

    await failOnQuota(fixture, seeded);

    const job = await jobState(fixture, seeded.assignment.jobId);
    assertEquals(job.status, "failed");
    assertEquals(job.billing.billingAccountId, PIN.billingAccountId);
    const recorded = await decisions(fixture, seeded.assignment.jobId);
    assertEquals(recorded.length, 1);
    assertEquals(recorded[0]!.pipeline, "feature");
    assertEquals(recorded[0]!.decision.outcome, "no_rule");
    assertEquals(recorded[0]!.decision.appliedRule, null);
    assertEquals(recorded[0]!.route_continuation_id, null);
  }));

test("account switching: a switch rule with no eligible target is refused, the job fails and billing stays put", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedAttempt(fixture, "bug");
    await seedRoute(fixture, PIN.billingAccountId);
    const rule = switchRule("bug");
    await saveRules(fixture, [rule]);

    await failOnQuota(fixture, seeded);

    const job = await jobState(fixture, seeded.assignment.jobId);
    assertEquals(job.status, "failed");
    assertEquals(job.billing.billingAccountId, PIN.billingAccountId);
    const recorded = await decisions(fixture, seeded.assignment.jobId);
    assertEquals(recorded.length, 1);
    assertEquals(recorded[0]!.decision.appliedRule?.id, rule.id);
    assertEquals(recorded[0]!.target_route_id, null);
    assertEquals(recorded[0]!.route_continuation_id, null);
    assertEquals(recorded[0]!.refused_reason, "no_allowed_account");
    const continuations = await fixture.pgDatabase.query(
      "select id from bakery.route_continuations where job_id = $1",
      [seeded.assignment.jobId],
    );
    assertEquals(continuations.rows.length, 0);
  }));
