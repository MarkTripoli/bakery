// Machine readiness contract suite: the 15 new machine-readiness/provider-binding
// action entries round-trip through the real server routes with input and
// output validated against the generated contract schemas.
import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import {
  adminRequest,
  enrollWorker,
  problemCode,
  registeredWorker,
  registerWorker,
  workerCredential,
  workerRequest,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { sweepExecutionRetention } from "../../apps/server/src/modules/execution/coordination.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import {
  assertNoIdentity,
  bindingAction,
  IDENTITY_FIELDS,
  linkedMachine,
  readPage,
  signIn,
} from "../helpers/provider-sign-ins.ts";
import { browserStartBody } from "../helpers/browser-sign-in.ts";
import {
  claimCode,
  listSignIns,
  readSignIn,
  reportClaudeLink,
  sealedCode,
  sendCode,
  signInMachine,
  startRemoteSignIn,
} from "../helpers/remote-sign-in.ts";

const OBSERVED = "2026-09-20T00:00:00.000Z";

test("remote sign-in entries answer their generated contracts", () =>
  withWorkerFixture(async (fixture) => {
    const machine = await signInMachine(fixture, "issue2429-contract");
    const signIn = await startRemoteSignIn(fixture, machine);
    contractSchemas.WorkerProviderAuthAttemptList.parse(
      await (await listSignIns(fixture, machine)).json(),
    );
    const worker = await reportClaudeLink(
      fixture,
      machine,
      signIn.authAttemptId,
    );
    const read = await readSignIn(fixture, machine, signIn.authAttemptId);
    assertEquals(read.headers.get("Cache-Control"), "no-store");
    contractSchemas.WorkerProviderAuthAttempt.parse(await read.json());
    const body = contractSchemas.WorkerProviderAuthCodeSubmit.parse(
      await sealedCode(signIn.binding, worker.publicKey, "made-up-code-1188"),
    );
    const sent = await sendCode(fixture, machine, signIn.authAttemptId, body);
    assertEquals(sent.status, 200, await sent.clone().text());
    contractSchemas.WorkerProviderAuthAttempt.parse(await sent.json());
    const claimed = await claimCode(fixture, machine, signIn.authAttemptId);
    assertEquals(claimed.status, 200, await claimed.clone().text());
    contractSchemas.WorkerProviderAuthCodeClaim.parse(await claimed.json());
  }));

test("enrollment contract entries round-trip status, cancel and replace", () =>
  withWorkerFixture(async (fixture) => {
    const enrollmentResponse = await enrollWorker(fixture, {
      name: "issue59-contract-enroll",
    });
    assertEquals(enrollmentResponse.status, 201);
    const enrollment = contractSchemas.WorkerEnrollment.parse(
      await enrollmentResponse.json(),
    );

    const status = await adminRequest(
      fixture,
      `/v1/worker-enrollments/${enrollment.enrollmentId}`,
      undefined,
      { method: "GET" },
    );
    assertEquals(status.status, 200);
    const statusBody = contractSchemas.EnrollmentStatus.parse(
      await status.json(),
    );
    assertEquals(statusBody.state, "pending");
    assertEquals(statusBody.enrollmentId, enrollment.enrollmentId);
    assertEquals(statusBody.workerHostId, null);
    assertEquals(statusBody.worker, null);

    const cancelKey = crypto.randomUUID();
    const cancel = await adminRequest(
      fixture,
      `/v1/worker-enrollments/${enrollment.enrollmentId}`,
      {},
      { method: "PATCH", idempotencyKey: cancelKey },
    );
    assertEquals(cancel.status, 200);
    const cancelBody = contractSchemas.EnrollmentStatus.parse(
      await cancel.json(),
    );
    assertEquals(cancelBody.state, "canceled");
    // The original idempotency key replays the stored cancellation response.
    const replay = await adminRequest(
      fixture,
      `/v1/worker-enrollments/${enrollment.enrollmentId}`,
      {},
      { method: "PATCH", idempotencyKey: cancelKey },
    );
    assertEquals(replay.status, 200);
    contractSchemas.EnrollmentStatus.parse(await replay.json());
    // A second cancel verb with a fresh key on an already-canceled enrollment
    // is a state conflict, not a success.
    const duplicate = await adminRequest(
      fixture,
      `/v1/worker-enrollments/${enrollment.enrollmentId}`,
      {},
      { method: "PATCH", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(duplicate.status, 409);
    assertEquals(await problemCode(duplicate), "STATE_CONFLICT");
    const pendingResponse = await enrollWorker(fixture, {
      name: "issue59-contract-enroll",
    });
    assertEquals(pendingResponse.status, 201);
    const pending = contractSchemas.WorkerEnrollment.parse(
      await pendingResponse.json(),
    );
    const replacement = await adminRequest(
      fixture,
      `/v1/worker-enrollments/${pending.enrollmentId}/replacements`,
      {},
      { method: "POST", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(replacement.status, 201);
    const replacementResponse = contractSchemas.WorkerEnrollment.parse(
      await replacement.json(),
    );
    assertEquals(
      replacementResponse.enrollmentId !== pending.enrollmentId,
      true,
    );
    // The replaced predecessor stays inspectable with its derived state.
    const inspect = await workerRequest(
      fixture,
      workerCredential(),
      "/v1/worker/enrollment-inspection",
      { enrollmentToken: pending.enrollmentToken },
      { idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(inspect.status, 200);
    const inspection = contractSchemas.WorkerEnrollmentInspection.parse(
      await inspect.json(),
    );
    assertEquals(inspection.name, "issue59-contract-enroll");
    assertEquals(inspection.state, "canceled");
    const replacedConflict = await adminRequest(
      fixture,
      `/v1/worker-enrollments/${pending.enrollmentId}/replacements`,
      {},
      { method: "POST", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(replacedConflict.status, 409);
    assertEquals(await problemCode(replacedConflict), "STATE_CONFLICT");
  }));

async function replaceAndRegister(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  enrollmentId: string,
  name: string,
) {
  const key = crypto.randomUUID();
  const replacement = await adminRequest(
    fixture,
    `/v1/worker-enrollments/${enrollmentId}/replacements`,
    {},
    { method: "POST", idempotencyKey: key },
  );
  assertEquals(replacement.status, 201);
  const successor = contractSchemas.WorkerEnrollment.parse(
    await replacement.json(),
  );
  assertEquals(successor.enrollmentId !== enrollmentId, true);
  const replay = await adminRequest(
    fixture,
    `/v1/worker-enrollments/${enrollmentId}/replacements`,
    {},
    { method: "POST", idempotencyKey: key },
  );
  assertEquals(replay.status, 201);
  assertEquals(
    contractSchemas.WorkerEnrollment.parse(await replay.json()).enrollmentId,
    successor.enrollmentId,
  );
  const second = await adminRequest(
    fixture,
    `/v1/worker-enrollments/${enrollmentId}/replacements`,
    {},
    { method: "POST", idempotencyKey: crypto.randomUUID() },
  );
  assertEquals(second.status, 409);
  assertEquals(await problemCode(second), "STATE_CONFLICT");
  const registration = await registerWorker(
    fixture,
    successor.enrollmentToken,
    workerCredential(),
    { name },
  );
  assertEquals(registration.status, 200);
  return successor;
}

test("a canceled setup gets a new working command", () =>
  withWorkerFixture(async (fixture) => {
    const enrolled = contractSchemas.WorkerEnrollment.parse(
      await (await enrollWorker(fixture, { name: "issue1175-canceled" }))
        .json(),
    );
    const cancel = await adminRequest(
      fixture,
      `/v1/worker-enrollments/${enrolled.enrollmentId}`,
      {},
      { method: "PATCH", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(cancel.status, 200);
    await replaceAndRegister(
      fixture,
      enrolled.enrollmentId,
      "issue1175-canceled",
    );
  }));

test("an expired setup gets a new working command after the retention sweep", () =>
  withWorkerFixture(async (fixture) => {
    const enrolled = contractSchemas.WorkerEnrollment.parse(
      await (await enrollWorker(fixture, { name: "issue1175-expired" }))
        .json(),
    );
    await fixture.pgDatabase.query(
      `update bakery.worker_enrollments
       set expires_at = clock_timestamp() - interval '25 hours'
       where organization_id = $1 and id = $2`,
      [fixture.organizationId, enrolled.enrollmentId],
    );
    await withPgTransaction(
      fixture.runtimePgDatabase,
      (transaction) => sweepExecutionRetention(transaction),
    );
    const status = await adminRequest(
      fixture,
      `/v1/worker-enrollments/${enrolled.enrollmentId}`,
      undefined,
      { method: "GET" },
    );
    assertEquals(status.status, 200);
    assertEquals(
      contractSchemas.EnrollmentStatus.parse(await status.json()).state,
      "expired",
    );
    await replaceAndRegister(
      fixture,
      enrolled.enrollmentId,
      "issue1175-expired",
    );
    await withPgTransaction(
      fixture.runtimePgDatabase,
      (transaction) => sweepExecutionRetention(transaction),
    );
  }));

test("an old repair setup cannot get a new command once another repair took over", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1175-old-repair",
    });
    const hostId = worker.registration.workerHostId;
    const revoked = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/revocations`,
      {},
      { method: "POST", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(revoked.status, 200);
    const startRepair = async () => {
      const response = await adminRequest(
        fixture,
        `/v1/workers/${hostId}/enrollments`,
        {},
        { method: "POST", idempotencyKey: crypto.randomUUID() },
      );
      assertEquals(response.status, 201);
      return contractSchemas.WorkerEnrollment.parse(await response.json());
    };
    const replaceFirst = (first: string) =>
      adminRequest(
        fixture,
        `/v1/worker-enrollments/${first}/replacements`,
        {},
        { method: "POST", idempotencyKey: crypto.randomUUID() },
      );
    const first = await startRepair();
    await fixture.pgDatabase.query(
      `update bakery.worker_enrollments
       set expires_at = clock_timestamp() - interval '1 second'
       where organization_id = $1 and id = $2`,
      [fixture.organizationId, first.enrollmentId],
    );
    const second = await startRepair();
    const whilePending = await replaceFirst(first.enrollmentId);
    assertEquals(whilePending.status, 409);
    assertEquals(await problemCode(whilePending), "STATE_CONFLICT");
    const registration = await registerWorker(
      fixture,
      second.enrollmentToken,
      workerCredential(),
      { name: "issue1175-old-repair", protocolVersion: 2 },
    );
    assertEquals(registration.status, 200);
    const afterRepair = await replaceFirst(first.enrollmentId);
    assertEquals(afterRepair.status, 409);
    assertEquals(await problemCode(afterRepair), "STATE_CONFLICT");
  }));

test("inspection schema reports the organization intent before registration", () =>
  withWorkerFixture(async (fixture) => {
    const enrollmentResponse = await enrollWorker(fixture, {
      name: "issue59-contract-inspect",
      slots: 2,
    });
    const enrollment = contractSchemas.WorkerEnrollment.parse(
      await enrollmentResponse.json(),
    );
    const inspect = await workerRequest(
      fixture,
      workerCredential(),
      "/v1/worker/enrollment-inspection",
      { enrollmentToken: enrollment.enrollmentToken },
      { idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(inspect.status, 200);
    assertEquals(
      inspect.headers.get("Cache-Control"),
      "no-store",
    );
    const inspection = contractSchemas.WorkerEnrollmentInspection.parse(
      await inspect.json(),
    );
    assertEquals(inspection.slots, 2);
    assertEquals(inspection.state, "pending");
  }));

test("inventory report, components list and host projection match schemas", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue59-contract-inventory",
      capabilities: ["git"],
    });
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
          observedAt: OBSERVED,
          capabilities: ["git"],
          maintenanceSupport: { remoteLogin: "device" },
        }],
        checks: [{
          checkId: "capability:git",
          checkVersion: "1",
          componentKey: "harness.claude",
          status: "pass",
          observedAt: OBSERVED,
        }],
      },
      {
        headers: { "X-Bakery-Worker-Protocol-Version": "2" },
        idempotencyKey: crypto.randomUUID(),
      },
    );
    assertEquals(inventory.status, 200);
    const receipt = contractSchemas.WorkerInventoryReceipt.parse(
      await inventory.json(),
    );
    assertEquals(receipt.acceptedComponents, 1);
    assertEquals(receipt.acceptedChecks, 1);
    assertEquals(receipt.inventoryRevision > 0, true);
    assertEquals(receipt.replayed, false);

    const components = await adminRequest(
      fixture,
      `/v1/workers/${worker.registration.workerHostId}/components?limit=25`,
      undefined,
      { method: "GET" },
    );
    assertEquals(components.status, 200);
    const componentItems = (contractSchemas["Page<WorkerComponent>"].parse(
      await components.json(),
    ) as unknown as { items: { componentKey: string }[] }).items;
    assertEquals(componentItems.length, 1);
    assertEquals(componentItems[0].componentKey, "harness.claude");

    const binding = await adminRequest(
      fixture,
      `/v1/workers/${worker.registration.workerHostId}/provider-bindings`,
      {
        componentKey: "harness.claude",
        provider: "anthropic",
        billingRoute: "subscription",
        enabled: true,
        authMode: "host_native",
        credentialLocation: "harness_host",
      },
      { idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(binding.status, 201);
    const bindingBody = contractSchemas.WorkerProviderBinding.parse(
      await binding.json(),
    ) as unknown as Record<string, string>;
    const list = await adminRequest(
      fixture,
      `/v1/workers/${worker.registration.workerHostId}/provider-bindings?limit=25`,
      undefined,
      { method: "GET" },
    );
    assertEquals(list.status, 200);
    const bindingPage = contractSchemas["Page<WorkerProviderBinding>"].parse(
      await list.json(),
    ) as unknown as { items: { id: string; authGeneration: number }[] };
    assertEquals(bindingPage.items.length, 1);
    assertEquals(bindingPage.items[0].id, bindingBody.id);
    assertEquals(bindingPage.items[0].authGeneration, 1);

    const update = await adminRequest(
      fixture,
      `/v1/workers/${worker.registration.workerHostId}/provider-bindings/${bindingBody.id}`,
      { enabled: false },
      {
        method: "PATCH",
        idempotencyKey: crypto.randomUUID(),
        headers: { "If-Match": '"1"' },
      },
    );
    assertEquals(update.status, 200);
    contractSchemas.WorkerProviderBinding.parse(await update.json());

    const patchBinding = (ifMatch: string) =>
      adminRequest(
        fixture,
        `/v1/workers/${worker.registration.workerHostId}/provider-bindings/${bindingBody.id}`,
        { enabled: true },
        {
          method: "PATCH",
          idempotencyKey: crypto.randomUUID(),
          headers: { "If-Match": ifMatch },
        },
      );
    const clientFormat = await patchBinding('"v2"');
    assertEquals(clientFormat.status, 200, await clientFormat.clone().text());
    const bareBinding = await patchBinding('"3"');
    assertEquals(bareBinding.status, 200, await bareBinding.clone().text());
    assertEquals((await patchBinding('"v9"')).status, 412);

    const hostPath = `/v1/workers/${worker.registration.workerHostId}`;
    const host = await adminRequest(fixture, hostPath, undefined, {
      method: "GET",
    });
    const { version } = await host.json() as { version: number };
    const patchHost = (ifMatch: string) =>
      adminRequest(fixture, hostPath, { status: "draining" }, {
        method: "PATCH",
        idempotencyKey: crypto.randomUUID(),
        headers: { "If-Match": ifMatch },
      });
    assertEquals((await patchHost(`"v${version + 7}"`)).status, 412);
    const hostUpdated = await patchHost(`"v${version}"`);
    assertEquals(hostUpdated.status, 200, await hostUpdated.clone().text());
    const bareHost = await patchHost(`"${version + 1}"`);
    assertEquals(bareHost.status, 200, await bareHost.clone().text());
  }));

test("coding agents serve their payment methods; bindings keep to them (#68)", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue68-payment-methods",
      capabilities: ["git"],
    });
    const hostId = worker.registration.workerHostId;
    const inventory = await workerRequest(
      fixture,
      worker.credential,
      "/v1/worker/inventory",
      {
        reportId: crypto.randomUUID(),
        hostGeneration: worker.registration.registrationGeneration,
        expectedInventoryRevision: 1,
        components: ["harness.claude", "harness.pi", "harness.bakery"].map((
          componentKey,
        ) => ({
          componentKey,
          kind: "harness",
          actualVersion: "1.0",
          installOwner: "bakery",
          adapterVersion: "1.0",
          observedAt: OBSERVED,
          capabilities: ["git"],
          maintenanceSupport: { remoteLogin: "device" },
        })),
        checks: [],
      },
      {
        headers: { "X-Bakery-Worker-Protocol-Version": "2" },
        idempotencyKey: crypto.randomUUID(),
      },
    );
    assertEquals(inventory.status, 200);
    const components = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/components?limit=25`,
      undefined,
      { method: "GET" },
    );
    assertEquals(components.status, 200);
    const methods = Object.fromEntries(
      (contractSchemas["Page<WorkerComponent>"].parse(
        await components.json(),
      ) as unknown as {
        items: { componentKey: string; paymentMethods: string[] }[];
      }).items.map((item) => [item.componentKey, item.paymentMethods]),
    );
    assertEquals(methods, {
      "harness.bakery": [],
      "harness.claude": ["subscription", "api_metered"],
      "harness.pi": ["api_metered", "local"],
    });

    const bind = (billingRoute: string) =>
      adminRequest(
        fixture,
        `/v1/workers/${hostId}/provider-bindings`,
        {
          componentKey: "harness.pi",
          provider: "openrouter",
          billingRoute,
          enabled: true,
          authMode: "host_native",
          credentialLocation: "harness_host",
        },
        { idempotencyKey: crypto.randomUUID() },
      );
    // Pi takes no subscription: a new binding on it is refused, with the reason.
    const refused = await bind("subscription");
    assertEquals(refused.status, 422);
    const refusedBody = await refused.json() as Record<string, unknown>;
    assertEquals(refusedBody.code, "VALIDATION_FAILED");
    assertEquals(refusedBody.issues, [{
      path: ["billingRoute"],
      message: "This coding agent does not accept this way of paying.",
      code: "payment_method_unsupported",
    }]);

    const accepted = await bind("api_metered");
    assertEquals(accepted.status, 201);
    const binding = contractSchemas.WorkerProviderBinding.parse(
      await accepted.json(),
    ) as unknown as { id: string; paymentMethodSupported: boolean };
    assertEquals(binding.paymentMethodSupported, true);

    // Changing the route to one Pi does not take is refused too.
    const rerouted = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/provider-bindings/${binding.id}`,
      { billingRoute: "subscription" },
      {
        method: "PATCH",
        idempotencyKey: crypto.randomUUID(),
        headers: { "If-Match": '"1"' },
      },
    );
    assertEquals(rerouted.status, 422);
    assertEquals(
      (await rerouted.json() as { issues: { code: string }[] }).issues[0]
        .code,
      "payment_method_unsupported",
    );

    // A binding saved before the rule still reads, flagged as needing attention.
    await fixture.pgDatabase.query(
      `update bakery.worker_provider_bindings set billing_route = 'subscription'
        where id = $1`,
      [binding.id],
    );
    const list = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/provider-bindings?limit=25`,
      undefined,
      { method: "GET" },
    );
    assertEquals(list.status, 200);
    const [legacy] = (contractSchemas["Page<WorkerProviderBinding>"].parse(
      await list.json(),
    ) as unknown as {
      items: { billingRoute: string; paymentMethodSupported: boolean }[];
    }).items;
    assertEquals(legacy.billingRoute, "subscription");
    assertEquals(legacy.paymentMethodSupported, false);

    // Re-sending its own unchanged route is no change: a full-body save of the
    // older binding succeeds (#68 ruling).
    const resaved = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/provider-bindings/${binding.id}`,
      { billingRoute: "subscription", enabled: false },
      {
        method: "PATCH",
        idempotencyKey: crypto.randomUUID(),
        headers: { "If-Match": '"1"' },
      },
    );
    assertEquals(resaved.status, 200, await resaved.clone().text());
    // Re-sending only the unchanged route changes nothing: the version holds,
    // so another editor's If-Match stays valid.
    const versionOf = async () =>
      (await fixture.pgDatabase.query<{ version: number }>(
        `select version from bakery.worker_provider_bindings where id = $1`,
        [binding.id],
      )).rows[0].version;
    const before = await versionOf();
    const trail = async () =>
      (await fixture.pgDatabase.query<{ events: number; audits: number }>(
        `select
           (select count(*)::int from bakery.domain_events
             where aggregate_id = $1) as events,
           (select count(*)::int from bakery.audit_events
             where resource_id = $1::text) as audits`,
        [binding.id],
      )).rows[0];
    const trailBefore = await trail();
    const noop = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/provider-bindings/${binding.id}`,
      { billingRoute: "subscription" },
      {
        method: "PATCH",
        idempotencyKey: crypto.randomUUID(),
        headers: { "If-Match": `"${before}"` },
      },
    );
    assertEquals(noop.status, 200, await noop.clone().text());
    assertEquals(await versionOf(), before);
    // ...and records nothing: no event, no audit row.
    assertEquals(await trail(), trailBefore);

    // A component the table does not know supports no route: refused on bind
    // (fail closed), and an older binding on it reads as needing attention.
    const unknown = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/provider-bindings`,
      {
        componentKey: "harness.bakery",
        provider: "anthropic",
        billingRoute: "api_metered",
        enabled: true,
        authMode: "host_native",
        credentialLocation: "harness_host",
      },
      { idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(unknown.status, 422);
    assertEquals(
      (await unknown.json() as { issues: { code: string }[] }).issues[0].code,
      "payment_method_unsupported",
    );
    await fixture.pgDatabase.query(
      `update bakery.worker_provider_bindings set component_key = 'harness.bakery'
        where id = $1`,
      [binding.id],
    );
    const unknownList = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/provider-bindings?limit=25`,
      undefined,
      { method: "GET" },
    );
    assertEquals(unknownList.status, 200);
    assertEquals(
      (contractSchemas["Page<WorkerProviderBinding>"].parse(
        await unknownList.json(),
      ) as unknown as { items: { paymentMethodSupported: boolean }[] }).items[0]
        .paymentMethodSupported,
      false,
    );
  }));

test("provider auth attempt entries round-trip create, read, report and cancel", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue59-contract-auth",
      capabilities: ["git"],
    });
    const hostId = worker.registration.workerHostId;
    await workerRequest(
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
          observedAt: OBSERVED,
          capabilities: ["git"],
          maintenanceSupport: { remoteLogin: "device" },
        }],
        checks: [{
          checkId: "capability:git",
          checkVersion: "1",
          status: "pass",
          observedAt: OBSERVED,
        }],
      },
      {
        headers: { "X-Bakery-Worker-Protocol-Version": "2" },
        idempotencyKey: crypto.randomUUID(),
      },
    );
    const created = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/provider-bindings`,
      {
        componentKey: "harness.claude",
        provider: "anthropic",
        billingRoute: "subscription",
        authMode: "host_native",
        credentialLocation: "harness_host",
      },
      { idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(created.status, 201);
    const binding = (await created.json()) as { id: string; version: number };

    const attempt = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/provider-bindings/${binding.id}/auth-attempts`,
      await browserStartBody(fixture, hostId),
      { method: "POST", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(attempt.status, 201);
    const attemptCreated = contractSchemas.WorkerProviderAuthAttemptCreated
      .parse(await attempt.json());
    assertEquals(attemptCreated.flow, "remote_device");
    assertEquals(attemptCreated.state, "pending");
    assertEquals(attemptCreated.instructions, null);

    const challengeKey = crypto.randomUUID();
    const challenge = await workerRequest(
      fixture,
      worker.credential,
      `/v1/worker/provider-auth-attempts/${attemptCreated.authAttemptId}/reports`,
      { reportId: crypto.randomUUID(), phase: "challenge_requested" },
      {
        headers: { "X-Bakery-Worker-Protocol-Version": "2" },
        idempotencyKey: challengeKey,
      },
    );
    assertEquals(challenge.status, 200);
    assertEquals(challenge.headers.get("Cache-Control"), "no-store");
    const challengeBody = contractSchemas.WorkerProviderAuthAttempt.parse(
      await challenge.json(),
    );
    assertEquals(challengeBody.state, "challenge_issued");
    const challengePayload = challengeBody.challenge as { nonce: string };
    assertEquals(typeof challengePayload.nonce, "string");

    const read = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/provider-bindings/${binding.id}/auth-attempts/${attemptCreated.authAttemptId}`,
      undefined,
      { method: "GET" },
    );
    assertEquals(read.status, 200);
    contractSchemas.WorkerProviderAuthAttempt.parse(await read.json());

    const canceled = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/provider-bindings/${binding.id}/auth-attempts/${attemptCreated.authAttemptId}`,
      {},
      { method: "PATCH", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(canceled.status, 200);
    assertEquals(
      contractSchemas.WorkerProviderAuthAttempt.parse(await canceled.json())
        .state,
      "canceled",
    );
  }));

test("a signed-in provider account reads back with its owner, kind and plan and no credential", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1137-contract-account",
      capabilities: ["git"],
    });
    const hostId = worker.registration.workerHostId;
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
          observedAt: OBSERVED,
          capabilities: ["git"],
          maintenanceSupport: { remoteLogin: "device" },
        }],
        checks: [{
          checkId: "capability:git",
          checkVersion: "1",
          status: "pass",
          observedAt: OBSERVED,
        }],
      },
      {
        headers: { "X-Bakery-Worker-Protocol-Version": "2" },
        idempotencyKey: crypto.randomUUID(),
      },
    );
    assertEquals(inventory.status, 200);
    const created = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/provider-bindings`,
      {
        componentKey: "harness.claude",
        provider: "anthropic",
        billingRoute: "subscription",
        authMode: "host_native",
        credentialLocation: "harness_host",
      },
      { idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(created.status, 201);
    const binding = (await created.json()) as { id: string };
    const attempt = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/provider-bindings/${binding.id}/auth-attempts`,
      await browserStartBody(fixture, hostId),
      { method: "POST", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(attempt.status, 201);
    const attemptCreated = contractSchemas.WorkerProviderAuthAttemptCreated
      .parse(await attempt.json());
    const completion = await workerRequest(
      fixture,
      worker.credential,
      `/v1/worker/provider-auth-attempts/${attemptCreated.authAttemptId}/reports`,
      {
        reportId: crypto.randomUUID(),
        phase: "completion",
        result: {
          billingIdentity: "acct_issue1137_contract",
          displayIdentity: "c***@example.com",
          plan: "Max 20x",
        },
      },
      {
        headers: { "X-Bakery-Worker-Protocol-Version": "2" },
        idempotencyKey: crypto.randomUUID(),
      },
    );
    assertEquals(completion.status, 200, await completion.clone().text());

    const listed = await adminRequest(
      fixture,
      "/v1/model-provider-accounts",
      undefined,
      { method: "GET" },
    );
    assertEquals(listed.status, 200);
    const body = await listed.text();
    const page = JSON.parse(body) as {
      items: {
        id: string;
        displayIdentity: string;
        ownerPrincipalId: string;
        kind: string;
        plan: string | null;
      }[];
    };
    contractSchemas["Page<ModelProviderAccount>"].parse(page);
    assertEquals(
      page.items.map((account) => ({
        ownerPrincipalId: account.ownerPrincipalId,
        kind: account.kind,
        plan: account.plan,
        displayIdentity: account.displayIdentity,
      })),
      [{
        ownerPrincipalId: fixture.principalId,
        kind: "subscription",
        plan: "Max 20x",
        displayIdentity: "c***@example.com",
      }],
    );
    assertEquals(body.includes("acct_issue1137_contract"), false);
    assertEquals(
      Object.keys(
        (contractSchemas.ModelProviderAccount as unknown as {
          shape: Record<string, unknown>;
        }).shape,
      ).filter((key) =>
        /identityHash|billingIdentity|token|secret|credential/i.test(key)
      ),
      [],
    );
  }));

test("PATCH desiredMode pauses and resumes a worker, rejects a conflicting status, and cannot resume a revoked worker", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue2347-pause-resume",
    });
    const hostId = worker.registration.workerHostId;
    const patch = (body: Record<string, unknown>) =>
      adminRequest(fixture, `/v1/workers/${hostId}`, body, {
        method: "PATCH",
        idempotencyKey: crypto.randomUUID(),
      });
    const paused = await patch({ desiredMode: "paused" });
    assertEquals(paused.status, 200, await paused.clone().text());
    assertEquals(
      contractSchemas.WorkerHost.parse(await paused.json()).desiredMode,
      "paused",
    );
    const resumed = await patch({ desiredMode: "accepting" });
    assertEquals(resumed.status, 200, await resumed.clone().text());
    assertEquals(
      contractSchemas.WorkerHost.parse(await resumed.json()).desiredMode,
      "accepting",
    );
    const both = await patch({ desiredMode: "paused", status: "online" });
    assertEquals(await problemCode(both), "UNPROCESSABLE");
    const revoked = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/revocations`,
      {},
      { method: "POST", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(revoked.status, 200);
    const resumeRevoked = await patch({ desiredMode: "accepting" });
    assertEquals(await problemCode(resumeRevoked), "STATE_CONFLICT");
  }));

test("revocation and re-pair enrollment entries round-trip through registered workers", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue59-contract-repair",
    });
    const hostId = worker.registration.workerHostId;
    const revoked = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/revocations`,
      {},
      { method: "POST", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(revoked.status, 200);
    const revokedBody = contractSchemas.WorkerHost.parse(await revoked.json());
    assertEquals(revokedBody.status, "revoked");
    assertEquals(revokedBody.desiredMode, "revoked");

    const repair = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/enrollments`,
      {},
      { method: "POST", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(repair.status, 201);
    const repairEnrollment = contractSchemas.WorkerEnrollment.parse(
      await repair.json(),
    );
    const rePair = await registerWorker(
      fixture,
      repairEnrollment.enrollmentToken,
      workerCredential(),
      {
        name: "issue59-contract-repair",
        protocolVersion: 2,
      },
    );
    assertEquals(rePair.status, 200);
    const rePairBody = contractSchemas.WorkerRegistrationResult.parse(
      await rePair.json(),
    );
    assertEquals(rePairBody.status, "updated");
    assertEquals(rePairBody.workerHostId, hostId);
  }));

test("malformed machine entries carry the contract problem codes", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue59-contract-errors",
      capabilities: ["git"],
    });
    const staleRevision = await workerRequest(
      fixture,
      worker.credential,
      "/v1/worker/inventory",
      {
        reportId: crypto.randomUUID(),
        hostGeneration: worker.registration.registrationGeneration,
        expectedInventoryRevision: 8,
        components: [],
        checks: [],
      },
      {
        headers: { "X-Bakery-Worker-Protocol-Version": "2" },
        idempotencyKey: crypto.randomUUID(),
      },
    );
    assertEquals(staleRevision.status, 409);
    assertEquals(await problemCode(staleRevision), "STATE_CONFLICT");

    const wrongGeneration = await workerRequest(
      fixture,
      worker.credential,
      "/v1/worker/inventory",
      {
        reportId: crypto.randomUUID(),
        hostGeneration: 999,
        expectedInventoryRevision: 1,
        components: [],
        checks: [],
      },
      {
        headers: { "X-Bakery-Worker-Protocol-Version": "2" },
        idempotencyKey: crypto.randomUUID(),
      },
    );
    assertEquals(wrongGeneration.status, 403);
    assertEquals(await problemCode(wrongGeneration), "AUTH_FORBIDDEN");

    const unknownAttempt = await workerRequest(
      fixture,
      worker.credential,
      `/v1/worker/provider-auth-attempts/${crypto.randomUUID()}/reports`,
      { reportId: crypto.randomUUID(), phase: "failure" },
      {
        headers: { "X-Bakery-Worker-Protocol-Version": "2" },
        idempotencyKey: crypto.randomUUID(),
      },
    );
    assertEquals(unknownAttempt.status, 404);
    assertEquals(await problemCode(unknownAttempt), "RESOURCE_NOT_FOUND");

    const missingIfMatch = await adminRequest(
      fixture,
      `/v1/workers/${worker.registration.workerHostId}/provider-bindings/${crypto.randomUUID()}`,
      { enabled: false },
      { method: "PATCH", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(await problemCode(missingIfMatch), "PRECONDITION_FAILED");
  }));

function detectedAgent(
  componentKey: string,
  agentKey: string,
  actualVersion: string,
  signIn: string,
  detectionTrigger: string,
  observedAt = OBSERVED,
) {
  return {
    componentKey,
    kind: "harness",
    actualVersion,
    installOwner: "external",
    adapterVersion: "agent-detection-1",
    observedAt,
    capabilities: [],
    maintenanceSupport: { remoteLogin: "none", verbs: [] },
    agentKey,
    signIn,
    detectionTrigger,
  };
}

test("a known ACP agent is stored with its source and features and reads back with its supported range", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-acp-known-agent",
      capabilities: ["git"],
    });
    const gemini = {
      ...detectedAgent(
        "harness.acp:gemini",
        "acp:gemini",
        "0.62.0",
        "unknown",
        "schedule",
      ),
      source: "acp_known",
      featureSteering: null,
      featureToolGateway: false,
      featureUsage: true,
    };
    const report = (components: unknown[]) =>
      workerRequest(
        fixture,
        worker.credential,
        "/v1/worker/inventory",
        {
          reportId: crypto.randomUUID(),
          hostGeneration: worker.registration.registrationGeneration,
          expectedInventoryRevision: 1,
          components,
          checks: [],
        },
        {
          headers: { "X-Bakery-Worker-Protocol-Version": "2" },
          idempotencyKey: crypto.randomUUID(),
        },
      );
    const unlisted = await report([{
      ...gemini,
      componentKey: "harness.acp:not-listed",
      agentKey: "acp:not-listed",
    }]);
    assertEquals(await problemCode(unlisted), "UNPROCESSABLE");
    const accepted = await report([gemini]);
    assertEquals(accepted.status, 200);
    await accepted.body?.cancel();
    const response = await adminRequest(
      fixture,
      `/v1/workers/${worker.registration.workerHostId}/components?limit=25`,
      undefined,
      { method: "GET" },
    );
    assertEquals(response.status, 200);
    const page = contractSchemas["Page<WorkerComponent>"].parse(
      await response.json(),
    ) as unknown as { items: Record<string, unknown>[] };
    const item = page.items.find((entry) =>
      entry.componentKey === "harness.acp:gemini"
    );
    assertEquals(
      [
        item?.agentKey,
        item?.source,
        item?.support,
        item?.supportedRange,
        item?.signIn,
        item?.featureSteering,
        item?.featureToolGateway,
        item?.featureUsage,
        item?.paymentMethods,
      ],
      [
        "acp:gemini",
        "acp_known",
        "supported",
        ">=0.2.0",
        "unknown",
        null,
        null,
        null,
        [],
      ],
    );
  }));

test("a detected coding agent reads back with its sign-in state and whether its version is supported", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-detected-agents",
      capabilities: ["git"],
    });
    const hostId = worker.registration.workerHostId;
    const report = async (
      expectedInventoryRevision: number,
      components: unknown[],
    ) => {
      const response = await workerRequest(
        fixture,
        worker.credential,
        "/v1/worker/inventory",
        {
          reportId: crypto.randomUUID(),
          hostGeneration: worker.registration.registrationGeneration,
          expectedInventoryRevision,
          components,
          checks: [],
        },
        {
          headers: { "X-Bakery-Worker-Protocol-Version": "2" },
          idempotencyKey: crypto.randomUUID(),
        },
      );
      assertEquals(response.status, 200);
      return contractSchemas.WorkerInventoryReceipt.parse(
        await response.json(),
      ) as unknown as { inventoryRevision: number };
    };
    const read = async () => {
      const response = await adminRequest(
        fixture,
        `/v1/workers/${hostId}/components?limit=25`,
        undefined,
        { method: "GET" },
      );
      assertEquals(response.status, 200);
      const page = contractSchemas["Page<WorkerComponent>"].parse(
        await response.json(),
      ) as unknown as { items: Record<string, unknown>[] };
      return Object.fromEntries(
        page.items.map((item) => [String(item.componentKey), item]),
      );
    };
    const agentFields = (item: Record<string, unknown> | undefined) => [
      item?.agentKey,
      item?.actualVersion,
      item?.signIn,
      item?.support,
      item?.supportedRange,
      item?.detectionTrigger,
    ];

    const workerRelease = {
      componentKey: "worker.bakery",
      kind: "worker",
      actualVersion: "1.0.0",
      installOwner: "bakery",
      adapterVersion: "1",
      observedAt: OBSERVED,
      capabilities: [],
      maintenanceSupport: { remoteLogin: "none", verbs: [] },
    };
    const others = (trigger: string, observedAt: string) => [
      detectedAgent(
        "harness.codex",
        "codex",
        "0.43.0",
        "signed_out",
        trigger,
        observedAt,
      ),
      detectedAgent(
        "harness.pi",
        "pi",
        "unknown",
        "unknown",
        trigger,
        observedAt,
      ),
      workerRelease,
    ];
    const first = await report(1, [
      detectedAgent(
        "harness.claude",
        "claude_code",
        "2.1.331",
        "signed_in",
        "start",
      ),
      ...others("start", OBSERVED),
    ]);
    const stored = await read();
    assertEquals(agentFields(stored["harness.claude"]), [
      "claude_code",
      "2.1.331",
      "signed_in",
      "supported",
      ">=2.1.41",
      "start",
    ]);
    assertEquals(agentFields(stored["harness.codex"]), [
      "codex",
      "0.43.0",
      "signed_out",
      "unsupported",
      ">=0.44.0",
      "start",
    ]);
    assertEquals(agentFields(stored["harness.pi"]), [
      "pi",
      "unknown",
      "unknown",
      "unsupported",
      ">=0.30.0",
      "start",
    ]);
    assertEquals(agentFields(stored["worker.bakery"]), [
      null,
      "1.0.0",
      null,
      null,
      null,
      null,
    ]);

    const signedOut = await report(first.inventoryRevision, [
      detectedAgent(
        "harness.claude",
        "claude_code",
        "2.1.331",
        "signed_out",
        "refresh",
        "2026-09-20T00:15:00.000Z",
      ),
      ...others("refresh", "2026-09-20T00:15:00.000Z"),
    ]);
    assertEquals(signedOut.inventoryRevision, first.inventoryRevision + 1);
    const afterRefresh = await read();
    assertEquals(agentFields(afterRefresh["harness.claude"]), [
      "claude_code",
      "2.1.331",
      "signed_out",
      "supported",
      ">=2.1.41",
      "refresh",
    ]);
    assertEquals(
      afterRefresh["harness.claude"]?.observedAt,
      "2026-09-20T00:15:00.000Z",
    );

    const unchanged = await report(signedOut.inventoryRevision, [
      detectedAgent(
        "harness.claude",
        "claude_code",
        "2.1.331",
        "signed_out",
        "schedule",
        "2026-09-20T00:30:00.000Z",
      ),
      ...others("schedule", "2026-09-20T00:30:00.000Z"),
    ]);
    assertEquals(unchanged.inventoryRevision, signedOut.inventoryRevision);
    assertEquals(
      (await read())["harness.claude"]?.detectionTrigger,
      "schedule",
    );
  }));

test("detected agents get settings an Admin can turn off, reorder and make default", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-agent-settings",
      capabilities: ["git"],
    });
    const hostId = worker.registration.workerHostId;
    const agents = [
      detectedAgent(
        "harness.claude",
        "claude_code",
        "2.1.50",
        "signed_in",
        "start",
      ),
      detectedAgent("harness.codex", "codex", "0.50.0", "signed_out", "start"),
    ];
    const report = async (
      expectedInventoryRevision: number,
      components: unknown[],
    ) => {
      const response = await workerRequest(
        fixture,
        worker.credential,
        "/v1/worker/inventory",
        {
          reportId: crypto.randomUUID(),
          hostGeneration: worker.registration.registrationGeneration,
          expectedInventoryRevision,
          components,
          checks: [],
        },
        {
          headers: { "X-Bakery-Worker-Protocol-Version": "2" },
          idempotencyKey: crypto.randomUUID(),
        },
      );
      assertEquals(response.status, 200, await response.clone().text());
      return (await response.json() as { inventoryRevision: number })
        .inventoryRevision;
    };
    type Agent = {
      agentKey: string;
      status: string;
      enabled: boolean;
      position: number;
      isDefault: boolean;
      autoUpdate: boolean;
      autoUpdateSetBy: string | null;
      settingsVersion: number;
    };
    const list = async () => {
      const response = await adminRequest(
        fixture,
        `/v1/workers/${hostId}/agents?limit=25`,
        undefined,
        { method: "GET" },
      );
      assertEquals(response.status, 200);
      return (contractSchemas["Page<WorkerAgent>"].parse(
        await response.json(),
      ) as unknown as { items: Agent[] }).items;
    };
    const order = async () =>
      (await list()).map((agent) =>
        `${agent.position}:${agent.agentKey}:${agent.enabled ? "on" : "off"}${
          agent.isDefault ? ":default" : ""
        }`
      );
    const patch = async (
      agentKey: string,
      body: Record<string, unknown>,
      ifMatch?: string,
    ) => {
      const current = (await list()).find((agent) =>
        agent.agentKey === agentKey
      );
      return await adminRequest(
        fixture,
        `/v1/workers/${hostId}/agents/${agentKey}`,
        body,
        {
          method: "PATCH",
          idempotencyKey: crypto.randomUUID(),
          headers: {
            "If-Match": ifMatch ?? `"${current?.settingsVersion ?? 0}"`,
          },
        },
      );
    };

    const revision = await report(1, agents);
    assertEquals(await order(), ["1:claude_code:on:default", "2:codex:on"]);
    assertEquals(
      (await list()).map((agent) => agent.status),
      ["ready", "sign_in"],
    );
    await report(revision, [
      ...agents,
      detectedAgent("harness.pi", "pi", "0.31.0", "unknown", "schedule"),
    ]);
    assertEquals(await order(), [
      "1:claude_code:on:default",
      "2:codex:on",
      "3:pi:on",
    ]);

    const made = await patch("codex", { isDefault: true });
    assertEquals(made.status, 200, await made.clone().text());
    contractSchemas.WorkerAgent.parse(await made.json());
    assertEquals(await order(), [
      "1:claude_code:on",
      "2:codex:on:default",
      "3:pi:on",
    ]);

    const moved = await patch("pi", { position: 1 });
    assertEquals(moved.status, 200, await moved.clone().text());
    const off = await patch("codex", { enabled: false });
    assertEquals(off.status, 200, await off.clone().text());
    assertEquals(await order(), [
      "1:pi:on:default",
      "2:claude_code:on",
      "3:codex:off",
    ]);

    const disabledDefault = await patch("codex", { isDefault: true });
    assertEquals(disabledDefault.status, 422);
    assertEquals(await problemCode(disabledDefault), "UNPROCESSABLE");
    const stale = await patch("pi", { enabled: false }, '"999"');
    assertEquals(stale.status, 412);
    assertEquals(await problemCode(stale), "PRECONDITION_FAILED");
    const unknown = await patch("acp:missing", { enabled: false }, '"1"');
    assertEquals(unknown.status, 404);

    const autoUpdate = await patch("claude_code", { autoUpdate: true });
    assertEquals(autoUpdate.status, 200, await autoUpdate.clone().text());
    const claude = (await list()).find((agent) =>
      agent.agentKey === "claude_code"
    );
    assertEquals(claude?.autoUpdate, true);
    assertEquals(claude?.autoUpdateSetBy, fixture.principalId);
    const audits = await fixture.pgDatabase.query<{ count: string }>(
      `select count(*)::text as count from bakery.audit_events
       where organization_id = $1 and operation = 'workerAgents.update'
         and details->>'agentKey' = 'claude_code'
         and details->>'autoUpdateChanged' = 'true'`,
      [fixture.organizationId],
    );
    assertEquals(audits.rows[0]?.count, "1");

    await patch("pi", { enabled: false });
    await patch("claude_code", { enabled: false });
    assertEquals(await order(), [
      "1:pi:off",
      "2:claude_code:off",
      "3:codex:off",
    ]);
  }));

async function reportAgents(
  fixture: Parameters<typeof registeredWorker>[0],
  worker: Awaited<ReturnType<typeof registeredWorker>>,
  expectedInventoryRevision: number,
  components: unknown[],
): Promise<number> {
  const response = await workerRequest(
    fixture,
    worker.credential,
    "/v1/worker/inventory",
    {
      reportId: crypto.randomUUID(),
      hostGeneration: worker.registration.registrationGeneration,
      expectedInventoryRevision,
      components,
      checks: [],
    },
    {
      headers: { "X-Bakery-Worker-Protocol-Version": "2" },
      idempotencyKey: crypto.randomUUID(),
    },
  );
  assertEquals(response.status, 200, await response.clone().text());
  return (await response.json() as { inventoryRevision: number })
    .inventoryRevision;
}

const threeAgents = [
  detectedAgent(
    "harness.claude",
    "claude_code",
    "2.1.50",
    "signed_in",
    "start",
  ),
  detectedAgent("harness.codex", "codex", "0.50.0", "signed_in", "start"),
  detectedAgent("harness.pi", "pi", "0.31.0", "signed_in", "start"),
];

async function getJson(
  fixture: Parameters<typeof adminRequest>[0],
  path: string,
) {
  return await adminRequest(fixture, path, undefined, { method: "GET" });
}

test("the agent list pages one agent at a time and refuses a cursor it did not issue", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-agent-paging",
      capabilities: ["git"],
    });
    const hostId = worker.registration.workerHostId;
    await reportAgents(fixture, worker, 1, threeAgents);
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 4; page++) {
      const response = await getJson(
        fixture,
        `/v1/workers/${hostId}/agents?limit=1${
          cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`
        }`,
      );
      assertEquals(response.status, 200, await response.clone().text());
      const body = contractSchemas["Page<WorkerAgent>"].parse(
        await response.json(),
      ) as { items: { agentKey: string }[]; nextCursor: string | null };
      assertEquals(body.items.length, 1);
      seen.push(body.items[0].agentKey);
      cursor = body.nextCursor;
      if (cursor === null) break;
    }
    assertEquals(seen, ["claude_code", "codex", "pi"]);
    assertEquals(cursor, null);
    const twoPage = await getJson(
      fixture,
      `/v1/workers/${hostId}/agents?limit=2`,
    );
    assertEquals(twoPage.status, 200, await twoPage.clone().text());
    const garbage = await getJson(
      fixture,
      `/v1/workers/${hostId}/agents?cursor=garbage`,
    );
    assertEquals(garbage.status, 400);
    assertEquals(await problemCode(garbage), "INVALID_CURSOR");
  }));

test("a page limit that is not a whole number from 1 to 100 is refused on every machine list", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-limit-parsing",
      capabilities: ["git"],
    });
    const hostId = worker.registration.workerHostId;
    for (const limit of ["abc", "1.5", "0", "-1", "101"]) {
      const response = await getJson(
        fixture,
        `/v1/workers/${hostId}/agents?limit=${limit}`,
      );
      assertEquals(response.status, 400, `agents limit=${limit}`);
      assertEquals(await problemCode(response), "MALFORMED_REQUEST");
    }
    for (
      const path of [
        "/v1/workers?limit=abc",
        `/v1/workers/${hostId}/components?limit=abc`,
        `/v1/workers/${hostId}/provider-bindings?limit=abc`,
      ]
    ) {
      const response = await getJson(fixture, path);
      assertEquals(response.status, 400, path);
      assertEquals(await problemCode(response), "MALFORMED_REQUEST");
    }
  }));

test("a default agent the latest report leaves out moves to the next agent that is on and detected", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-default-removed",
      capabilities: ["git"],
    });
    const hostId = worker.registration.workerHostId;
    const revision = await reportAgents(fixture, worker, 1, threeAgents);
    const codex = await getJson(fixture, `/v1/workers/${hostId}/agents`);
    const codexVersion = (await codex.json() as {
      items: { agentKey: string; settingsVersion: number }[];
    }).items.find((agent) => agent.agentKey === "codex")?.settingsVersion;
    const made = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/agents/codex`,
      { isDefault: true },
      {
        method: "PATCH",
        idempotencyKey: crypto.randomUUID(),
        headers: { "If-Match": `"${codexVersion}"` },
      },
    );
    assertEquals(made.status, 200, await made.clone().text());
    await reportAgents(fixture, worker, revision, [
      threeAgents[0],
      threeAgents[2],
    ]);
    const listed = await getJson(fixture, `/v1/workers/${hostId}/agents`);
    const items = (await listed.json() as {
      items: { agentKey: string; isDefault: boolean; status: string }[];
    }).items;
    assertEquals(
      items.map((agent) => [agent.agentKey, agent.isDefault, agent.status]),
      [
        ["claude_code", false, "ready"],
        ["codex", false, "not_detected"],
        ["pi", true, "ready"],
      ],
    );
  }));

test("changing an agent or a machine honours Idempotency-Key", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-agent-idempotency",
      capabilities: ["git"],
    });
    const hostId = worker.registration.workerHostId;
    await reportAgents(fixture, worker, 1, threeAgents);
    const agentPath = `/v1/workers/${hostId}/agents/codex`;
    const missing = await adminRequest(fixture, agentPath, { enabled: false }, {
      method: "PATCH",
      headers: { "If-Match": '"1"' },
    });
    assertEquals(await problemCode(missing), "PRECONDITION_REQUIRED");
    const key = crypto.randomUUID();
    const send = (body: Record<string, unknown>) =>
      adminRequest(fixture, agentPath, body, {
        method: "PATCH",
        idempotencyKey: key,
        headers: { "If-Match": '"1"' },
      });
    const first = await send({ enabled: false });
    assertEquals(first.status, 200, await first.clone().text());
    const firstBody = await first.json();
    const replay = await send({ enabled: false });
    assertEquals(replay.status, 200, await replay.clone().text());
    assertEquals(replay.headers.get("Idempotent-Replayed"), "true");
    assertEquals(await replay.json(), firstBody);
    const mismatch = await send({ enabled: true });
    assertEquals(await problemCode(mismatch), "IDEMPOTENCY_PAYLOAD_MISMATCH");

    const workerPath = `/v1/workers/${hostId}`;
    const workerMissing = await adminRequest(
      fixture,
      workerPath,
      { slots: 2 },
      {
        method: "PATCH",
      },
    );
    assertEquals(await problemCode(workerMissing), "PRECONDITION_REQUIRED");
    const workerKey = crypto.randomUUID();
    const sendWorker = (body: Record<string, unknown>) =>
      adminRequest(fixture, workerPath, body, {
        method: "PATCH",
        idempotencyKey: workerKey,
      });
    const updated = await sendWorker({ slots: 2 });
    assertEquals(updated.status, 200, await updated.clone().text());
    const updatedBody = await updated.json();
    const workerReplay = await sendWorker({ slots: 2 });
    assertEquals(workerReplay.status, 200);
    assertEquals(workerReplay.headers.get("Idempotent-Replayed"), "true");
    assertEquals(await workerReplay.json(), updatedBody);
    const workerMismatch = await sendWorker({ slots: 3 });
    assertEquals(
      await problemCode(workerMismatch),
      "IDEMPOTENCY_PAYLOAD_MISMATCH",
    );
  }));

test("repeating a report whose ACP feature flags differ from the catalog is no inventory change", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-acp-repeat-report",
      capabilities: ["git"],
    });
    const gemini = {
      ...detectedAgent(
        "harness.acp:gemini",
        "acp:gemini",
        "0.62.0",
        "unknown",
        "start",
      ),
      source: "acp_known",
      featureSteering: null,
      featureToolGateway: null,
      featureUsage: true,
    };
    const revisions: number[] = [];
    let revision = 1;
    for (let report = 0; report < 3; report++) {
      revision = await reportAgents(fixture, worker, revision, [gemini]);
      revisions.push(revision);
    }
    assertEquals(revisions, [2, 2, 2]);
  }));

test("sign-in reads and turn-off routes round-trip their contract schemas and carry no sign-in identity", () =>
  withWorkerFixture(async (fixture) => {
    const machine = await linkedMachine(fixture, "contract sign-ins");
    const placement = await signIn(
      fixture,
      machine,
      "contract-signin@example.test",
    );
    const all = await readPage(
      fixture,
      "/v1/provider-bindings?status=signed_in&q=contract",
    );
    contractSchemas["Page<ProviderSignIn>"].parse(all);
    assertEquals(all.items.map((item) => item.id), [placement.bindingId]);
    const perMachine = await readPage(
      fixture,
      `/v1/workers/${machine.hostId}/sign-ins`,
    );
    contractSchemas["Page<ProviderSignIn>"].parse(perMachine);
    assertEquals(perMachine.items.length, 1);
    assertNoIdentity(all, ["contract-signin@example.test"]);
    assertNoIdentity(perMachine, ["contract-signin@example.test"]);
    const fields = Object.keys(perMachine.items[0] ?? {});
    for (const field of IDENTITY_FIELDS) {
      assertEquals(fields.includes(field), false, field);
    }
    for (const verb of ["turn-offs", "turn-ons"] as const) {
      const response = await bindingAction(fixture, placement, verb);
      assertEquals(response.status, 200, await response.clone().text());
      contractSchemas.WorkerProviderBinding.parse(await response.json());
    }
  }));
