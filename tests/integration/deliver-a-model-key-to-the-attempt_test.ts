import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { openSecretsFixture } from "../helpers/secrets.ts";
import {
  adminRequest,
  registeredWorker,
  seedEligibleJob,
  type WorkerFixture,
  workerFixtureCapabilities,
  workerRequest,
} from "../helpers/worker-execution.ts";
import type { WorkerAssignment } from "../helpers/worker-execution/scenarios.ts";
import { seedEligibleNonmodelJob } from "../helpers/worker-execution/nonmodel-job.ts";
import { seedFundedModelJob } from "../helpers/funded-model-job.ts";
import { addMember } from "../helpers/run-requests.ts";
import {
  cleanupCoordinatorScopes,
  fund as fundCoordinatorTurn,
  seedAgentAndTurn,
  seedConversation,
} from "../helpers/coordinator-turn-jobs.ts";
import {
  permittedAccountPlacement,
  readJobKeyScope,
} from "@bakery/persistence/model-key-coverage";

type SecretsFixture = Awaited<ReturnType<typeof openSecretsFixture>>;
type Worker = Awaited<ReturnType<typeof registeredWorker>>;

const OBSERVED = "2026-11-28T00:00:00.000Z";

function asWorkerFixture(f: SecretsFixture): WorkerFixture {
  return {
    app: f.fixture.app,
    pgDatabase: f.fixture.pgDatabase,
    runtimePgDatabase: f.fixture.pgDatabase,
    config: f.fixture.config,
    email: "fixture-owned-by-secrets-helper@example.test",
    organizationId: f.organizationId,
    principalId: f.principalId,
    adminCookie: f.adminCookie,
    ownsAuthIdentity: false,
    workerHostIds: [],
    close: () => Promise.resolve(),
    releaseFixture: () => {},
  };
}

const HARNESS_COMPONENTS = ["harness.claude", "harness.codex", "harness.pi"];

async function reportHarnesses(
  fixture: WorkerFixture,
  worker: Worker,
  checks: readonly Record<string, unknown>[] = [],
) {
  const response = await workerRequest(
    fixture,
    worker.credential,
    "/v1/worker/inventory",
    {
      reportId: crypto.randomUUID(),
      hostGeneration: worker.registration.registrationGeneration,
      expectedInventoryRevision: 1,
      components: HARNESS_COMPONENTS.map((componentKey) => ({
        componentKey,
        kind: "harness",
        actualVersion: "1.0",
        installOwner: "external",
        adapterVersion: "1.0",
        observedAt: OBSERVED,
        capabilities: workerFixtureCapabilities,
        maintenanceSupport: { remoteLogin: "none" },
      })),
      checks,
    },
    {
      headers: { "X-Bakery-Worker-Protocol-Version": "2" },
      idempotencyKey: crypto.randomUUID(),
    },
  );
  assertEquals(response.status, 200, await response.clone().text());
  await response.body?.cancel();
}

async function saveKey(
  f: SecretsFixture,
  applicationId: string,
  provider: string,
  value: string,
  policy: { principals?: string[]; actions?: string[] } = {},
): Promise<string> {
  const created = await f.request("/v1/secrets", {
    applicationId,
    name: `Model key ${crypto.randomUUID().slice(0, 8)}`,
    provider,
    value,
    allowedPrincipalIds: policy.principals ?? [f.principalId],
    allowedActions: policy.actions ?? ["model.inference"],
  }, crypto.randomUUID());
  assertEquals(created.status, 201, await created.clone().text());
  return (await created.json() as { id: string }).id;
}

function bindKey(
  fixture: WorkerFixture,
  worker: Worker,
  secretId: string,
  provider = "anthropic",
  componentKey = "harness.claude",
): Promise<Response> {
  return adminRequest(
    fixture,
    `/v1/workers/${worker.registration.workerHostId}/provider-bindings`,
    {
      componentKey,
      provider,
      billingRoute: "api_metered",
      authMode: "api_secret",
      credentialLocation: "bakery_secret",
      secretId,
    },
    { idempotencyKey: crypto.randomUUID() },
  );
}

async function claimMeteredJob(
  fixture: WorkerFixture,
  worker: Worker,
  billingRoute: string,
  agent: { harness: string; provider: string } = {
    harness: "claude_code",
    provider: "anthropic",
  },
): Promise<{ assignment: WorkerAssignment; applicationId: string }> {
  const job = await seedEligibleNonmodelJob(
    fixture.pgDatabase,
    fixture.organizationId,
    fixture.principalId,
  );
  const claimKey = crypto.randomUUID();
  const response = await workerRequest(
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
  assertEquals(response.status, 200, await response.clone().text());
  const assignment = await response.json() as WorkerAssignment;
  assertEquals(assignment.jobId, job.jobId);
  await fixture.pgDatabase.query(
    `update bakery.jobs
        set agent_config = jsonb_set(coalesce(agent_config, '{}'::jsonb), '{harness}', to_jsonb($4::text)),
            billing = jsonb_build_object('provider', $5::text, 'billingRoute', $3::text)
      where organization_id = $1 and id = $2`,
    [
      fixture.organizationId,
      job.jobId,
      billingRoute,
      agent.harness,
      agent.provider,
    ],
  );
  return { assignment, applicationId: job.applicationId };
}

function readModelKey(
  fixture: WorkerFixture,
  worker: Worker,
  assignment: WorkerAssignment,
  fence = assignment.fence,
): Promise<Response> {
  return Promise.resolve(fixture.app.fetch(
    new Request(
      `${fixture.config.publicBaseUrl}/v1/worker/attempts/${assignment.attemptId}/model-key`,
      {
        headers: {
          authorization: `Bearer ${worker.credential}`,
          "X-Worker-Session-Id": worker.registration.workerSessionId,
          "X-Worker-Session-Generation":
            worker.registration.workerSessionGeneration,
          "X-Worker-Lease-Token": assignment.leaseToken,
          "X-Worker-Fence": fence,
          "X-Bakery-Worker-Protocol-Version": "2",
        },
      },
    ),
  ));
}

async function refusal(response: Response): Promise<[number, string]> {
  const body = await response.json() as { code: string; reason?: string };
  return [response.status, body.reason ?? body.code];
}

Deno.test("the worker holding the lease reads the bound model key, and nothing else can", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const worker = await registeredWorker(fixture, {
      name: "issue70-model-key",
    });
    const { assignment, applicationId } = await claimMeteredJob(
      fixture,
      worker,
      "api",
    );
    await reportHarnesses(fixture, worker);

    assertEquals(
      await refusal(await readModelKey(fixture, worker, assignment)),
      [409, "model_key_unbound"],
    );

    const value = `sk-ant-fixture-${crypto.randomUUID()}`;
    const secretId = await saveKey(f, applicationId, "anthropic", value);
    const bound = await bindKey(fixture, worker, secretId);
    assertEquals(bound.status, 201, await bound.clone().text());
    const binding = await bound.json() as { id: string };

    const read = await readModelKey(fixture, worker, assignment);
    assertEquals(read.status, 200, await read.clone().text());
    assertEquals(read.headers.get("Cache-Control"), "no-store");
    assertEquals(await read.json(), { provider: "anthropic", apiKey: value });

    const stale = await readModelKey(
      fixture,
      worker,
      assignment,
      String(BigInt(assignment.fence) + 1n),
    );
    assert(stale.status >= 400 && stale.status < 500);
    await stale.body?.cancel();

    await fixture.pgDatabase.query(
      `update bakery.worker_provider_bindings set enabled = false where id = $1`,
      [binding.id],
    );
    assertEquals(
      await refusal(await readModelKey(fixture, worker, assignment)),
      [409, "model_key_unbound"],
    );
  } finally {
    await f.cleanup();
  }
});

Deno.test("a subscription job gets no key even when the machine has one bound", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const worker = await registeredWorker(fixture, {
      name: "issue70-subscription",
    });
    const { assignment, applicationId } = await claimMeteredJob(
      fixture,
      worker,
      "subscription",
    );
    await reportHarnesses(fixture, worker);
    const secretId = await saveKey(
      f,
      applicationId,
      "anthropic",
      `sk-ant-fixture-${crypto.randomUUID()}`,
    );
    const bound = await bindKey(fixture, worker, secretId);
    assertEquals(bound.status, 201, await bound.clone().text());
    await bound.body?.cancel();
    assertEquals(
      await refusal(await readModelKey(fixture, worker, assignment)),
      [409, "model_key_not_metered"],
    );
  } finally {
    await f.cleanup();
  }
});

Deno.test("a binding refuses a key saved for another provider", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const worker = await registeredWorker(fixture, {
      name: "issue70-mismatch",
    });
    await reportHarnesses(fixture, worker);
    const job = await seedEligibleJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const openaiKey = await saveKey(
      f,
      job.applicationId,
      "openai",
      `sk-fixture-${crypto.randomUUID()}`,
    );
    const refused = await bindKey(fixture, worker, openaiKey);
    assertEquals(refused.status, 422, await refused.clone().text());
    const problem = await refused.json() as { issues?: { code: string }[] };
    assertEquals(
      problem.issues?.map((issue) => issue.code),
      ["model_key_provider_mismatch"],
    );
    const rows = await fixture.pgDatabase.query(
      `select id from bakery.worker_provider_bindings where worker_host_id = $1`,
      [worker.registration.workerHostId],
    );
    assertEquals(rows.rows, []);
  } finally {
    await f.cleanup();
  }
});

Deno.test("each coding agent's job reads the key bound to its own harness", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    for (
      const [harness, provider, componentKey] of [
        ["claude_code", "anthropic", "harness.claude"],
        ["codex", "openai", "harness.codex"],
        ["pi", "openrouter", "harness.pi"],
      ] as const
    ) {
      const worker = await registeredWorker(fixture, {
        name: `issue70-${harness}`,
      });
      const { assignment, applicationId } = await claimMeteredJob(
        fixture,
        worker,
        "api",
        { harness, provider },
      );
      await reportHarnesses(fixture, worker);
      const value = `${provider}-fixture-${crypto.randomUUID()}`;
      const secretId = await saveKey(f, applicationId, provider, value);
      const bound = await bindKey(
        fixture,
        worker,
        secretId,
        provider,
        componentKey,
      );
      assertEquals(bound.status, 201, await bound.clone().text());
      await bound.body?.cancel();
      const read = await readModelKey(fixture, worker, assignment);
      assertEquals(
        read.status,
        200,
        `${harness}: ${await read.clone().text()}`,
      );
      assertEquals(await read.json(), { provider, apiKey: value });
      const audits = await fixture.pgDatabase.query<
        { details: Record<string, unknown> }
      >(
        `select details from bakery.audit_events
          where operation = 'worker.modelKey' and resource_id = $1::text`,
        [secretId],
      );
      assertEquals(audits.rows.length, 1);
      assertEquals(audits.rows[0]!.details.attemptId, assignment.attemptId);
      assertEquals(audits.rows[0]!.details.startedBy, f.principalId);
      const reader = await fixture.pgDatabase.query<{ matches: boolean }>(
        `select audit.principal_id = host.principal_id as matches
           from bakery.audit_events audit
           join bakery.worker_hosts host on host.id = $2
          where audit.operation = 'worker.modelKey' and audit.resource_id = $1::text`,
        [secretId, worker.registration.workerHostId],
      );
      assertEquals(reader.rows[0]?.matches, true);
    }
  } finally {
    await f.cleanup();
  }
});

Deno.test("a key outside the job's project or its own allowed list is never released", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const cases = [
      {
        name: "issue70-project",
        reason: "model_key_project_mismatch",
        save: (_applicationId: string) =>
          saveKey(
            f,
            f.applicationB,
            "anthropic",
            `sk-ant-${crypto.randomUUID()}`,
          ),
      },
      {
        name: "issue70-allowed",
        reason: "model_key_not_allowed",
        save: (applicationId: string) =>
          saveKey(
            f,
            applicationId,
            "anthropic",
            `sk-ant-${crypto.randomUUID()}`,
            {
              principals: [],
            },
          ),
      },
    ];
    for (const item of cases) {
      const worker = await registeredWorker(fixture, { name: item.name });
      const { assignment, applicationId } = await claimMeteredJob(
        fixture,
        worker,
        "api",
      );
      await reportHarnesses(fixture, worker);
      const secretId = await item.save(applicationId);
      const bound = await bindKey(fixture, worker, secretId);
      assertEquals(bound.status, 201, await bound.clone().text());
      await bound.body?.cancel();
      assertEquals(
        await refusal(await readModelKey(fixture, worker, assignment)),
        [409, item.reason],
      );
      const audits = await fixture.pgDatabase.query(
        `select 1 from bakery.audit_events
          where operation = 'worker.modelKey' and resource_id = $1::text`,
        [secretId],
      );
      assertEquals(audits.rows, []);
    }
  } finally {
    await f.cleanup();
  }
});

Deno.test("an attempt that is being canceled gets no key", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const worker = await registeredWorker(fixture, {
      name: "issue70-canceling",
    });
    const { assignment, applicationId } = await claimMeteredJob(
      fixture,
      worker,
      "api",
    );
    await reportHarnesses(fixture, worker);
    const secretId = await saveKey(
      f,
      applicationId,
      "anthropic",
      `sk-ant-${crypto.randomUUID()}`,
    );
    const bound = await bindKey(fixture, worker, secretId);
    assertEquals(bound.status, 201, await bound.clone().text());
    await bound.body?.cancel();
    await fixture.pgDatabase.query(
      `update bakery.job_attempts set status = 'canceling' where id = $1`,
      [assignment.attemptId],
    );
    assertEquals(
      await refusal(await readModelKey(fixture, worker, assignment)),
      [409, "model_key_attempt_ending"],
    );
  } finally {
    await f.cleanup();
  }
});

Deno.test("a key whose bytes cannot be read is refused and leaves no audit row", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const worker = await registeredWorker(fixture, {
      name: "issue70-unreadable",
    });
    const { assignment, applicationId } = await claimMeteredJob(
      fixture,
      worker,
      "api",
    );
    await reportHarnesses(fixture, worker);
    const secretId = await saveKey(
      f,
      applicationId,
      "anthropic",
      `sk-ant-${crypto.randomUUID()}`,
    );
    const bound = await bindKey(fixture, worker, secretId);
    assertEquals(bound.status, 201, await bound.clone().text());
    await bound.body?.cancel();
    await fixture.pgDatabase.query(
      `update bakery.secret_versions set key_id = 'another-key-v9' where secret_id = $1`,
      [secretId],
    );
    assertEquals(
      await refusal(await readModelKey(fixture, worker, assignment)),
      [409, "model_key_unreadable"],
    );
    const audits = await fixture.pgDatabase.query(
      `select 1 from bakery.audit_events
        where operation = 'worker.modelKey' and resource_id = $1::text`,
      [secretId],
    );
    assertEquals(audits.rows, []);
  } finally {
    await f.cleanup();
  }
});

Deno.test("a policy update cannot give a key the other kind of secret's action", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const job = await seedEligibleNonmodelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const modelKey = await saveKey(
      f,
      job.applicationId,
      "anthropic",
      `sk-ant-${crypto.randomUUID()}`,
    );
    const refused = await f.request(
      `/v1/secrets/${modelKey}`,
      {
        applicationId: job.applicationId,
        allowedPrincipalIds: [f.principalId],
        allowedActions: ["identity.read"],
      },
      crypto.randomUUID(),
      f.organizationId,
      { method: "PATCH", ifMatch: '"v1"' },
    );
    assertEquals(refused.status, 422, await refused.clone().text());
    await refused.body?.cancel();
    const kept = await fixture.pgDatabase.query<{ allowed_actions: unknown }>(
      `select allowed_actions from bakery.secrets where id = $1`,
      [modelKey],
    );
    assertEquals(kept.rows[0]?.allowed_actions, ["model.inference"]);
  } finally {
    await f.cleanup();
  }
});

const MODEL_CHECK_FAILS = [{
  checkId: "capability:model",
  checkVersion: "claude-auth-1",
  status: "fail",
  reason: "claude_auth_unavailable",
  observedAt: OBSERVED,
}];

async function keyOnlyMachine(
  f: SecretsFixture,
  fixture: WorkerFixture,
  name: string,
  policy?: { principals?: string[]; actions?: string[] },
  bind = true,
) {
  const worker = await registeredWorker(fixture, { name });
  await reportHarnesses(fixture, worker, MODEL_CHECK_FAILS);
  const job = await seedFundedModelJob(
    fixture.pgDatabase,
    fixture.organizationId,
    fixture.principalId,
  );
  if (bind) {
    const secretId = await saveKey(
      f,
      job.applicationId,
      "openai",
      `sk-${crypto.randomUUID()}`,
      policy,
    );
    const bound = await bindKey(
      fixture,
      worker,
      secretId,
      "openai",
      "harness.pi",
    );
    assertEquals(bound.status, 201, await bound.clone().text());
    await bound.body?.cancel();
  }
  return { worker, jobId: job.jobId };
}

const CAPABILITIES_WITHOUT_MODEL = workerFixtureCapabilities.filter((
  capability,
) => capability !== "model");

async function claimStatus(fixture: WorkerFixture, worker: Worker) {
  const claimKey = crypto.randomUUID();
  const response = await workerRequest(
    fixture,
    worker.credential,
    "/v1/worker/claims",
    {
      claimKey,
      workerHostId: worker.registration.workerHostId,
      capabilities: CAPABILITIES_WITHOUT_MODEL,
    },
    { idempotencyKey: claimKey },
  );
  const body = response.status === 200
    ? await response.json() as { jobId: string }
    : (await response.body?.cancel(), null);
  return { status: response.status, jobId: body?.jobId ?? null };
}

async function meteredModelReady(fixture: WorkerFixture, worker: Worker) {
  const response = await adminRequest(
    fixture,
    `/v1/workers/${worker.registration.workerHostId}/dispatch-blockers`,
    undefined,
    { method: "GET" },
  );
  assertEquals(response.status, 200, await response.clone().text());
  return (await response.json() as { meteredModelReady: boolean })
    .meteredModelReady;
}

Deno.test("a machine with no model login but a bound key takes the api-paid job", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const { worker, jobId } = await keyOnlyMachine(
      f,
      fixture,
      "issue70-key-only",
    );
    assertEquals(await meteredModelReady(fixture, worker), true);
    assertEquals(await claimStatus(fixture, worker), { status: 200, jobId });
  } finally {
    await f.cleanup();
  }
});

Deno.test("a machine with no model login gets nothing without a usable key", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const unbound = await keyOnlyMachine(
      f,
      fixture,
      "issue70-no-key",
      undefined,
      false,
    );
    assertEquals(await meteredModelReady(fixture, unbound.worker), false);
    assertEquals((await claimStatus(fixture, unbound.worker)).status, 204);
    await fixture.pgDatabase.query(
      `update bakery.jobs set status = 'canceled' where id = $1`,
      [unbound.jobId],
    );
    const disallowed = await keyOnlyMachine(f, fixture, "issue70-not-allowed", {
      principals: [],
    });
    assertEquals(await meteredModelReady(fixture, disallowed.worker), true);
    assertEquals((await claimStatus(fixture, disallowed.worker)).status, 204);
  } finally {
    await f.cleanup();
  }
});

Deno.test("a bound key never holds back work that needs no model", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const { worker, jobId } = await keyOnlyMachine(
      f,
      fixture,
      "issue70-nonmodel",
    );
    await fixture.pgDatabase.query(
      `update bakery.jobs set status = 'canceled' where id = $1`,
      [jobId],
    );
    const check = await seedEligibleNonmodelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    assertEquals(await claimStatus(fixture, worker), {
      status: 200,
      jobId: check.jobId,
    });
  } finally {
    await f.cleanup();
  }
});

Deno.test("a machine whose only key version has expired is not ready for api-paid work", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const { worker } = await keyOnlyMachine(f, fixture, "issue70-expired");
    assertEquals(await meteredModelReady(fixture, worker), true);
    await fixture.pgDatabase.query(
      `update bakery.secret_versions as version
          set expires_at = clock_timestamp() - interval '1 minute'
         from bakery.worker_provider_bindings as binding
        where binding.worker_host_id = $1
          and version.secret_id = binding.secret_id`,
      [worker.registration.workerHostId],
    );
    assertEquals(await meteredModelReady(fixture, worker), false);
    assertEquals((await claimStatus(fixture, worker)).status, 204);
  } finally {
    await f.cleanup();
  }
});

function readAccountPlacement(
  fixture: WorkerFixture,
  worker: Worker,
  assignment: WorkerAssignment,
  fence = assignment.fence,
): Promise<Response> {
  return Promise.resolve(fixture.app.fetch(
    new Request(
      `${fixture.config.publicBaseUrl}/v1/worker/attempts/${assignment.attemptId}/account-placement`,
      {
        headers: {
          authorization: `Bearer ${worker.credential}`,
          "X-Worker-Session-Id": worker.registration.workerSessionId,
          "X-Worker-Session-Generation":
            worker.registration.workerSessionGeneration,
          "X-Worker-Lease-Token": assignment.leaseToken,
          "X-Worker-Fence": fence,
          "X-Bakery-Worker-Protocol-Version": "2",
        },
      },
    ),
  ));
}

async function subscriptionPlacement(
  fixture: WorkerFixture,
  worker: Worker,
  owner: string | null,
): Promise<{ bindingId: string; accountId: string }> {
  const created = await adminRequest(
    fixture,
    `/v1/workers/${worker.registration.workerHostId}/provider-bindings`,
    {
      componentKey: "harness.claude",
      provider: "anthropic",
      billingRoute: "subscription",
      authMode: "host_native",
      credentialLocation: "harness_host",
    },
    { idempotencyKey: crypto.randomUUID() },
  );
  assertEquals(created.status, 201, await created.clone().text());
  const bindingId = (await created.json() as { id: string }).id;
  const account = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.model_provider_accounts
       (organization_id, provider, billing_identity, identity_hash,
        billing_route, display_identity, owner_principal_id, kind)
     values ($1, 'anthropic', $2, $2, 'subscription', 'Claude Max', $3,
             'subscription')
     returning id`,
    [fixture.organizationId, crypto.randomUUID(), owner],
  );
  const accountId = account.rows[0]!.id;
  await fixture.pgDatabase.query(
    `update bakery.worker_provider_bindings
        set model_provider_account_id = $2
      where id = $1`,
    [bindingId, accountId],
  );
  return { bindingId, accountId };
}

async function placementIdOf(response: Response): Promise<string | null> {
  assertEquals(response.status, 200, await response.clone().text());
  assertEquals(response.headers.get("cache-control"), "no-store");
  return (await response.json() as { placementId: string | null })
    .placementId;
}

Deno.test("the attempt reads the placement of the person who started it, never another person's", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const worker = await registeredWorker(fixture, {
      name: "issue1137-account-placement",
    });
    const { assignment } = await claimMeteredJob(
      fixture,
      worker,
      "subscription",
    );
    await reportHarnesses(fixture, worker);
    const { bindingId, accountId } = await subscriptionPlacement(
      fixture,
      worker,
      f.principalId,
    );
    assertEquals(
      await placementIdOf(
        await readAccountPlacement(fixture, worker, assignment),
      ),
      bindingId,
    );

    await fixture.pgDatabase.query(
      "update bakery.model_provider_accounts set owner_principal_id = null where id = $1",
      [accountId],
    );
    assertEquals(
      await placementIdOf(
        await readAccountPlacement(fixture, worker, assignment),
      ),
      null,
    );

    await fixture.pgDatabase.query(
      "update bakery.model_provider_accounts set owner_principal_id = $2 where id = $1",
      [accountId, f.principalId],
    );
    await fixture.pgDatabase.query(
      "update bakery.worker_provider_bindings set safe_problem = 'signed_out_on_request' where id = $1",
      [bindingId],
    );
    assertEquals(
      await placementIdOf(
        await readAccountPlacement(fixture, worker, assignment),
      ),
      null,
    );

    await fixture.pgDatabase.query(
      "update bakery.worker_provider_bindings set safe_problem = null, enabled = false where id = $1",
      [bindingId],
    );
    assertEquals(
      await placementIdOf(
        await readAccountPlacement(fixture, worker, assignment),
      ),
      null,
    );

    const stale = await readAccountPlacement(
      fixture,
      worker,
      assignment,
      String(BigInt(assignment.fence) + 1n),
    );
    assert(stale.status >= 400, await stale.clone().text());
    await stale.body?.cancel();
  } finally {
    await f.cleanup();
  }
});

const HARNESS_CAPABILITIES = [
  ...workerFixtureCapabilities,
  "harness:claude_code",
];

const MODEL_CHECK_PASSES = [{
  checkId: "capability:model",
  checkVersion: "claude-auth-1",
  status: "pass",
  observedAt: OBSERVED,
}];

async function subscriptionModelJob(
  fixture: WorkerFixture,
  principalId = fixture.principalId,
): Promise<string> {
  const job = await seedFundedModelJob(
    fixture.pgDatabase,
    fixture.organizationId,
    principalId,
    {
      agentConfig: {
        harness: "claude_code",
        billing: {
          provider: "anthropic",
          billingAccountId: "budget-test-account",
          model: "claude-fixture",
          billingRoute: "subscription",
          maxTokens: 1000,
          maxUsdReservation: 0.1,
          pricingMetadataSnapshot: "budget-test-price-v1",
        },
      },
    },
  );
  return job.jobId;
}

Deno.test("machine sign-in is available only to its active linker", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const worker = await registeredWorker(fixture, {
      name: "machine-owner-sign-in",
      slots: 2,
      capabilities: HARNESS_CAPABILITIES,
    });
    await reportHarnesses(fixture, worker, MODEL_CHECK_PASSES);
    const other = await addMember(fixture, "Other Machine Member", "developer");

    const ownerJob = await subscriptionModelJob(fixture);
    assertEquals(await claimWithModel(fixture, worker), {
      status: 200,
      jobId: ownerJob,
    });

    const otherJob = await subscriptionModelJob(fixture, other.principalId);
    assertEquals((await claimWithModel(fixture, worker)).status, 204);
    assertEquals(await choiceFor(fixture, worker, otherJob), {
      ok: false,
      reason: "no_permitted_account",
    });

    const unlinkedWorker = await registeredWorker(fixture, {
      name: "machine-without-consumed-enrollment",
      capabilities: HARNESS_CAPABILITIES,
    });
    await reportHarnesses(fixture, unlinkedWorker, MODEL_CHECK_PASSES);
    await fixture.pgDatabase.query(
      `update bakery.worker_enrollments
          set consumed_at = null
        where id = $1`,
      [unlinkedWorker.enrollment.enrollmentId],
    );
    const unlinkedJob = await subscriptionModelJob(fixture);
    assertEquals((await claimWithModel(fixture, unlinkedWorker)).status, 204);
    assertEquals(await choiceFor(fixture, unlinkedWorker, unlinkedJob), {
      ok: false,
      reason: "no_permitted_account",
    });
  } finally {
    await f.cleanup();
  }
});

async function claimWithModel(fixture: WorkerFixture, worker: Worker) {
  const claimKey = crypto.randomUUID();
  const response = await workerRequest(
    fixture,
    worker.credential,
    "/v1/worker/claims",
    {
      claimKey,
      workerHostId: worker.registration.workerHostId,
      capabilities: HARNESS_CAPABILITIES,
    },
    { idempotencyKey: claimKey },
  );
  const body = response.status === 200
    ? await response.json() as { jobId: string }
    : (await response.body?.cancel(), null);
  return { status: response.status, jobId: body?.jobId ?? null };
}

async function choiceFor(
  fixture: WorkerFixture,
  worker: Worker,
  jobId: string,
) {
  const client = await fixture.pgDatabase.connect();
  try {
    return await permittedAccountPlacement(
      client,
      fixture.organizationId,
      worker.registration.workerHostId,
      await readJobKeyScope(client, fixture.organizationId, jobId),
    );
  } finally {
    client.release();
  }
}

Deno.test("a machine with placements refuses a job whose starter has none there: no_permitted_account", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const worker = await registeredWorker(fixture, {
      name: "issue1137-no-permitted-account",
      capabilities: HARNESS_CAPABILITIES,
    });
    await reportHarnesses(fixture, worker, MODEL_CHECK_PASSES);
    const { accountId } = await subscriptionPlacement(fixture, worker, null);
    const jobId = await subscriptionModelJob(fixture);
    assertEquals(await choiceFor(fixture, worker, jobId), {
      ok: false,
      reason: "no_permitted_account",
    });
    assertEquals((await claimWithModel(fixture, worker)).status, 204);

    await fixture.pgDatabase.query(
      "update bakery.model_provider_accounts set owner_principal_id = $2 where id = $1",
      [accountId, f.principalId],
    );
    assertEquals(await claimWithModel(fixture, worker), {
      status: 200,
      jobId,
    });
  } finally {
    await f.cleanup();
  }
});

Deno.test("a machine with no placements for the agent still takes the job in its default home", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const worker = await registeredWorker(fixture, {
      name: "issue1137-no-placements",
      capabilities: HARNESS_CAPABILITIES,
    });
    await reportHarnesses(fixture, worker, MODEL_CHECK_PASSES);
    const jobId = await subscriptionModelJob(fixture);
    assertEquals(await choiceFor(fixture, worker, jobId), {
      ok: true,
      placementId: null,
    });
    assertEquals(await claimWithModel(fixture, worker), {
      status: 200,
      jobId,
    });
  } finally {
    await f.cleanup();
  }
});

Deno.test("chat turn account placement follows the trigger message author", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const worker = await registeredWorker(fixture, {
      name: "chat-turn-account-owner",
      capabilities: HARNESS_CAPABILITIES,
    });
    await reportHarnesses(fixture, worker, MODEL_CHECK_PASSES);
    const other = await addMember(fixture, "Other turn author", "developer");

    const seed = await seedConversation(
      fixture.pgDatabase,
      fixture.organizationId,
      f.principalId,
      "owner-turn",
    );
    const scope = await seedAgentAndTurn(fixture.pgDatabase, seed);
    const { job } = await fundCoordinatorTurn(fixture.runtimePgDatabase, scope);
    const askedBy = async (authorId: string) => {
      await fixture.pgDatabase.query(
        `update bakery.messages as message set author_id = $2
           from bakery.conversation_turns as turn,
                bakery.jobs as queued
          where queued.id = $1
            and turn.id = queued.conversation_turn_id
            and message.id = turn.trigger_message_id`,
        [job.jobId, authorId],
      );
      return await choiceFor(fixture, worker, job.jobId);
    };
    const refused = { ok: false, reason: "no_permitted_account" } as const;

    assertEquals(await askedBy(f.principalId), {
      ok: true,
      placementId: null,
    });
    assertEquals(await askedBy(other.principalId), refused);

    const placement = await subscriptionPlacement(
      fixture,
      worker,
      f.principalId,
    );
    assertEquals(await askedBy(f.principalId), {
      ok: true,
      placementId: placement.bindingId,
    });
    assertEquals(await askedBy(other.principalId), refused);
  } finally {
    await cleanupCoordinatorScopes(f.fixture.pgDatabase, f.organizationId);
    await f.cleanup();
  }
});

Deno.test("with two placements for the same starter on one machine, the lower id wins until a per-person default exists", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const worker = await registeredWorker(fixture, {
      name: "issue1137-lowest-placement",
    });
    const { assignment } = await claimMeteredJob(
      fixture,
      worker,
      "subscription",
    );
    await reportHarnesses(fixture, worker);
    const first = await subscriptionPlacement(fixture, worker, f.principalId);
    const second = await subscriptionPlacement(fixture, worker, f.principalId);
    assertNotEquals(first.bindingId, second.bindingId);
    const lowest = await fixture.pgDatabase.query<{ id: string }>(
      `select min(id::text) as id from bakery.worker_provider_bindings
        where worker_host_id = $1`,
      [worker.registration.workerHostId],
    );
    assertEquals(
      await placementIdOf(
        await readAccountPlacement(fixture, worker, assignment),
      ),
      lowest.rows[0]!.id,
    );
  } finally {
    await f.cleanup();
  }
});

Deno.test("a second unassigned placement or a repeated key binding for one agent is a 409, never a 500", async () => {
  const f = await openSecretsFixture();
  try {
    const fixture = asWorkerFixture(f);
    const worker = await registeredWorker(fixture, {
      name: "issue1137-duplicate-placement",
    });
    await reportHarnesses(fixture, worker);
    const unassigned = () =>
      adminRequest(
        fixture,
        `/v1/workers/${worker.registration.workerHostId}/provider-bindings`,
        {
          componentKey: "harness.claude",
          provider: "anthropic",
          billingRoute: "subscription",
          authMode: "host_native",
          credentialLocation: "harness_host",
        },
        { idempotencyKey: crypto.randomUUID() },
      );
    const created = await unassigned();
    assertEquals(created.status, 201, await created.clone().text());
    await created.body?.cancel();
    assertEquals(await refusal(await unassigned()), [
      409,
      "placement_already_exists",
    ]);

    const job = await seedEligibleNonmodelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const secretId = await saveKey(
      f,
      job.applicationId,
      "openai",
      `sk-${crypto.randomUUID()}`,
    );
    const bound = await bindKey(
      fixture,
      worker,
      secretId,
      "openai",
      "harness.pi",
    );
    assertEquals(bound.status, 201, await bound.clone().text());
    await bound.body?.cancel();
    assertEquals(
      await refusal(
        await bindKey(fixture, worker, secretId, "openai", "harness.pi"),
      ),
      [409, "placement_already_exists"],
    );
    const rows = await fixture.pgDatabase.query<{ count: number }>(
      `select count(*)::int as count from bakery.worker_provider_bindings
        where worker_host_id = $1`,
      [worker.registration.workerHostId],
    );
    assertEquals(rows.rows[0]!.count, 2);
  } finally {
    await f.cleanup();
  }
});
