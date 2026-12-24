import {
  generateSignInKeyPair,
  sealSignInCode,
  type SignInCodeBinding,
} from "../../packages/contracts/src/sign-in-code.ts";
import { assertEquals } from "./assert.ts";
import {
  adminRequest,
  registeredWorker,
  workerFixtureCapabilities,
  workerRequest,
  type WorkerScope,
} from "./worker-execution.ts";
import type { withWorkerFixture } from "./worker-execution/scenarios.ts";

type Fixture = Parameters<Parameters<typeof withWorkerFixture>[0]>[0];

const PROTOCOL = { "X-Bakery-Worker-Protocol-Version": "2" };

export const CLAUDE_AGENT = {
  componentKey: "harness.claude",
  provider: "anthropic",
  remoteLogin: "browser",
} as const;

export const CODEX_AGENT = {
  componentKey: "harness.codex",
  provider: "openai",
  remoteLogin: "device",
} as const;

export async function signInMachine(
  fixture: Fixture,
  name: string,
  agent: {
    componentKey: string;
    provider: string;
    remoteLogin: string;
  } = CLAUDE_AGENT,
) {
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
        componentKey: agent.componentKey,
        kind: "harness",
        actualVersion: "1.0",
        installOwner: "bakery",
        adapterVersion: "1.0",
        observedAt: "2026-09-20T00:00:00.000Z",
        capabilities: [...workerFixtureCapabilities],
        maintenanceSupport: { remoteLogin: agent.remoteLogin },
      }],
      checks: [],
    },
    { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
  );
  assertEquals(inventory.status, 200, await inventory.clone().text());
  await inventory.body?.cancel();
  const hostId = worker.registration.workerHostId;
  const created = await adminRequest(
    fixture,
    `/v1/workers/${hostId}/provider-bindings`,
    {
      componentKey: agent.componentKey,
      provider: agent.provider,
      billingRoute: "subscription",
      authMode: "host_native",
      credentialLocation: "harness_host",
    },
    { idempotencyKey: crypto.randomUUID() },
  );
  assertEquals(created.status, 201, await created.clone().text());
  const { id: bindingId } = await created.json() as { id: string };
  return { worker, hostId, bindingId };
}

export type SignInMachine = Awaited<ReturnType<typeof signInMachine>>;

function attemptsPath(machine: SignInMachine) {
  return `/v1/workers/${machine.hostId}/provider-bindings/${machine.bindingId}/auth-attempts`;
}

export async function startSignIn(
  fixture: Fixture,
  machine: SignInMachine,
  body: Record<string, unknown>,
  scope?: WorkerScope,
) {
  const response = await adminRequest(fixture, attemptsPath(machine), body, {
    idempotencyKey: crypto.randomUUID(),
    scope,
  });
  assertEquals(response.status, 201, await response.clone().text());
  return await response.json() as { authAttemptId: string; flow: string };
}

export async function startRemoteSignIn(
  fixture: Fixture,
  machine: SignInMachine,
  scope?: WorkerScope,
) {
  const browser = await generateSignInKeyPair();
  const attempt = await startSignIn(fixture, machine, {
    browserPublicKey: browser.publicKey,
  }, scope);
  const binding: SignInCodeBinding = {
    authAttemptId: attempt.authAttemptId,
    workerHostId: machine.hostId,
    personId: scope?.principalId ?? fixture.principalId,
  };
  return { ...attempt, browser, binding };
}

export function reportSignIn(
  fixture: Fixture,
  machine: SignInMachine,
  authAttemptId: string,
  body: Record<string, unknown>,
) {
  return workerRequest(
    fixture,
    machine.worker.credential,
    `/v1/worker/provider-auth-attempts/${authAttemptId}/reports`,
    { reportId: crypto.randomUUID(), ...body },
    { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
  );
}

export async function reportClaudeLink(
  fixture: Fixture,
  machine: SignInMachine,
  authAttemptId: string,
) {
  const worker = await generateSignInKeyPair();
  const response = await reportSignIn(fixture, machine, authAttemptId, {
    phase: "link_ready",
    link: "https://claude.ai/oauth/authorize?state=fake",
    codeNeeded: true,
    workerPublicKey: worker.publicKey,
  });
  assertEquals(response.status, 200, await response.clone().text());
  await response.body?.cancel();
  return worker;
}

export function listSignIns(fixture: Fixture, machine: SignInMachine) {
  return workerRequest(
    fixture,
    machine.worker.credential,
    "/v1/worker/provider-auth-attempts",
    undefined,
    { method: "GET", headers: { ...PROTOCOL } },
  );
}

export function claimCode(
  fixture: Fixture,
  machine: SignInMachine,
  authAttemptId: string,
) {
  return workerRequest(
    fixture,
    machine.worker.credential,
    `/v1/worker/provider-auth-attempts/${authAttemptId}/code-claims`,
    {},
    { headers: { ...PROTOCOL } },
  );
}

export function sendCode(
  fixture: Fixture,
  machine: SignInMachine,
  authAttemptId: string,
  body: Record<string, unknown>,
  scope?: WorkerScope,
) {
  return adminRequest(
    fixture,
    `${attemptsPath(machine)}/${authAttemptId}/codes`,
    body,
    { scope },
  );
}

export async function sealedCode(
  binding: SignInCodeBinding,
  workerPublicKey: string,
  code: string,
) {
  return {
    codeEnvelope: await sealSignInCode(
      "to_machine",
      binding,
      workerPublicKey,
      code,
    ),
  };
}

export function readSignIn(
  fixture: Fixture,
  machine: SignInMachine,
  authAttemptId: string,
  scope?: WorkerScope,
) {
  return adminRequest(
    fixture,
    `${attemptsPath(machine)}/${authAttemptId}`,
    undefined,
    { method: "GET", scope },
  );
}

export function cancelSignIn(
  fixture: Fixture,
  machine: SignInMachine,
  authAttemptId: string,
  scope?: WorkerScope,
) {
  return adminRequest(
    fixture,
    `${attemptsPath(machine)}/${authAttemptId}`,
    {},
    { method: "PATCH", idempotencyKey: crypto.randomUUID(), scope },
  );
}

export async function relayColumns(fixture: Fixture, authAttemptId: string) {
  return (await fixture.pgDatabase.query<{
    link: string | null;
    browserKey: string | null;
    workerKey: string | null;
    deviceEnvelope: unknown;
    codeEnvelope: unknown;
  }>(
    `select link, browser_public_key as "browserKey",
            worker_public_key as "workerKey",
            device_code_envelope as "deviceEnvelope",
            code_envelope as "codeEnvelope"
       from bakery.worker_provider_auth_attempts where id = $1`,
    [authAttemptId],
  )).rows[0];
}

export const CLEARED_RELAY = {
  link: null,
  browserKey: null,
  workerKey: null,
  deviceEnvelope: null,
  codeEnvelope: null,
};
