import { assert, assertEquals } from "@std/assert";
import { authTestOrigin, cleanupAuthFixture } from "./auth.ts";
import { addMember } from "./run-requests.ts";
import { browserStartBody } from "./browser-sign-in.ts";
import {
  adminRequest,
  closeWorkerOrganization,
  registeredWorker,
  workerFixtureCapabilities,
  workerRequest,
  type WorkerScope,
} from "./worker-execution.ts";
import type { withWorkerFixture } from "./worker-execution/scenarios.ts";

export type SignInFixture = Parameters<
  Parameters<typeof withWorkerFixture>[0]
>[0];

const PROTOCOL = { "X-Bakery-Worker-Protocol-Version": "2" };

export type SignInRow = {
  id: string;
  workerHostId: string;
  machineName: string;
  personId: string;
  personName: string;
  mine: boolean;
  modelProviderAccountId: string | null;
  agentKey: string;
  provider: string;
  plan: string | null;
  status: string;
  lastCheckedAt: string | null;
  changeKind: string | null;
  changedById: string | null;
  changedByName: string | null;
  changedAt: string | null;
};

export type SignInPage = { items: SignInRow[]; nextCursor: string | null };

export async function linkedMachine(fixture: SignInFixture, name: string) {
  const worker = await registeredWorker(fixture, { name });
  const inventory = await workerRequest(
    fixture,
    worker.credential,
    "/v1/worker/inventory",
    {
      reportId: crypto.randomUUID(),
      hostGeneration: worker.registration.registrationGeneration,
      expectedInventoryRevision: 1,
      components: [{
        componentKey: "harness.claude",
        kind: "harness",
        actualVersion: "1.0",
        installOwner: "bakery",
        adapterVersion: "1.0",
        observedAt: "2026-09-20T00:00:00.000Z",
        capabilities: [...workerFixtureCapabilities],
        maintenanceSupport: { remoteLogin: "device" },
      }],
      checks: [{
        checkId: "capability:git",
        checkVersion: "1",
        status: "pass",
        observedAt: "2026-09-20T00:00:00.000Z",
      }],
    },
    { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
  );
  assertEquals(inventory.status, 200, await inventory.clone().text());
  await inventory.body?.cancel();
  return { worker, hostId: worker.registration.workerHostId };
}

export async function signIn(
  fixture: SignInFixture,
  machine: Awaited<ReturnType<typeof linkedMachine>>,
  identity: string,
  scope?: WorkerScope,
) {
  const created = await adminRequest(
    fixture,
    `/v1/workers/${machine.hostId}/provider-bindings`,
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
  const binding = await created.json() as { id: string };
  return await completeSignIn(fixture, machine, binding.id, identity, scope);
}

export async function completeSignIn(
  fixture: SignInFixture,
  machine: Awaited<ReturnType<typeof linkedMachine>>,
  bindingId: string,
  identity: string,
  scope?: WorkerScope,
) {
  const binding = { id: bindingId };
  const attempt = await adminRequest(
    fixture,
    `/v1/workers/${machine.hostId}/provider-bindings/${binding.id}/auth-attempts`,
    await browserStartBody(fixture, machine.hostId),
    { method: "POST", idempotencyKey: crypto.randomUUID(), scope },
  );
  assertEquals(attempt.status, 201, await attempt.clone().text());
  const { authAttemptId } = await attempt.json() as { authAttemptId: string };
  const completion = await workerRequest(
    fixture,
    machine.worker.credential,
    `/v1/worker/provider-auth-attempts/${authAttemptId}/reports`,
    {
      reportId: crypto.randomUUID(),
      phase: "completion",
      result: {
        billingIdentity: `acct_${identity}`,
        displayIdentity: identity,
      },
    },
    { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
  );
  assertEquals(completion.status, 200, await completion.clone().text());
  await completion.body?.cancel();
  const account = await fixture.pgDatabase.query<{ accountId: string | null }>(
    `select model_provider_account_id as "accountId"
       from bakery.worker_provider_bindings where id = $1`,
    [binding.id],
  );
  const accountId = account.rows[0]?.accountId ?? null;
  assert(accountId !== null);
  return { bindingId: binding.id, hostId: machine.hostId, accountId };
}

export async function withMember(
  fixture: SignInFixture,
  label: string,
  role: "developer" | "admin" | "viewer",
  work: (member: WorkerScope) => Promise<void>,
) {
  const member = await addMember(fixture, label, role);
  const scope: WorkerScope = {
    email: member.email,
    principalId: member.principalId,
    adminCookie: member.cookie,
    organizationId: fixture.organizationId,
    ownsAuthIdentity: false,
  };
  try {
    await work(scope);
  } finally {
    await closeWorkerOrganization(fixture.pgDatabase, fixture.organizationId);
    await cleanupAuthFixture(fixture.pgDatabase, [scope.email]);
  }
}

export async function readAs(
  fixture: SignInFixture,
  path: string,
  scope?: WorkerScope,
) {
  return await fixture.app.fetch(
    new Request(`${authTestOrigin}${path}`, {
      headers: {
        cookie: scope?.adminCookie ?? fixture.adminCookie,
        origin: fixture.config.publicBaseUrl,
        "Bakery-Organization-Id": scope?.organizationId ??
          fixture.organizationId,
      },
    }),
  );
}

export async function readPage(
  fixture: SignInFixture,
  path: string,
  scope?: WorkerScope,
): Promise<SignInPage> {
  const response = await readAs(fixture, path, scope);
  assertEquals(response.status, 200, await response.clone().text());
  return await response.json() as SignInPage;
}

export async function bindingAction(
  fixture: SignInFixture,
  placement: { hostId: string; bindingId: string },
  verb: "turn-offs" | "turn-ons" | "sign-outs",
  scope?: WorkerScope,
) {
  return await adminRequest(
    fixture,
    `/v1/workers/${placement.hostId}/provider-bindings/${placement.bindingId}/${verb}`,
    {},
    { method: "POST", idempotencyKey: crypto.randomUUID(), scope },
  );
}

export async function displayName(fixture: SignInFixture, principalId: string) {
  const rows = await fixture.pgDatabase.query<{ name: string }>(
    "select display_name as name from bakery.principals where id = $1",
    [principalId],
  );
  return rows.rows[0]?.name ?? "";
}

export const IDENTITY_FIELDS = [
  "displayIdentity",
  "billingIdentity",
  "credentialLocation",
  "authMode",
  "secretId",
  "email",
];

export function assertNoIdentity(body: unknown, identities: readonly string[]) {
  const text = JSON.stringify(body);
  for (const identity of identities) {
    assert(!text.includes(identity), `response leaked ${identity}`);
  }
  for (const field of IDENTITY_FIELDS) {
    assert(!text.includes(`"${field}"`), `response carried ${field}`);
  }
}
