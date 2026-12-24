// Machine readiness security suite: AC2 — unsafe secret isolation blocks claims per
// capability through the readiness gate; AC3 — auth replay and cross-binding
// completion are rejected, protected challenge delivery is no-store and
// credential material is never echoed.
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { authTestOrigin, cleanupAuthFixture } from "../helpers/auth.ts";
import { addMember } from "../helpers/run-requests.ts";
import {
  adminRequest,
  closeWorkerOrganization,
  problemCode,
  registeredWorker,
  registerWorker,
  workerCredential,
  workerFixtureCapabilities,
  workerRequest,
  type WorkerScope,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { permittedAccountPlacement } from "../../packages/persistence/src/model-key-coverage.ts";
import { seedEligibleJob } from "../helpers/worker-execution.ts";
import { seedEligibleNonmodelJob } from "../helpers/worker-execution/nonmodel-job.ts";
import { claimAssignment } from "../helpers/worker-execution/scenarios.ts";
import { browserStartBody } from "../helpers/browser-sign-in.ts";
import {
  generateSignInKeyPair,
} from "../../packages/contracts/src/sign-in-code.ts";
import {
  cancelSignIn,
  claimCode,
  CLEARED_RELAY,
  CODEX_AGENT,
  readSignIn,
  relayColumns,
  reportClaudeLink,
  reportSignIn,
  sealedCode,
  sendCode,
  signInMachine,
  startRemoteSignIn,
} from "../helpers/remote-sign-in.ts";
import { fakeSignInLogin } from "../helpers/fake-sign-in-login.ts";
import {
  captureLogs,
  endedSignIn,
  leakedForms,
  machineWorker,
  NO_SCRIPT,
  NOT_LINUX,
  recordTraffic,
  secretForms,
  shownLink,
  tablesHolding,
  textsUnder,
} from "../helpers/sign-in-acceptance.ts";
import { openSignInCode } from "../../packages/contracts/src/sign-in-code.ts";

const OBSERVED = "2026-09-20T00:00:00.000Z";
const PROTOCOL = { "X-Bakery-Worker-Protocol-Version": "2" };

test("only the starter reads the link, sends a code or cancels, Admins included", () =>
  withWorkerFixture((fixture) =>
    withSecondAdmin(fixture, async (other) => {
      const machine = await signInMachine(fixture, "issue2429-sec-starter");
      const signIn = await startRemoteSignIn(fixture, machine);
      const worker = await reportClaudeLink(
        fixture,
        machine,
        signIn.authAttemptId,
      );
      const body = await sealedCode(
        signIn.binding,
        worker.publicKey,
        "made-up-code-5521",
      );
      const refused = [
        await readSignIn(fixture, machine, signIn.authAttemptId, other),
        await sendCode(fixture, machine, signIn.authAttemptId, body, other),
        await cancelSignIn(fixture, machine, signIn.authAttemptId, other),
      ];
      for (const response of refused) {
        assertEquals(response.status, 404);
        assert(!(await response.text()).includes("claude.ai"));
      }
      assertEquals(
        (await sendCode(fixture, machine, signIn.authAttemptId, body)).status,
        200,
      );
    })
  ));

test("a code is accepted once, bounded, and a readable code is refused without echo", () =>
  withWorkerFixture(async (fixture) => {
    const machine = await signInMachine(fixture, "issue2429-sec-code");
    const signIn = await startRemoteSignIn(fixture, machine);
    const worker = await reportClaudeLink(
      fixture,
      machine,
      signIn.authAttemptId,
    );
    const readable = "readable-made-up-code-9041";
    const body = await sealedCode(signIn.binding, worker.publicKey, readable);
    const refused = [
      await sendCode(fixture, machine, signIn.authAttemptId, {
        code: readable,
      }),
      await sendCode(fixture, machine, signIn.authAttemptId, {
        ...body,
        code: readable,
      }),
      await sendCode(fixture, machine, signIn.authAttemptId, {
        codeEnvelope: { ...body.codeEnvelope, code: readable },
      }),
      await reportSignIn(fixture, machine, signIn.authAttemptId, {
        phase: "signed_in",
        code: readable,
      }),
      await reportSignIn(fixture, machine, signIn.authAttemptId, {
        phase: "completion",
        result: {
          billingIdentity: "acct_issue2429",
          displayIdentity: "Issue 2429",
          nested: { device_code: readable },
        },
      }),
    ];
    for (const response of refused) {
      assertEquals(response.status, 422);
      assert(!(await response.text()).includes(readable));
    }
    const oversized = await sendCode(fixture, machine, signIn.authAttemptId, {
      codeEnvelope: { ...body.codeEnvelope, sealed: "A".repeat(8_000) },
    });
    assertEquals(oversized.status, 413);
    await oversized.body?.cancel();

    assertEquals(
      (await sendCode(fixture, machine, signIn.authAttemptId, body)).status,
      200,
    );
    assertEquals(
      (await sendCode(fixture, machine, signIn.authAttemptId, body)).status,
      409,
    );
    assertEquals(
      (await claimCode(fixture, machine, signIn.authAttemptId)).status,
      200,
    );
    assertEquals(
      (await sendCode(fixture, machine, signIn.authAttemptId, body)).status,
      409,
    );
    const stranger = await signInMachine(fixture, "issue2429-sec-stranger");
    assertEquals(
      (await claimCode(fixture, stranger, signIn.authAttemptId)).status,
      403,
    );
    const stored = await fixture.pgDatabase.query<{ text: string }>(
      `select row_to_json(entry)::text as text from (
         select * from bakery.audit_events where organization_id = $1
       ) entry
       union all
       select row_to_json(entry)::text from (
         select * from bakery.domain_events where organization_id = $1
       ) entry
       union all
       select row_to_json(entry)::text from (
         select * from bakery.worker_provider_auth_reports
          where organization_id = $1
       ) entry`,
      [fixture.organizationId],
    );
    for (const row of stored.rows) {
      for (
        const secret of [readable, body.codeEnvelope.sealed, "claude.ai"]
      ) {
        assert(!row.text.includes(secret), `stored ${secret}`);
      }
    }
  }));

test("a link that is not plain https is never stored", () =>
  withWorkerFixture(async (fixture) => {
    const machine = await signInMachine(fixture, "issue2429-sec-link");
    const signIn = await startRemoteSignIn(fixture, machine);
    const worker = await generateSignInKeyPair();
    for (
      const link of [
        "http://claude.ai/oauth/authorize",
        "https://user:pass@claude.ai/oauth/authorize",
        "javascript:alert(1)",
      ]
    ) {
      const report = await reportSignIn(
        fixture,
        machine,
        signIn.authAttemptId,
        {
          phase: "link_ready",
          link,
          codeNeeded: true,
          workerPublicKey: worker.publicKey,
        },
      );
      assertEquals(report.status, 422);
      await report.body?.cancel();
    }
    assertEquals(
      (await relayColumns(fixture, signIn.authAttemptId)).link,
      null,
    );
    const canceled = await cancelSignIn(fixture, machine, signIn.authAttemptId);
    assertEquals(canceled.status, 200);
    assertEquals(
      await relayColumns(fixture, signIn.authAttemptId),
      CLEARED_RELAY,
    );
  }));

type SignInFixtureArgument = Parameters<
  Parameters<typeof withWorkerFixture>[0]
>[0];

async function sendSealed(
  fixture: SignInFixtureArgument,
  machine: Awaited<ReturnType<typeof signInMachine>>,
  authAttemptId: string,
  body: Awaited<ReturnType<typeof sealedCode>>,
  expected = 200,
) {
  const sent = await sendCode(fixture, machine, authAttemptId, body);
  assertEquals(sent.status, expected, await sent.clone().text());
  await sent.body?.cancel();
}

test(
  "no code, token or password is left in a table, log, body or worker file",
  {
    skip: NO_SCRIPT,
  },
  () =>
    withWorkerFixture(async (fixture) => {
      const claudeCode = "made-up-claude-code-Zq81x#state7731";
      const wrongCode = "made-up-wrong-code-4470";
      const deviceCode = "QZKV7-31XWJ";
      const token = "sk-ant-oat01-madeup-acceptance-token-5e1f";
      const password = "made-up-password-cobalt-9924";
      const traffic = recordTraffic(fixture);
      const logs = captureLogs();
      const claude = await fakeSignInLogin("claude_code", {
        acceptedCode: claudeCode,
        secrets: [token, password],
      });
      const codex = await fakeSignInLogin("codex", {
        deviceCode,
        secrets: [token, password],
      });
      const stops: (() => Promise<void>)[] = [];
      try {
        console.debug("sign-in-log-capture-control");
        const claudeMachine = await signInMachine(
          traffic.fixture,
          "issue2429-sec-search-claude",
        );
        const codexMachine = await signInMachine(
          traffic.fixture,
          "issue2429-sec-search-codex",
          CODEX_AGENT,
        );
        for (
          const [machine, fake] of [
            [claudeMachine, claude],
            [codexMachine, codex],
          ] as const
        ) {
          const worker = machineWorker(traffic.fixture, machine, fake);
          stops.push(worker.stop);
          worker.start();
        }

        const attemptIds: string[] = [];
        for (
          const [typed, state] of [
            [wrongCode, "failed"],
            [claudeCode, "completed"],
          ] as const
        ) {
          const signIn = await startRemoteSignIn(
            traffic.fixture,
            claudeMachine,
          );
          attemptIds.push(signIn.authAttemptId);
          const shown = await shownLink(
            traffic.fixture,
            claudeMachine,
            signIn.authAttemptId,
          );
          await sendSealed(
            traffic.fixture,
            claudeMachine,
            signIn.authAttemptId,
            await sealedCode(signIn.binding, shown.workerPublicKey!, typed),
          );
          const [ended] = await endedSignIn(
            traffic.fixture,
            claudeMachine,
            signIn.authAttemptId,
          );
          assertEquals(ended, state);
        }

        const device = await startRemoteSignIn(traffic.fixture, codexMachine);
        const shown = await shownLink(
          traffic.fixture,
          codexMachine,
          device.authAttemptId,
        );
        assertEquals(
          await openSignInCode(
            "to_browser",
            device.binding,
            device.browser.privateKey,
            shown.deviceCodeEnvelope!,
          ),
          deviceCode,
        );
        await codex.approve();
        assertEquals(
          await endedSignIn(
            traffic.fixture,
            codexMachine,
            device.authAttemptId,
          ),
          ["completed", undefined],
        );
        for (const stop of stops) await stop();

        const needles = [
          claudeCode,
          wrongCode,
          deviceCode,
          token,
          password,
        ].flatMap(secretForms);
        assert((await claude.credentialText())?.includes(token));
        assert(
          (await tablesHolding(fixture, [attemptIds[0]!])).includes(
            "bakery.worker_provider_auth_attempts",
          ),
        );
        assert(
          leakedForms(logs.lines, ["sign-in-log-capture-control"]).length === 1,
        );
        assert(leakedForms(traffic.exchanges, ["/code-claims"]).length === 1);
        assertEquals(await tablesHolding(fixture, needles), []);
        assertEquals(leakedForms(logs.lines, needles), []);
        assertEquals(leakedForms(traffic.exchanges, needles), []);
        for (const fake of [claude, codex]) {
          assertEquals(
            leakedForms(await textsUnder(fake.stateDir), needles),
            [],
          );
        }
      } finally {
        logs.restore();
        for (const stop of stops) await stop();
        await claude.remove();
        await codex.remove();
      }
    }),
);

test(
  "an Admin cannot touch the sign-in a running worker is serving",
  {
    skip: NO_SCRIPT,
  },
  () =>
    withWorkerFixture((fixture) =>
      withSecondAdmin(fixture, async (other) => {
        const machine = await signInMachine(fixture, "issue2429-sec-e2e-admin");
        const code = "made-up-starter-code-3107";
        const fake = await fakeSignInLogin("claude_code", {
          acceptedCode: code,
        });
        const worker = machineWorker(fixture, machine, fake);
        try {
          worker.start();
          const signIn = await startRemoteSignIn(fixture, machine);
          const shown = await shownLink(fixture, machine, signIn.authAttemptId);
          const body = await sealedCode(
            signIn.binding,
            shown.workerPublicKey!,
            code,
          );
          for (
            const response of [
              await readSignIn(fixture, machine, signIn.authAttemptId, other),
              await sendCode(
                fixture,
                machine,
                signIn.authAttemptId,
                body,
                other,
              ),
              await cancelSignIn(fixture, machine, signIn.authAttemptId, other),
            ]
          ) {
            assertEquals(response.status, 404);
            assert(!(await response.text()).includes("claude.ai"));
          }
          assertEquals(await fake.receivedCode(), null);
          await sendSealed(fixture, machine, signIn.authAttemptId, body);
          assertEquals(
            await endedSignIn(fixture, machine, signIn.authAttemptId),
            ["completed", undefined],
          );
          assertEquals(await fake.receivedCode(), code);
        } finally {
          await worker.stop();
          await fake.remove();
        }
      })
    ),
);

test("a moved, changed or replayed code never reaches the login", {
  skip: NO_SCRIPT,
}, () =>
  withWorkerFixture(async (fixture) => {
    const machine = await signInMachine(fixture, "issue2429-sec-e2e-replay");
    const code = "made-up-replayed-code-8812";
    const fake = await fakeSignInLogin("claude_code", { acceptedCode: code });
    const worker = machineWorker(fixture, machine, fake);
    const waiting = async () => {
      const signIn = await startRemoteSignIn(fixture, machine);
      const shown = await shownLink(fixture, machine, signIn.authAttemptId);
      const body = await sealedCode(
        signIn.binding,
        shown.workerPublicKey!,
        code,
      );
      return { id: signIn.authAttemptId, body };
    };
    const refusedByMachine = async (
      id: string,
      body: Awaited<ReturnType<typeof sealedCode>>,
    ) => {
      await sendSealed(fixture, machine, id, body);
      assertEquals(await endedSignIn(fixture, machine, id), [
        "failed",
        "code_refused",
      ]);
      assertEquals(await fake.receivedCode(), null);
    };
    try {
      worker.start();
      const first = await waiting();
      const canceled = await cancelSignIn(fixture, machine, first.id);
      assertEquals(canceled.status, 200);
      await canceled.body?.cancel();

      const moved = await waiting();
      await refusedByMachine(moved.id, first.body);

      const changed = await waiting();
      const { sealed } = changed.body.codeEnvelope;
      await refusedByMachine(changed.id, {
        codeEnvelope: {
          ...changed.body.codeEnvelope,
          sealed: (sealed.startsWith("A") ? "B" : "A") + sealed.slice(1),
        },
      });

      const replayed = await waiting();
      await sendSealed(fixture, machine, replayed.id, replayed.body);
      await sendSealed(fixture, machine, replayed.id, replayed.body, 409);
      assertEquals(await endedSignIn(fixture, machine, replayed.id), [
        "completed",
        undefined,
      ]);
      await sendSealed(fixture, machine, replayed.id, replayed.body, 409);
    } finally {
      await worker.stop();
      await fake.remove();
    }
  }));

test("a running worker never reports a link on an unlisted host", {
  skip: NOT_LINUX,
}, () =>
  withWorkerFixture(async (fixture) => {
    const traffic = recordTraffic(fixture);
    const machine = await signInMachine(
      traffic.fixture,
      "issue2429-sec-e2e-host",
      CODEX_AGENT,
    );
    const fake = await fakeSignInLogin("codex", {
      link: "https://auth.openai.com.unlisted.example/device",
      deviceCode: "MADE-UPHOST",
    });
    const worker = machineWorker(traffic.fixture, machine, fake);
    try {
      worker.start();
      const signIn = await startRemoteSignIn(traffic.fixture, machine);
      assertEquals(
        await endedSignIn(traffic.fixture, machine, signIn.authAttemptId),
        ["failed", "link_refused"],
      );
      await worker.stop();
      assertEquals(leakedForms(traffic.exchanges, ["unlisted.example"]), []);
      assertEquals(await tablesHolding(fixture, ["unlisted.example"]), []);
    } finally {
      await worker.stop();
      await fake.remove();
    }
  }));

async function reportInventory(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  worker: {
    credential: string;
    registration: { registrationGeneration: number };
  },
  expectedInventoryRevision: number,
  checks: { checkId: string; status: string }[],
  remoteLogin = "none",
) {
  return await workerRequest(
    fixture,
    worker.credential,
    "/v1/worker/inventory",
    {
      reportId: crypto.randomUUID(),
      hostGeneration: worker.registration.registrationGeneration,
      expectedInventoryRevision,
      components: [{
        componentKey: "harness.claude",
        kind: "harness",
        actualVersion: "1.0",
        installOwner: "bakery",
        adapterVersion: "1.0",
        observedAt: OBSERVED,
        capabilities: [...workerFixtureCapabilities],
        maintenanceSupport: { remoteLogin },
      }],
      checks: checks.map((check) => ({
        checkId: check.checkId,
        checkVersion: "1",
        status: check.status,
        observedAt: OBSERVED,
      })),
    },
    { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
  );
}

async function createBinding(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  hostId: string,
) {
  const binding = await adminRequest(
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
  assertEquals(binding.status, 201);
  return await binding.json() as { id: string };
}

async function requestAttempt(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  hostId: string,
  bindingId: string,
  scope?: WorkerScope,
) {
  return await adminRequest(
    fixture,
    `/v1/workers/${hostId}/provider-bindings/${bindingId}/auth-attempts`,
    await browserStartBody(fixture, hostId),
    { method: "POST", idempotencyKey: crypto.randomUUID(), scope },
  );
}

async function createAttempt(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  hostId: string,
  bindingId: string,
  scope?: WorkerScope,
) {
  const attempt = await requestAttempt(fixture, hostId, bindingId, scope);
  assertEquals(attempt.status, 201);
  return await attempt.json() as {
    authAttemptId: string;
    flow: string;
    state: string;
  };
}

async function claimRaw(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  worker: { credential: string; registration: { workerHostId: string } },
  capabilities: string[],
) {
  const claimKey = crypto.randomUUID();
  const response = await workerRequest(
    fixture,
    worker.credential,
    "/v1/worker/claims",
    {
      claimKey,
      workerHostId: worker.registration.workerHostId,
      capabilities,
    },
    { idempotencyKey: claimKey },
  );
  if (response.status >= 400) {
    console.log("CLAIM-FAIL", response.status, await response.text());
  }
  return response;
}

test("a failed capability check blocks only that capability", () =>
  withWorkerFixture(async (fixture) => {
    const failing = await registeredWorker(fixture, {
      name: "issue59-sec-capability",
    });
    await seedEligibleNonmodelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const report = await reportInventory(
      fixture,
      failing,
      1,
      [{ checkId: "capability:git", status: "fail" }],
    );
    assertEquals(report.status, 200);

    // A claim whose capability set includes the failed capability is gated.
    const blocked = await claimRaw(fixture, failing, [
      ...workerFixtureCapabilities,
    ]);
    assertEquals(blocked.status, 204);

    // The same failure does not leak beyond its capability: a machine with a
    // fresh passing git check claims the identical workload.
    const healthy = await registeredWorker(fixture, {
      name: "issue59-sec-capability-healthy",
    });
    await seedEligibleNonmodelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    await reportInventory(
      fixture,
      healthy,
      1,
      [{ checkId: "capability:git", status: "pass" }],
    );
    const assignment = await claimAssignment(fixture, healthy);
    assertEquals(assignment.attemptId.length > 0, true);
  }));

test("a failed non-capability isolation check blocks every capability", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue59-sec-global",
    });
    await seedEligibleJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
      { action: "quality.check", capabilities: [...workerFixtureCapabilities] },
    );
    const report = await reportInventory(
      fixture,
      worker,
      1,
      [{ checkId: "secret.isolation", status: "fail" }],
    );
    assertEquals(report.status, 200);
    const claim = await claimRaw(fixture, worker, [
      ...workerFixtureCapabilities,
    ]);
    assertEquals(claim.status, 204);
  }));

test("protected challenges are delivered once, no-store, without secrets", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue59-sec-challenge",
    });
    const report = await reportInventory(
      fixture,
      worker,
      1,
      [{ checkId: "capability:git", status: "pass" }],
      "device",
    );
    assertEquals(report.status, 200);
    const binding = await createBinding(
      fixture,
      worker.registration.workerHostId,
    );
    const attempt = await createAttempt(
      fixture,
      worker.registration.workerHostId,
      binding.id,
    );
    assertEquals(attempt.flow, "remote_device");
    const challengeKey = crypto.randomUUID();
    const challenge = await workerRequest(
      fixture,
      worker.credential,
      `/v1/worker/provider-auth-attempts/${attempt.authAttemptId}/reports`,
      { reportId: crypto.randomUUID(), phase: "challenge_requested" },
      { headers: { ...PROTOCOL }, idempotencyKey: challengeKey },
    );
    assertEquals(challenge.status, 200);
    assertEquals(challenge.headers.get("Cache-Control"), "no-store");
    const challengeBody = await challenge.json() as Record<string, unknown>;
    // The protected state material never leaves the server and the worker
    // credential is never echoed back.
    assertEquals("protectedState" in challengeBody, false);
    assertEquals("protected_state" in challengeBody, false);
    assert(
      !JSON.stringify(challengeBody).includes(worker.credential),
    );
    const nonce = (challengeBody.challenge as { nonce: string }).nonce;
    assert(typeof nonce === "string" && nonce.length > 0);
  }));

test("cross-binding completion is rejected and attempts cannot be replayed across workers", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue59-sec-cross",
    });
    const inventory = await reportInventory(
      fixture,
      worker,
      1,
      [{ checkId: "capability:git", status: "pass" }],
      "device",
    );
    assertEquals(inventory.status, 200);
    // A second component carries the second binding under test.
    const binding = await createBinding(
      fixture,
      worker.registration.workerHostId,
    );
    // Any binding id other than the attempt's own is foreign.
    const otherBindingBody = { id: crypto.randomUUID() };
    const attempt = await createAttempt(
      fixture,
      worker.registration.workerHostId,
      binding.id,
    );

    // A completion naming a different binding is a state conflict, not a win.
    const crossCompletion = await workerRequest(
      fixture,
      worker.credential,
      `/v1/worker/provider-auth-attempts/${attempt.authAttemptId}/reports`,
      {
        reportId: crypto.randomUUID(),
        phase: "completion",
        result: {
          bindingId: otherBindingBody.id,
          billingIdentity: "acct_issue59",
          displayIdentity: "Issue 59",
        },
      },
      { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(crossCompletion.status, 409);
    assertEquals(await problemCode(crossCompletion), "STATE_CONFLICT");
    // The attempt stays pending — nothing was attributed.
    const read = await adminRequest(
      fixture,
      `/v1/workers/${worker.registration.workerHostId}/provider-bindings/${binding.id}/auth-attempts/${attempt.authAttemptId}`,
      undefined,
      { method: "GET" },
    );
    assertEquals(read.status, 200);
    assertEquals(
      ((await read.json()) as { state: string }).state,
      "pending",
    );

    // Another worker's attempt is invisible: reports resolve to not found.
    const stranger = await registeredWorker(fixture, {
      name: "issue59-sec-stranger",
    });
    await reportInventory(
      fixture,
      stranger,
      1,
      [{ checkId: "capability:git", status: "pass" }],
      "device",
    );
    const foreign = await workerRequest(
      fixture,
      stranger.credential,
      `/v1/worker/provider-auth-attempts/${attempt.authAttemptId}/reports`,
      { reportId: crypto.randomUUID(), phase: "challenge_requested" },
      { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(foreign.status, 403);
    assertEquals(await problemCode(foreign), "AUTH_FORBIDDEN");

    // The honest completion stores only a hash of the billing identity.
    const completion = await workerRequest(
      fixture,
      worker.credential,
      `/v1/worker/provider-auth-attempts/${attempt.authAttemptId}/reports`,
      {
        reportId: crypto.randomUUID(),
        phase: "completion",
        result: {
          billingIdentity: "acct_issue59",
          displayIdentity: "Issue 59",
        },
      },
      { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(completion.status, 200);
    assertEquals(
      ((await completion.json()) as { state: string }).state,
      "completed",
    );
    const accounts = await fixture.pgDatabase.query<{ identityHash: string }>(
      `select identity_hash as "identityHash"
         from bakery.model_provider_accounts
        where organization_id = $1 and provider = 'anthropic'`,
      [fixture.organizationId],
    );
    assertEquals(accounts.rows.length, 1);
    assert(/^[0-9a-f]{64}$/.test(accounts.rows[0].identityHash));
    assert(accounts.rows[0].identityHash !== "acct_issue59");
  }));

async function completeSignIn(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  worker: { credential: string },
  authAttemptId: string,
  result: Record<string, unknown>,
) {
  return await workerRequest(
    fixture,
    worker.credential,
    `/v1/worker/provider-auth-attempts/${authAttemptId}/reports`,
    { reportId: crypto.randomUUID(), phase: "completion", result },
    { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
  );
}

async function signInReadyWorker(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  name: string,
) {
  const worker = await registeredWorker(fixture, { name });
  const inventory = await reportInventory(
    fixture,
    worker,
    1,
    [{ checkId: "capability:git", status: "pass" }],
    "device",
  );
  assertEquals(inventory.status, 200);
  const binding = await createBinding(
    fixture,
    worker.registration.workerHostId,
  );
  return { worker, hostId: worker.registration.workerHostId, binding };
}

async function sameOrganizationAdmin(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
): Promise<WorkerScope> {
  const member = await addMember(fixture, "Issue1137Admin", "admin");
  return {
    email: member.email,
    principalId: member.principalId,
    adminCookie: member.cookie,
    organizationId: fixture.organizationId,
    ownsAuthIdentity: false,
  };
}

async function accountsByIdentity(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
) {
  return (await fixture.pgDatabase.query<{
    id: string;
    owner: string | null;
    kind: string | null;
    plan: string | null;
  }>(
    `select id, owner_principal_id as owner, kind, plan
       from bakery.model_provider_accounts
      where organization_id = $1
      order by created_at, id`,
    [fixture.organizationId],
  )).rows;
}

async function bindingAccount(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  bindingId: string,
) {
  return (await fixture.pgDatabase.query<{ accountId: string | null }>(
    `select model_provider_account_id as "accountId"
       from bakery.worker_provider_bindings where id = $1`,
    [bindingId],
  )).rows[0]?.accountId ?? null;
}

async function attemptCount(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  bindingId: string,
) {
  return (await fixture.pgDatabase.query<{ count: number }>(
    `select count(*)::int as count from bakery.worker_provider_auth_attempts
      where worker_provider_binding_id = $1`,
    [bindingId],
  )).rows[0]?.count ?? 0;
}

async function withSecondAdmin(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  work: (other: WorkerScope) => Promise<void>,
) {
  const other = await sameOrganizationAdmin(fixture);
  try {
    await work(other);
  } finally {
    await closeWorkerOrganization(fixture.pgDatabase, fixture.organizationId);
    await cleanupAuthFixture(fixture.pgDatabase, [other.email]);
  }
}

test("an account's sign-in can be started only by the person who owns it", () =>
  withWorkerFixture((fixture) =>
    withSecondAdmin(fixture, async (other) => {
      const { worker, hostId, binding } = await signInReadyWorker(
        fixture,
        "issue1137-sec-owner",
      );
      const first = await createAttempt(fixture, hostId, binding.id);
      const completion = await completeSignIn(
        fixture,
        worker,
        first.authAttemptId,
        {
          billingIdentity: "acct_issue1137_owner",
          displayIdentity: "Issue 1137",
          plan: "Max",
        },
      );
      assertEquals(completion.status, 200, await completion.clone().text());
      const [account] = await accountsByIdentity(fixture);
      assertEquals(
        { owner: account?.owner, kind: account?.kind, plan: account?.plan },
        { owner: fixture.principalId, kind: "subscription", plan: "Max" },
      );
      assertEquals(await bindingAccount(fixture, binding.id), account?.id);

      const attemptsBefore = await attemptCount(fixture, binding.id);
      const refused = await requestAttempt(fixture, hostId, binding.id, other);
      assertEquals(refused.status, 403, await refused.clone().text());
      const problem = await refused.json() as { code: string; reason?: string };
      assertEquals(problem.code, "AUTH_FORBIDDEN");
      assertEquals(problem.reason, "account_not_yours");
      assert(!JSON.stringify(problem).includes(account!.id));
      assertEquals(await attemptCount(fixture, binding.id), attemptsBefore);

      const again = await requestAttempt(fixture, hostId, binding.id);
      assertEquals(again.status, 201, await again.clone().text());
    })
  ));

test("a sign-in that reports another person's account does not take it over", () =>
  withWorkerFixture((fixture) =>
    withSecondAdmin(fixture, async (other) => {
      const mine = await signInReadyWorker(fixture, "issue1137-sec-mine");
      const myAttempt = await createAttempt(
        fixture,
        mine.hostId,
        mine.binding.id,
      );
      const myCompletion = await completeSignIn(
        fixture,
        mine.worker,
        myAttempt.authAttemptId,
        {
          billingIdentity: "acct_issue1137_shared",
          displayIdentity: "Issue 1137",
        },
      );
      assertEquals(myCompletion.status, 200, await myCompletion.clone().text());
      const [myAccount] = await accountsByIdentity(fixture);

      const theirs = await signInReadyWorker(fixture, "issue1137-sec-theirs");
      const theirAttempt = await createAttempt(
        fixture,
        theirs.hostId,
        theirs.binding.id,
        other,
      );
      const takeover = await completeSignIn(
        fixture,
        theirs.worker,
        theirAttempt.authAttemptId,
        {
          billingIdentity: "acct_issue1137_shared",
          displayIdentity: "Issue 1137",
        },
      );
      assertEquals(takeover.status, 403, await takeover.clone().text());
      const problem = await takeover.json() as {
        code: string;
        reason?: string;
      };
      assertEquals(problem.code, "AUTH_FORBIDDEN");
      assertEquals(problem.reason, "account_not_yours");
      assertEquals(await bindingAccount(fixture, theirs.binding.id), null);
      assertEquals(await accountsByIdentity(fixture), [myAccount]);
      const pending = await fixture.pgDatabase.query<{ state: string }>(
        "select state from bakery.worker_provider_auth_attempts where id = $1",
        [theirAttempt.authAttemptId],
      );
      assertEquals(pending.rows[0]?.state, "failed");
      const poll = await readAttempt(
        fixture,
        theirs.hostId,
        theirs.binding.id,
        theirAttempt.authAttemptId,
        other,
      );
      assertEquals(poll.status, 200);
      const polled = await poll.json() as {
        state: string;
        result: { reason?: string } | null;
      };
      assertEquals(polled.state, "failed");
      assertEquals(polled.result?.reason, "account_not_yours");

      const retry = await createAttempt(
        fixture,
        theirs.hostId,
        theirs.binding.id,
        other,
      );
      const ownSignIn = await completeSignIn(
        fixture,
        theirs.worker,
        retry.authAttemptId,
        {
          billingIdentity: "acct_issue1137_theirs",
          displayIdentity: "Issue 1137 other",
        },
      );
      assertEquals(ownSignIn.status, 200, await ownSignIn.clone().text());
      const accounts = await accountsByIdentity(fixture);
      assertEquals(accounts.length, 2);
      assertEquals(accounts[1]?.owner, other.principalId);
      assertEquals(
        await bindingAccount(fixture, theirs.binding.id),
        accounts[1]?.id,
      );
    })
  ));

async function readAttempt(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  hostId: string,
  bindingId: string,
  authAttemptId: string,
  scope?: WorkerScope,
) {
  return await fixture.app.fetch(
    new Request(
      `${authTestOrigin}/v1/workers/${hostId}/provider-bindings/${bindingId}/auth-attempts/${authAttemptId}`,
      {
        headers: {
          cookie: scope?.adminCookie ?? fixture.adminCookie,
          origin: fixture.config.publicBaseUrl,
          "Bakery-Organization-Id": scope?.organizationId ??
            fixture.organizationId,
        },
      },
    ),
  );
}

async function patchBinding(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  hostId: string,
  bindingId: string,
  body: Record<string, unknown>,
  scope: WorkerScope,
) {
  const row = await fixture.pgDatabase.query<{ version: number }>(
    "select version from bakery.worker_provider_bindings where id = $1",
    [bindingId],
  );
  return await adminRequest(
    fixture,
    `/v1/workers/${hostId}/provider-bindings/${bindingId}`,
    body,
    {
      method: "PATCH",
      idempotencyKey: crypto.randomUUID(),
      headers: { "If-Match": `"${row.rows[0]?.version}"` },
      scope,
    },
  );
}

test("a placement can be pointed only at an account its editor owns", () =>
  withWorkerFixture((fixture) =>
    withSecondAdmin(fixture, async (other) => {
      const mine = await signInReadyWorker(
        fixture,
        "issue1137-sec-attach-mine",
      );
      const attempt = await createAttempt(
        fixture,
        mine.hostId,
        mine.binding.id,
      );
      const signedIn = await completeSignIn(
        fixture,
        mine.worker,
        attempt.authAttemptId,
        { billingIdentity: "acct_issue1137_attach", displayIdentity: "Mine" },
      );
      assertEquals(signedIn.status, 200, await signedIn.clone().text());
      const [myAccount] = await accountsByIdentity(fixture);

      const theirs = await signInReadyWorker(
        fixture,
        "issue1137-sec-attach-theirs",
      );
      const attach = await placementRequest(
        fixture,
        theirs.hostId,
        theirs.binding.id,
        "account-choices",
        other,
        { modelProviderAccountId: myAccount!.id },
      );
      assertEquals(attach.status, 403, await attach.clone().text());
      const problem = await attach.json() as { code: string; reason?: string };
      assertEquals(problem.code, "AUTH_FORBIDDEN");
      assertEquals(problem.reason, "account_not_yours");
      assertEquals(await bindingAccount(fixture, theirs.binding.id), null);
    })
  ));

test("only the person who started a sign-in can read or cancel it", () =>
  withWorkerFixture((fixture) =>
    withSecondAdmin(fixture, async (other) => {
      const mine = await signInReadyWorker(fixture, "issue1137-sec-pending");
      const attempt = await createAttempt(
        fixture,
        mine.hostId,
        mine.binding.id,
      );
      const path =
        `/v1/workers/${mine.hostId}/provider-bindings/${mine.binding.id}/auth-attempts/${attempt.authAttemptId}`;

      const read = await readAttempt(
        fixture,
        mine.hostId,
        mine.binding.id,
        attempt.authAttemptId,
        other,
      );
      assertEquals(read.status, 404, await read.clone().text());
      await read.body?.cancel();
      const cancel = await adminRequest(fixture, path, {}, {
        method: "PATCH",
        idempotencyKey: crypto.randomUUID(),
        scope: other,
      });
      assertEquals(cancel.status, 404, await cancel.clone().text());
      await cancel.body?.cancel();

      const state = await fixture.pgDatabase.query<{ state: string }>(
        "select state from bakery.worker_provider_auth_attempts where id = $1",
        [attempt.authAttemptId],
      );
      assertEquals(state.rows[0]?.state, "pending");
      const own = await adminRequest(fixture, path, {}, {
        method: "PATCH",
        idempotencyKey: crypto.randomUUID(),
      });
      assertEquals(own.status, 200, await own.clone().text());
      await own.body?.cancel();
    })
  ));

test("a second sign-in waits for the open one and an expired one makes room", () =>
  withWorkerFixture(async (fixture) => {
    const mine = await signInReadyWorker(fixture, "issue1137-sec-second");
    await createAttempt(fixture, mine.hostId, mine.binding.id);
    const second = await requestAttempt(fixture, mine.hostId, mine.binding.id);
    assertEquals(second.status, 409, await second.clone().text());
    assertEquals(await problemCode(second), "STATE_CONFLICT");

    await fixture.pgDatabase.query(
      `update bakery.worker_provider_auth_attempts
          set expires_at = now() - interval '1 hour'
        where worker_provider_binding_id = $1`,
      [mine.binding.id],
    );
    const afterExpiry = await requestAttempt(
      fixture,
      mine.hostId,
      mine.binding.id,
    );
    assertEquals(afterExpiry.status, 201, await afterExpiry.clone().text());
    await afterExpiry.body?.cancel();
    const states = await fixture.pgDatabase.query<{ state: string }>(
      `select state from bakery.worker_provider_auth_attempts
        where worker_provider_binding_id = $1 order by created_at`,
      [mine.binding.id],
    );
    assertEquals(states.rows.map((row) => row.state), ["expired", "pending"]);
  }));

test("my sign-in ends another person's open one on a placement with no owner, and theirs stays hidden", () =>
  withWorkerFixture((fixture) =>
    withSecondAdmin(fixture, async (other) => {
      const mine = await signInReadyWorker(fixture, "issue1137-sec-supersede");
      const theirs = await createAttempt(
        fixture,
        mine.hostId,
        mine.binding.id,
        other,
      );

      const started = await requestAttempt(
        fixture,
        mine.hostId,
        mine.binding.id,
      );
      assertEquals(started.status, 201, await started.clone().text());
      const myAttempt = await started.json() as { authAttemptId: string };
      assert(myAttempt.authAttemptId !== theirs.authAttemptId);

      const rows = await fixture.pgDatabase.query<{
        state: string;
        result: { reason?: string } | null;
        protectedState: string | null;
      }>(
        `select state, result, protected_state as "protectedState"
           from bakery.worker_provider_auth_attempts where id = $1`,
        [theirs.authAttemptId],
      );
      assertEquals(rows.rows[0]?.state, "canceled");
      assertEquals(rows.rows[0]?.result, {
        reason: "superseded_by_account_owner",
      });
      assertEquals(rows.rows[0]?.protectedState, null);

      const audit = await fixture.pgDatabase.query<{ principalId: string }>(
        `select principal_id as "principalId" from bakery.audit_events
          where resource_id = $1 and operation = 'workerProviderAuth.create'
            and details ->> 'reason' = 'superseded_by_account_owner'`,
        [theirs.authAttemptId],
      );
      assertEquals(audit.rows.length, 1);
      assert(audit.rows[0]?.principalId !== other.principalId);

      const peek = await readAttempt(
        fixture,
        mine.hostId,
        mine.binding.id,
        theirs.authAttemptId,
      );
      assertEquals(peek.status, 404, await peek.clone().text());
      await peek.body?.cancel();

      const repeat = await requestAttempt(
        fixture,
        mine.hostId,
        mine.binding.id,
      );
      assertEquals(repeat.status, 409, await repeat.clone().text());
      assertEquals(await problemCode(repeat), "STATE_CONFLICT");
    })
  ));

// Re-pair rotation (credential_hash/credential_generation UPDATE grant, 0124)
// must refuse hosts that are not revoked and stale credential generations.
// Cases (a) and (c) need owner SQL (fixture.pgDatabase) because the API cannot
// reach them: revoke refuses an already-revoked host and a re-pair enrollment
// requires status = 'revoked'.
async function startRePair(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  hostId: string,
) {
  const revoked = await adminRequest(
    fixture,
    `/v1/workers/${hostId}/revocations`,
    {},
    { method: "POST", idempotencyKey: crypto.randomUUID() },
  );
  assertEquals(revoked.status, 200);
  const repair = await adminRequest(
    fixture,
    `/v1/workers/${hostId}/enrollments`,
    {},
    { method: "POST", idempotencyKey: crypto.randomUUID() },
  );
  assertEquals(repair.status, 201);
  return await repair.json() as {
    enrollmentId: string;
    enrollmentToken: string;
  };
}

async function hostCredentialState(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  hostId: string,
) {
  const rows = await fixture.pgDatabase.query<{
    credentialHash: string;
    credentialGeneration: string;
  }>(
    `select credential_hash as "credentialHash",
            credential_generation::text as "credentialGeneration"
       from bakery.worker_hosts where id = $1`,
    [hostId],
  );
  return rows.rows[0];
}

async function heartbeat(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  credential: string,
  hostId: string,
) {
  return await workerRequest(
    fixture,
    credential,
    "/v1/worker/heartbeat",
    {
      workerHostId: hostId,
      observedAt: OBSERVED,
      load: 0,
      activeAttemptIds: [],
      ackCommandIds: [],
      rejectedCommandIds: [],
    },
    { idempotencyKey: crypto.randomUUID(), headers: { ...PROTOCOL } },
  );
}

test("re-pair rotation refuses non-revoked hosts and stale generations", () =>
  withWorkerFixture(async (fixture) => {
    // (a) host no longer revoked when the re-pair enrollment is redeemed.
    const notRevoked = await registeredWorker(fixture, {
      name: "issue59-sec-repair-online",
    });
    const onlineHostId = notRevoked.registration.workerHostId;
    const onlineEnrollment = await startRePair(fixture, onlineHostId);
    const beforeOnline = await hostCredentialState(fixture, onlineHostId);
    await fixture.pgDatabase.query(
      `update bakery.worker_hosts set status = 'online' where id = $1`,
      [onlineHostId],
    );
    const onlineAttempt = await registerWorker(
      fixture,
      onlineEnrollment.enrollmentToken,
      workerCredential(),
      { name: "issue59-sec-repair-online", protocolVersion: 2 },
    );
    assertEquals(onlineAttempt.status, 409);
    assertEquals(await problemCode(onlineAttempt), "STATE_CONFLICT");
    assertEquals(
      await hostCredentialState(fixture, onlineHostId),
      beforeOnline,
    );
    const unconsumed = await fixture.pgDatabase.query<{ open: boolean }>(
      `select consumed_at is null as open
         from bakery.worker_enrollments where id = $1`,
      [onlineEnrollment.enrollmentId],
    );
    assertEquals(unconsumed.rows[0].open, true);

    // (b) a valid revoke and re-pair rotates the credential.
    const rotated = await registeredWorker(fixture, {
      name: "issue59-sec-repair-valid",
    });
    const rotatedHostId = rotated.registration.workerHostId;
    const validEnrollment = await startRePair(fixture, rotatedHostId);
    const newCredential = workerCredential();
    const rePair = await registerWorker(
      fixture,
      validEnrollment.enrollmentToken,
      newCredential,
      { name: "issue59-sec-repair-valid", protocolVersion: 2 },
    );
    assertEquals(rePair.status, 200);
    const oldHeartbeat = await heartbeat(
      fixture,
      rotated.credential,
      rotatedHostId,
    );
    assert([401, 403].includes(oldHeartbeat.status));
    await oldHeartbeat.body?.cancel();
    const newHeartbeat = await heartbeat(fixture, newCredential, rotatedHostId);
    assertEquals(newHeartbeat.status, 200);
    await newHeartbeat.body?.cancel();

    // (c) credential generation moved after the enrollment was issued.
    const stale = await registeredWorker(fixture, {
      name: "issue59-sec-repair-stale",
    });
    const staleHostId = stale.registration.workerHostId;
    const staleEnrollment = await startRePair(fixture, staleHostId);
    await fixture.pgDatabase.query(
      `update bakery.worker_hosts
          set credential_generation = credential_generation + 1
        where id = $1`,
      [staleHostId],
    );
    const beforeStale = await hostCredentialState(fixture, staleHostId);
    const staleAttempt = await registerWorker(
      fixture,
      staleEnrollment.enrollmentToken,
      workerCredential(),
      { name: "issue59-sec-repair-stale", protocolVersion: 2 },
    );
    assertEquals(staleAttempt.status, 409);
    assertEquals(await problemCode(staleAttempt), "STATE_CONFLICT");
    assertEquals(
      await hostCredentialState(fixture, staleHostId),
      beforeStale,
    );
  }));

async function withDeveloper(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  work: (developer: WorkerScope) => Promise<void>,
) {
  const member = await addMember(fixture, "Issue1137Developer", "developer");
  const developer: WorkerScope = {
    email: member.email,
    principalId: member.principalId,
    adminCookie: member.cookie,
    organizationId: fixture.organizationId,
    ownsAuthIdentity: false,
  };
  try {
    await work(developer);
  } finally {
    await closeWorkerOrganization(fixture.pgDatabase, fixture.organizationId);
    await cleanupAuthFixture(fixture.pgDatabase, [developer.email]);
  }
}

async function readAs(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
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

async function accountOwners(response: Response) {
  const page = await response.json() as {
    items: { ownerPrincipalId: string }[];
  };
  return page.items.map((item) => item.ownerPrincipalId);
}

test("a Developer adds, signs in and checks their own account", () =>
  withWorkerFixture((fixture) =>
    withDeveloper(fixture, async (developer) => {
      const admins = await signInReadyWorker(fixture, "issue1137-dev-admin");
      const adminAttempt = await createAttempt(
        fixture,
        admins.hostId,
        admins.binding.id,
      );
      const adminSignedIn = await completeSignIn(
        fixture,
        admins.worker,
        adminAttempt.authAttemptId,
        { billingIdentity: "acct_issue1137_dev_admin", displayIdentity: "A" },
      );
      assertEquals(adminSignedIn.status, 200, await adminSignedIn.text());

      const { worker, hostId, binding } = await signInReadyWorker(
        fixture,
        "issue1137-dev-own",
      );
      const placements = await readAs(
        fixture,
        `/v1/workers/${hostId}/provider-bindings`,
        developer,
      );
      assertEquals(placements.status, 200, await placements.clone().text());
      const listed = await placements.json() as { items: { id: string }[] };
      assertEquals(listed.items.map((item) => item.id), [binding.id]);

      const attempt = await createAttempt(
        fixture,
        hostId,
        binding.id,
        developer,
      );
      const read = await readAttempt(
        fixture,
        hostId,
        binding.id,
        attempt.authAttemptId,
        developer,
      );
      assertEquals(read.status, 200, await read.clone().text());
      await read.body?.cancel();
      const completion = await completeSignIn(
        fixture,
        worker,
        attempt.authAttemptId,
        { billingIdentity: "acct_issue1137_dev_own", displayIdentity: "Dev" },
      );
      assertEquals(completion.status, 200, await completion.clone().text());
      const accounts = await accountsByIdentity(fixture);
      const mine = accounts.find((account) =>
        account.owner === developer.principalId
      );
      assert(mine !== undefined);
      assertEquals(await bindingAccount(fixture, binding.id), mine.id);

      const own = await readAs(
        fixture,
        "/v1/model-provider-accounts",
        developer,
      );
      assertEquals(own.status, 200, await own.clone().text());
      assertEquals(await accountOwners(own), [developer.principalId]);
      const every = await readAs(fixture, "/v1/model-provider-accounts");
      assertEquals(every.status, 200, await every.clone().text());
      assertEquals(
        (await accountOwners(every)).sort(),
        [fixture.principalId, developer.principalId].sort(),
      );

      const again = await requestAttempt(
        fixture,
        hostId,
        binding.id,
        developer,
      );
      assertEquals(again.status, 201, await again.clone().text());
      await again.body?.cancel();
    })
  ));

test("a Developer cannot sign in to another person's account or change the machine", () =>
  withWorkerFixture((fixture) =>
    withDeveloper(fixture, async (developer) => {
      const { worker, hostId, binding } = await signInReadyWorker(
        fixture,
        "issue1137-dev-theirs",
      );
      const attempt = await createAttempt(fixture, hostId, binding.id);
      const signedIn = await completeSignIn(
        fixture,
        worker,
        attempt.authAttemptId,
        { billingIdentity: "acct_issue1137_dev_theirs", displayIdentity: "T" },
      );
      assertEquals(signedIn.status, 200, await signedIn.clone().text());

      const attemptsBefore = await attemptCount(fixture, binding.id);
      const refused = await requestAttempt(
        fixture,
        hostId,
        binding.id,
        developer,
      );
      assertEquals(refused.status, 403, await refused.clone().text());
      const problem = await refused.json() as { code: string; reason?: string };
      assertEquals(problem.code, "AUTH_FORBIDDEN");
      assertEquals(problem.reason, "account_not_yours");
      assertEquals(await attemptCount(fixture, binding.id), attemptsBefore);

      const placement = await adminRequest(
        fixture,
        `/v1/workers/${hostId}/provider-bindings`,
        {
          componentKey: "harness.claude",
          provider: "anthropic",
          billingRoute: "subscription",
          authMode: "host_native",
          credentialLocation: "harness_host",
        },
        { idempotencyKey: crypto.randomUUID(), scope: developer },
      );
      assertEquals(placement.status, 403, await placement.clone().text());
      await placement.body?.cancel();
      const disable = await patchBinding(
        fixture,
        hostId,
        binding.id,
        { enabled: false },
        developer,
      );
      assertEquals(disable.status, 403, await disable.clone().text());
      await disable.body?.cancel();
      const revoke = await adminRequest(
        fixture,
        `/v1/workers/${hostId}/revocations`,
        {},
        { idempotencyKey: crypto.randomUUID(), scope: developer },
      );
      assertEquals(revoke.status, 403, await revoke.clone().text());
      await revoke.body?.cancel();

      const state = await fixture.pgDatabase.query<{
        enabled: boolean;
        status: string;
      }>(
        `select binding.enabled, host.status
           from bakery.worker_provider_bindings as binding
           join bakery.worker_hosts as host on host.id = binding.worker_host_id
          where binding.id = $1`,
        [binding.id],
      );
      assertEquals(state.rows[0]?.enabled, true);
      assert(state.rows[0]?.status !== "revoked");
    })
  ));

test("an agent's sign-in state is a state word only: token-shaped or misplaced detection fields are refused and never stored", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-sign-in-state-only",
      capabilities: [...workerFixtureCapabilities],
    });
    const token = "sk-ant-oat01-detection-must-never-carry-this";
    const send = (component: Record<string, unknown>) =>
      workerRequest(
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
            actualVersion: "2.1.331",
            installOwner: "external",
            adapterVersion: "agent-detection-1",
            observedAt: OBSERVED,
            capabilities: [],
            maintenanceSupport: { remoteLogin: "none", verbs: [] },
            ...component,
          }],
          checks: [],
        },
        { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
      );
    const refused = [
      { agentKey: "claude_code", signIn: token, detectionTrigger: "start" },
      { agentKey: "claude_code", signIn: "signed_in", detectionTrigger: token },
      { agentKey: "codex", signIn: "signed_in", detectionTrigger: "start" },
      { signIn: "signed_in", detectionTrigger: "start" },
      { agentKey: "claude_code", detectionTrigger: "start" },
      { agentKey: "claude_code", signIn: "signed_in" },
      {
        agentKey: "claude_code",
        signIn: "signed_in",
        detectionTrigger: "start",
        kind: "toolchain",
      },
    ];
    for (const fields of refused) {
      const response = await send(fields);
      const text = await response.text();
      assertEquals(response.status, 422, JSON.stringify(fields));
      assertEquals(text.includes(token), false, "the refusal echoes nothing");
    }
    const components = await adminRequest(
      fixture,
      `/v1/workers/${worker.registration.workerHostId}/components?limit=25`,
      undefined,
      { method: "GET" },
    );
    assertEquals(components.status, 200);
    const body = await components.text();
    assertEquals(JSON.parse(body).items, []);
    const stored = await fixture.pgDatabase.query<{ rows: number }>(
      `select count(*)::int as rows from bakery.worker_components
       where worker_host_id = $1`,
      [worker.registration.workerHostId],
    );
    assertEquals(stored.rows[0]?.rows, 0);
  }));

test("a revoked or archived machine refuses a new sign-in", () =>
  withWorkerFixture((fixture) =>
    withDeveloper(fixture, async (developer) => {
      const { hostId, binding } = await signInReadyWorker(
        fixture,
        "issue1137-sec-revoked",
      );
      const revoked = await adminRequest(
        fixture,
        `/v1/workers/${hostId}/revocations`,
        {},
        { method: "POST", idempotencyKey: crypto.randomUUID() },
      );
      assertEquals(revoked.status, 200, await revoked.clone().text());
      await revoked.body?.cancel();

      const attemptsBefore = await attemptCount(fixture, binding.id);
      const onRevoked = await requestAttempt(
        fixture,
        hostId,
        binding.id,
        developer,
      );
      assertEquals(onRevoked.status, 422, await onRevoked.clone().text());
      assertEquals(await problemCode(onRevoked), "UNPROCESSABLE");

      const archived = await adminRequest(
        fixture,
        `/v1/workers/${hostId}/archives`,
        {},
        { method: "POST", idempotencyKey: crypto.randomUUID() },
      );
      assertEquals(archived.status, 200, await archived.clone().text());
      await archived.body?.cancel();
      const onArchived = await requestAttempt(
        fixture,
        hostId,
        binding.id,
        developer,
      );
      assertEquals(onArchived.status, 422, await onArchived.clone().text());
      assertEquals(await problemCode(onArchived), "UNPROCESSABLE");
      assertEquals(await attemptCount(fixture, binding.id), attemptsBefore);
    })
  ));

type PlacementListBody = {
  placements: {
    id: string;
    agentKey: string;
    authGeneration: number;
    enabled: boolean;
    signedOut: boolean;
  }[];
};

async function readPlacements(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  credential: string,
) {
  return await workerRequest(
    fixture,
    credential,
    "/v1/worker/provider-placements",
    undefined,
    { method: "GET", headers: PROTOCOL },
  );
}

test("a machine reads only its own placements, each named by its agent", () =>
  withWorkerFixture(async (fixture) => {
    const mine = await signedInPlacement(fixture, "issue1137-placements-mine");
    const theirs = await signedInPlacement(
      fixture,
      "issue1137-placements-theirs",
    );
    const read = await readPlacements(fixture, mine.worker.credential);
    assertEquals(read.status, 200, await read.clone().text());
    assertEquals(read.headers.get("cache-control"), "no-store");
    const body = await read.json() as PlacementListBody;
    assertEquals(body.placements.map((placement) => placement.id), [
      mine.binding.id,
    ]);
    assertEquals(body.placements[0]!.agentKey, "claude_code");
    assertEquals(body.placements[0]!.signedOut, false);
    assert(!JSON.stringify(body).includes(theirs.binding.id));
  }));

test("a placement nobody signed in to through Bakery leaves the machine on its own login", () =>
  withWorkerFixture(async (fixture) => {
    const ready = await signInReadyWorker(fixture, "host-login-placement");
    const listedIds = async () =>
      ((await (await readPlacements(fixture, ready.worker.credential))
        .json()) as PlacementListBody).placements.map((row) => row.id);
    assertEquals(await listedIds(), []);
    const job = {
      harness: "claude_code",
      provider: "anthropic",
      billingRoute: "subscription",
      applicationId: null,
      requestedBy: fixture.principalId,
      requesterActive: true,
    };
    assertEquals(
      await permittedAccountPlacement(
        fixture.pgDatabase,
        fixture.organizationId,
        ready.hostId,
        job,
      ),
      { ok: true, placementId: null },
    );
    const notOwner = await addMember(fixture, "HostLoginOther", "developer");
    for (
      const scope of [
        { ...job, requestedBy: notOwner.principalId },
        { ...job, requesterActive: false },
      ]
    ) {
      assertEquals(
        await permittedAccountPlacement(
          fixture.pgDatabase,
          fixture.organizationId,
          ready.hostId,
          scope,
        ),
        { ok: false, reason: "no_permitted_account" },
      );
    }

    await createAttempt(fixture, ready.hostId, ready.binding.id);
    assertEquals(await listedIds(), [ready.binding.id]);
    assertEquals(
      await permittedAccountPlacement(
        fixture.pgDatabase,
        fixture.organizationId,
        ready.hostId,
        job,
      ),
      { ok: false, reason: "no_permitted_account" },
    );
  }));

test("a placement reads signedOut after Sign out until someone asks to sign in again", () =>
  withWorkerFixture(async (fixture) => {
    const placement = await signedInPlacement(
      fixture,
      "issue1137-placements-signed-out",
    );
    const signedOutFlags = async () =>
      ((await (await readPlacements(fixture, placement.worker.credential))
        .json()) as PlacementListBody).placements.map((row) => row.signedOut);

    await reportSignInState(
      fixture,
      placement.worker,
      "signed_out",
      "2026-09-21T00:00:00.000Z",
    );
    assertEquals(await signedOutFlags(), [false]);

    const out = await placementRequest(
      fixture,
      placement.hostId,
      placement.binding.id,
      "sign-outs",
    );
    assertEquals(out.status, 200, await out.clone().text());
    assertEquals(await signedOutFlags(), [true]);

    await createAttempt(fixture, placement.hostId, placement.binding.id);
    assertEquals(await signedOutFlags(), [false]);
  }));

test("the placement list refuses a request without a machine credential", () =>
  withWorkerFixture(async (fixture) => {
    const read = await readPlacements(fixture, "not-a-worker-credential");
    assertEquals(read.status, 403, await read.clone().text());
    assertEquals(await problemCode(read), "AUTH_FORBIDDEN");
  }));

async function placementRequest(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  hostId: string,
  bindingId: string,
  verb: "checks" | "sign-outs" | "account-choices",
  scope?: WorkerScope,
  body: Record<string, unknown> = {},
  idempotencyKey: string | null = crypto.randomUUID(),
) {
  return await adminRequest(
    fixture,
    `/v1/workers/${hostId}/provider-bindings/${bindingId}/${verb}`,
    body,
    { method: "POST", idempotencyKey: idempotencyKey ?? undefined, scope },
  );
}

async function refusedNotYours(response: Response) {
  assertEquals(response.status, 403, await response.clone().text());
  const problem = await response.json() as { code: string; reason?: string };
  assertEquals(problem.code, "AUTH_FORBIDDEN");
  assertEquals(problem.reason, "account_not_yours");
}

async function reportSignInState(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  worker: {
    credential: string;
    registration: { workerHostId: string; registrationGeneration: number };
  },
  signIn: "signed_in" | "signed_out",
  observedAt: string,
) {
  const host = await fixture.pgDatabase.query<{ revision: number }>(
    `select inventory_revision as revision from bakery.worker_hosts
      where id = $1`,
    [worker.registration.workerHostId],
  );
  const response = await workerRequest(
    fixture,
    worker.credential,
    "/v1/worker/inventory",
    {
      reportId: crypto.randomUUID(),
      hostGeneration: worker.registration.registrationGeneration,
      expectedInventoryRevision: host.rows[0]?.revision,
      components: [{
        componentKey: "harness.claude",
        kind: "harness",
        actualVersion: "2.1.331",
        installOwner: "bakery",
        adapterVersion: "1.0",
        observedAt,
        capabilities: [...workerFixtureCapabilities],
        maintenanceSupport: { remoteLogin: "device" },
        agentKey: "claude_code",
        signIn,
        detectionTrigger: "start",
      }],
      checks: [],
    },
    { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
  );
  assertEquals(response.status, 200, await response.clone().text());
  await response.body?.cancel();
}

async function placementState(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  bindingId: string,
) {
  return (await fixture.pgDatabase.query<{
    safeProblem: string | null;
    lastCheckedAt: Date | null;
    authGeneration: number;
    enabled: boolean;
    billingRoute: string;
    accountId: string | null;
  }>(
    `select safe_problem as "safeProblem", last_checked_at as "lastCheckedAt",
            auth_generation as "authGeneration", enabled,
            billing_route as "billingRoute",
            model_provider_account_id as "accountId"
       from bakery.worker_provider_bindings where id = $1`,
    [bindingId],
  )).rows[0];
}

async function auditOf(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  operation: string,
  bindingId: string,
) {
  return (await fixture.pgDatabase.query<{
    principalId: string;
    details: Record<string, unknown>;
  }>(
    `select principal_id as "principalId", details from bakery.audit_events
      where operation = $1 and resource_id = $2 order by created_at`,
    [operation, bindingId],
  )).rows;
}

async function signedInPlacement(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  name: string,
  scope?: WorkerScope,
) {
  const ready = await signInReadyWorker(fixture, name);
  const attempt = await createAttempt(
    fixture,
    ready.hostId,
    ready.binding.id,
    scope,
  );
  const completion = await completeSignIn(
    fixture,
    ready.worker,
    attempt.authAttemptId,
    { billingIdentity: `acct_${name}`, displayIdentity: name },
  );
  assertEquals(completion.status, 200, await completion.clone().text());
  const accountId = await bindingAccount(fixture, ready.binding.id);
  assert(accountId !== null);
  return { ...ready, accountId };
}

test("an owner checks their own placement from the machine's sign-in report; nobody else can", () =>
  withWorkerFixture((fixture) =>
    withDeveloper(fixture, async (developer) => {
      const mine = await signedInPlacement(
        fixture,
        "issue1137-check-mine",
        developer,
      );
      const admins = await signedInPlacement(fixture, "issue1137-check-admin");

      await reportSignInState(
        fixture,
        mine.worker,
        "signed_out",
        "2026-09-21T00:00:00.000Z",
      );
      const out = await placementRequest(
        fixture,
        mine.hostId,
        mine.binding.id,
        "checks",
        developer,
      );
      assertEquals(out.status, 200, await out.clone().text());
      const outBody = await out.text();
      assertEquals(JSON.parse(outBody).safeProblem, "signed_out");
      assertEquals(outBody.includes("acct_issue1137"), false);

      await reportSignInState(
        fixture,
        mine.worker,
        "signed_in",
        "2026-09-22T00:00:00.000Z",
      );
      const back = await placementRequest(
        fixture,
        mine.hostId,
        mine.binding.id,
        "checks",
        developer,
      );
      assertEquals(back.status, 200, await back.clone().text());
      assertEquals((await back.json()).safeProblem, null);
      assertEquals(
        (await auditOf(
          fixture,
          "workerProviderBindings.check",
          mine.binding.id,
        ))
          .map((row) => row.principalId),
        [developer.principalId, developer.principalId],
      );

      const before = await placementState(fixture, mine.binding.id);
      await refusedNotYours(
        await placementRequest(fixture, mine.hostId, mine.binding.id, "checks"),
      );
      await refusedNotYours(
        await placementRequest(
          fixture,
          admins.hostId,
          admins.binding.id,
          "checks",
          developer,
        ),
      );
      assertEquals(await placementState(fixture, mine.binding.id), before);
    })
  ));

test("an owner signs out their own placement; an Admin may sign out anyone's, another member may not", () =>
  withWorkerFixture((fixture) =>
    withDeveloper(fixture, async (developer) => {
      const mine = await signedInPlacement(
        fixture,
        "issue1137-signout-mine",
        developer,
      );
      const theirs = await signedInPlacement(
        fixture,
        "issue1137-signout-theirs",
        developer,
      );
      const admins = await signedInPlacement(
        fixture,
        "issue1137-signout-admin",
      );

      const adminsBefore = await placementState(fixture, admins.binding.id);
      await refusedNotYours(
        await placementRequest(
          fixture,
          admins.hostId,
          admins.binding.id,
          "sign-outs",
          developer,
        ),
      );
      assertEquals(
        await placementState(fixture, admins.binding.id),
        adminsBefore,
      );

      const mineBefore = await placementState(fixture, mine.binding.id);
      const own = await placementRequest(
        fixture,
        mine.hostId,
        mine.binding.id,
        "sign-outs",
        developer,
      );
      assertEquals(own.status, 200, await own.clone().text());
      assertEquals((await own.json()).safeProblem, "signed_out_on_request");
      const signedOut = await placementState(fixture, mine.binding.id);
      assertEquals(
        signedOut?.authGeneration,
        (mineBefore?.authGeneration ?? 0) + 1,
      );
      assertEquals(signedOut?.accountId, mine.accountId);

      await reportSignInState(
        fixture,
        mine.worker,
        "signed_in",
        "2026-09-01T00:00:00.000Z",
      );
      const stale = await placementRequest(
        fixture,
        mine.hostId,
        mine.binding.id,
        "checks",
        developer,
      );
      assertEquals(stale.status, 200, await stale.clone().text());
      assertEquals((await stale.json()).safeProblem, "signed_out_on_request");

      const pending = await createAttempt(
        fixture,
        theirs.hostId,
        theirs.binding.id,
        developer,
      );
      await refusedNotYours(
        await placementRequest(
          fixture,
          theirs.hostId,
          theirs.binding.id,
          "checks",
        ),
      );
      const byAdmin = await placementRequest(
        fixture,
        theirs.hostId,
        theirs.binding.id,
        "sign-outs",
      );
      assertEquals(byAdmin.status, 200, await byAdmin.clone().text());
      await byAdmin.body?.cancel();
      const attempt = await fixture.pgDatabase.query<{ state: string }>(
        "select state from bakery.worker_provider_auth_attempts where id = $1",
        [pending.authAttemptId],
      );
      assertEquals(attempt.rows[0]?.state, "canceled");
      const audit = await auditOf(
        fixture,
        "workerProviderBindings.signOut",
        theirs.binding.id,
      );
      assertEquals(audit.map((row) => row.principalId), [fixture.principalId]);
      assertEquals(
        audit[0]?.details.accountOwnerPrincipalId,
        developer.principalId,
      );
      assertEquals(audit[0]?.details.ownAccount, false);

      const adminAttempt = await requestAttempt(
        fixture,
        theirs.hostId,
        theirs.binding.id,
      );
      await refusedNotYours(adminAttempt);

      const again = await createAttempt(
        fixture,
        mine.hostId,
        mine.binding.id,
        developer,
      );
      const signedInAgain = await completeSignIn(
        fixture,
        mine.worker,
        again.authAttemptId,
        {
          billingIdentity: "acct_issue1137-signout-mine",
          displayIdentity: "again",
        },
      );
      assertEquals(signedInAgain.status, 200, await signedInAgain.text());
      assertEquals(
        (await placementState(fixture, mine.binding.id))?.safeProblem,
        null,
      );
    })
  ));

test("an owner points their placement only at their own account, and the machine does not change", () =>
  withWorkerFixture((fixture) =>
    withDeveloper(fixture, async (developer) => {
      const mine = await signedInPlacement(
        fixture,
        "issue1137-choose-mine",
        developer,
      );
      const admins = await signedInPlacement(fixture, "issue1137-choose-admin");
      const empty = await signInReadyWorker(fixture, "issue1137-choose-empty");

      const hostBefore = await fixture.pgDatabase.query(
        `select name, status, desired_mode, credential_generation,
                inventory_revision, readiness_revision
           from bakery.worker_hosts where id = $1`,
        [empty.hostId],
      );
      const before = await placementState(fixture, empty.binding.id);
      await refusedNotYours(
        await placementRequest(
          fixture,
          empty.hostId,
          empty.binding.id,
          "account-choices",
          developer,
          { modelProviderAccountId: admins.accountId },
        ),
      );
      assertEquals(await bindingAccount(fixture, empty.binding.id), null);
      await refusedNotYours(
        await placementRequest(
          fixture,
          admins.hostId,
          admins.binding.id,
          "account-choices",
          developer,
          { modelProviderAccountId: mine.accountId },
        ),
      );
      assertEquals(
        await bindingAccount(fixture, admins.binding.id),
        admins.accountId,
      );
      await refusedNotYours(
        await placementRequest(
          fixture,
          empty.hostId,
          empty.binding.id,
          "account-choices",
          undefined,
          { modelProviderAccountId: mine.accountId },
        ),
      );

      const chosen = await placementRequest(
        fixture,
        empty.hostId,
        empty.binding.id,
        "account-choices",
        developer,
        { modelProviderAccountId: mine.accountId },
      );
      assertEquals(chosen.status, 200, await chosen.clone().text());
      assertEquals(
        (await chosen.json()).modelProviderAccountId,
        mine.accountId,
      );
      const after = await placementState(fixture, empty.binding.id);
      assertEquals(after?.accountId, mine.accountId);
      assertEquals(after?.enabled, before?.enabled);
      assertEquals(after?.billingRoute, before?.billingRoute);
      assertEquals(after?.authGeneration, before?.authGeneration);
      const hostAfter = await fixture.pgDatabase.query(
        `select name, status, desired_mode, credential_generation,
                inventory_revision, readiness_revision
           from bakery.worker_hosts where id = $1`,
        [empty.hostId],
      );
      assertEquals(hostAfter.rows, hostBefore.rows);
      assertEquals(
        (await auditOf(
          fixture,
          "workerProviderBindings.chooseAccount",
          empty.binding.id,
        )).map((row) => row.details.accountId),
        [mine.accountId],
      );

      const viaUpdate = await patchBinding(
        fixture,
        admins.hostId,
        admins.binding.id,
        { modelProviderAccountId: admins.accountId },
        {
          email: "",
          principalId: fixture.principalId,
          adminCookie: fixture.adminCookie,
          organizationId: fixture.organizationId,
          ownsAuthIdentity: true,
        },
      );
      assert(
        viaUpdate.status === 400 || viaUpdate.status === 422,
        await viaUpdate.clone().text(),
      );
      await viaUpdate.body?.cancel();
    })
  ));

test("a revoked or archived machine refuses a check, a sign-out and an account choice", () =>
  withWorkerFixture((fixture) =>
    withDeveloper(fixture, async (developer) => {
      const mine = await signedInPlacement(
        fixture,
        "issue1137-retired",
        developer,
      );
      const revoked = await adminRequest(
        fixture,
        `/v1/workers/${mine.hostId}/revocations`,
        {},
        { method: "POST", idempotencyKey: crypto.randomUUID() },
      );
      assertEquals(revoked.status, 200, await revoked.clone().text());
      await revoked.body?.cancel();
      const before = await placementState(fixture, mine.binding.id);
      const tryAll = async () => {
        for (
          const [verb, body] of [
            ["checks", {}],
            ["sign-outs", {}],
            ["account-choices", { modelProviderAccountId: mine.accountId }],
          ] as const
        ) {
          const response = await placementRequest(
            fixture,
            mine.hostId,
            mine.binding.id,
            verb,
            developer,
            body,
          );
          assertEquals(response.status, 422, await response.clone().text());
          assertEquals(await problemCode(response), "UNPROCESSABLE");
        }
      };
      await tryAll();
      const archived = await adminRequest(
        fixture,
        `/v1/workers/${mine.hostId}/archives`,
        {},
        { method: "POST", idempotencyKey: crypto.randomUUID() },
      );
      assertEquals(archived.status, 200, await archived.clone().text());
      await archived.body?.cancel();
      await tryAll();
      const adminSignOut = await placementRequest(
        fixture,
        mine.hostId,
        mine.binding.id,
        "sign-outs",
      );
      assertEquals(adminSignOut.status, 422, await adminSignOut.clone().text());
      await adminSignOut.body?.cancel();
      assertEquals(await placementState(fixture, mine.binding.id), before);
    })
  ));

test("a second sign-out still ends a sign-in started after the first", () =>
  withWorkerFixture((fixture) =>
    withDeveloper(fixture, async (developer) => {
      const mine = await signedInPlacement(
        fixture,
        "issue1137-signout-twice",
        developer,
      );
      const first = await placementRequest(
        fixture,
        mine.hostId,
        mine.binding.id,
        "sign-outs",
        developer,
      );
      assertEquals(first.status, 200, await first.clone().text());
      await first.body?.cancel();
      const pending = await createAttempt(
        fixture,
        mine.hostId,
        mine.binding.id,
        developer,
      );
      const second = await placementRequest(
        fixture,
        mine.hostId,
        mine.binding.id,
        "sign-outs",
      );
      assertEquals(second.status, 200, await second.clone().text());
      await second.body?.cancel();
      const attempt = await fixture.pgDatabase.query<{ state: string }>(
        "select state from bakery.worker_provider_auth_attempts where id = $1",
        [pending.authAttemptId],
      );
      assertEquals(attempt.rows[0]?.state, "canceled");
      const late = await completeSignIn(
        fixture,
        mine.worker,
        pending.authAttemptId,
        {
          billingIdentity: "acct_issue1137-signout-twice",
          displayIdentity: "late",
        },
      );
      assert(late.status !== 200, await late.clone().text());
      await late.body?.cancel();
      assertEquals(
        (await placementState(fixture, mine.binding.id))?.safeProblem,
        "signed_out_on_request",
      );
    })
  ));

test("choosing an account ends open sign-ins and drops the old account's sign-in state", () =>
  withWorkerFixture((fixture) =>
    withDeveloper(fixture, async (developer) => {
      const first = await signedInPlacement(fixture, "issue1137-choose-first");
      const second = await signedInPlacement(
        fixture,
        "issue1137-choose-second",
      );
      const unowned = await signInReadyWorker(
        fixture,
        "issue1137-choose-unowned",
      );
      const theirs = await createAttempt(
        fixture,
        unowned.hostId,
        unowned.binding.id,
        developer,
      );
      const chosen = await placementRequest(
        fixture,
        unowned.hostId,
        unowned.binding.id,
        "account-choices",
        undefined,
        { modelProviderAccountId: first.accountId },
      );
      assertEquals(chosen.status, 200, await chosen.clone().text());
      await chosen.body?.cancel();
      const superseded = await fixture.pgDatabase.query<{ state: string }>(
        "select state from bakery.worker_provider_auth_attempts where id = $1",
        [theirs.authAttemptId],
      );
      assertEquals(superseded.rows[0]?.state, "canceled");
      const late = await completeSignIn(
        fixture,
        unowned.worker,
        theirs.authAttemptId,
        { billingIdentity: "acct_issue1137_dev", displayIdentity: "dev" },
      );
      assert(late.status !== 200, await late.clone().text());
      await late.body?.cancel();
      assertEquals(
        await bindingAccount(fixture, unowned.binding.id),
        first.accountId,
      );

      const signOut = await placementRequest(
        fixture,
        first.hostId,
        first.binding.id,
        "sign-outs",
      );
      assertEquals(signOut.status, 200, await signOut.clone().text());
      await signOut.body?.cancel();
      const before = await placementState(fixture, first.binding.id);
      const switched = await placementRequest(
        fixture,
        first.hostId,
        first.binding.id,
        "account-choices",
        undefined,
        { modelProviderAccountId: second.accountId },
      );
      assertEquals(switched.status, 200, await switched.clone().text());
      await switched.body?.cancel();
      const after = await placementState(fixture, first.binding.id);
      assertEquals(after?.accountId, second.accountId);
      assertEquals(after?.safeProblem, "not_signed_in");
      assertEquals(after?.authGeneration, before?.authGeneration);
    })
  ));

test("placement actions need an Idempotency-Key and replay it instead of acting twice", () =>
  withWorkerFixture(async (fixture) => {
    const first = await signedInPlacement(fixture, "issue1137-idem-first");
    const second = await signedInPlacement(fixture, "issue1137-idem-second");
    const keyless = await placementRequest(
      fixture,
      first.hostId,
      first.binding.id,
      "sign-outs",
      undefined,
      {},
      null,
    );
    assertEquals(keyless.status, 428, await keyless.clone().text());
    assertEquals(await problemCode(keyless), "PRECONDITION_REQUIRED");

    const key = crypto.randomUUID();
    const choose = (accountId: string) =>
      placementRequest(
        fixture,
        first.hostId,
        first.binding.id,
        "account-choices",
        undefined,
        { modelProviderAccountId: accountId },
        key,
      );
    const applied = await choose(second.accountId);
    assertEquals(applied.status, 200, await applied.clone().text());
    assertEquals(applied.headers.get("Idempotent-Replayed"), null);
    await applied.body?.cancel();

    const mismatch = await choose(first.accountId);
    assertEquals(await problemCode(mismatch), "IDEMPOTENCY_PAYLOAD_MISMATCH");
    assertEquals(
      await bindingAccount(fixture, first.binding.id),
      second.accountId,
    );

    const back = await placementRequest(
      fixture,
      first.hostId,
      first.binding.id,
      "account-choices",
      undefined,
      { modelProviderAccountId: first.accountId },
    );
    assertEquals(back.status, 200, await back.clone().text());
    await back.body?.cancel();
    const replayed = await choose(second.accountId);
    assertEquals(replayed.status, 200, await replayed.clone().text());
    assertEquals(replayed.headers.get("Idempotent-Replayed"), "true");
    await replayed.body?.cancel();
    assertEquals(
      await bindingAccount(fixture, first.binding.id),
      first.accountId,
    );
  }));

test("a sign-out survives choosing another account and back, and an old report does not undo it", () =>
  withWorkerFixture((fixture) =>
    withDeveloper(fixture, async (developer) => {
      const placement = await signedInPlacement(
        fixture,
        "issue1137-signout-survives",
        developer,
      );
      const other = await signedInPlacement(
        fixture,
        "issue1137-signout-survives-other",
        developer,
      );
      await reportSignInState(
        fixture,
        placement.worker,
        "signed_in",
        "2026-09-22T00:00:00.000Z",
      );
      const send = async (
        verb: "checks" | "sign-outs" | "account-choices",
        scope?: WorkerScope,
        body: Record<string, unknown> = {},
      ) => {
        const response = await placementRequest(
          fixture,
          placement.hostId,
          placement.binding.id,
          verb,
          scope,
          body,
        );
        assertEquals(response.status, 200, await response.clone().text());
        await response.body?.cancel();
      };
      await send("sign-outs");
      await send("account-choices", developer, {
        modelProviderAccountId: other.accountId,
      });
      await send("account-choices", developer, {
        modelProviderAccountId: placement.accountId,
      });
      await send("checks", developer);
      assertEquals(
        (await placementState(fixture, placement.binding.id))?.safeProblem,
        "not_signed_in",
      );
    })
  ));

test("an account never signed in on this machine is not ready after a check", () =>
  withWorkerFixture((fixture) =>
    withDeveloper(fixture, async (developer) => {
      const placement = await signedInPlacement(
        fixture,
        "issue1137-never-signed-in",
        developer,
      );
      const elsewhere = await signedInPlacement(
        fixture,
        "issue1137-never-signed-in-elsewhere",
        developer,
      );
      await reportSignInState(
        fixture,
        placement.worker,
        "signed_in",
        "2026-09-22T00:00:00.000Z",
      );
      const chosen = await placementRequest(
        fixture,
        placement.hostId,
        placement.binding.id,
        "account-choices",
        developer,
        { modelProviderAccountId: elsewhere.accountId },
      );
      assertEquals(chosen.status, 200, await chosen.clone().text());
      await chosen.body?.cancel();
      const check = await placementRequest(
        fixture,
        placement.hostId,
        placement.binding.id,
        "checks",
        developer,
      );
      assertEquals(check.status, 200, await check.clone().text());
      await check.body?.cancel();
      assertEquals(
        (await placementState(fixture, placement.binding.id))?.safeProblem,
        "not_signed_in",
      );
    })
  ));

test("after a sign-out or account choice, only a report observed after a new sign-in request makes the placement ready", () =>
  withWorkerFixture((fixture) =>
    withDeveloper(fixture, async (developer) => {
      const placement = await signedInPlacement(
        fixture,
        "issue1137-requested-sign-in",
        developer,
      );
      const elsewhere = await signedInPlacement(
        fixture,
        "issue1137-requested-sign-in-elsewhere",
        developer,
      );
      const act = async (
        verb: "checks" | "sign-outs" | "account-choices",
        body: Record<string, unknown> = {},
      ) => {
        const response = await placementRequest(
          fixture,
          placement.hostId,
          placement.binding.id,
          verb,
          developer,
          body,
        );
        assertEquals(response.status, 200, await response.clone().text());
        await response.body?.cancel();
        return (await placementState(fixture, placement.binding.id))
          ?.safeProblem;
      };
      const later = (minutes: number) =>
        new Date(Date.now() + minutes * 60_000).toISOString();

      await act("sign-outs");
      await reportSignInState(
        fixture,
        placement.worker,
        "signed_in",
        later(-2),
      );
      assertEquals(await act("checks"), "signed_out_on_request");

      await act("account-choices", {
        modelProviderAccountId: elsewhere.accountId,
      });
      await act("sign-outs");
      await reportSignInState(
        fixture,
        placement.worker,
        "signed_in",
        later(-1),
      );
      assertEquals(await act("checks"), "signed_out_on_request");

      await act("account-choices", {
        modelProviderAccountId: placement.accountId,
      });
      await createAttempt(
        fixture,
        placement.hostId,
        placement.binding.id,
        developer,
      );
      assertEquals(await act("checks"), "not_signed_in");
      await reportSignInState(fixture, placement.worker, "signed_in", later(1));
      assertEquals(await act("checks"), null);
    })
  ));

test("a repeat sign-out still undoes a sign-in request made before it", () =>
  withWorkerFixture((fixture) =>
    withDeveloper(fixture, async (developer) => {
      const placement = await signedInPlacement(
        fixture,
        "issue1137-repeat-sign-out",
        developer,
      );
      const act = async (verb: "checks" | "sign-outs") => {
        const response = await placementRequest(
          fixture,
          placement.hostId,
          placement.binding.id,
          verb,
          developer,
        );
        assertEquals(response.status, 200, await response.clone().text());
        await response.body?.cancel();
        return (await placementState(fixture, placement.binding.id))
          ?.safeProblem;
      };
      await act("sign-outs");
      await createAttempt(
        fixture,
        placement.hostId,
        placement.binding.id,
        developer,
      );
      assertEquals(await act("sign-outs"), "signed_out_on_request");
      await reportSignInState(
        fixture,
        placement.worker,
        "signed_in",
        new Date(Date.now() + 60_000).toISOString(),
      );
      assertEquals(await act("checks"), "signed_out_on_request");
    })
  ));

test("a sign-in request the person cancels does not count as asked", () =>
  withWorkerFixture((fixture) =>
    withDeveloper(fixture, async (developer) => {
      const placement = await signedInPlacement(
        fixture,
        "issue1137-canceled-request",
        developer,
      );
      const act = async (verb: "checks" | "sign-outs") => {
        const response = await placementRequest(
          fixture,
          placement.hostId,
          placement.binding.id,
          verb,
          developer,
        );
        assertEquals(response.status, 200, await response.clone().text());
        await response.body?.cancel();
        return (await placementState(fixture, placement.binding.id))
          ?.safeProblem;
      };
      await act("sign-outs");
      const attempt = await createAttempt(
        fixture,
        placement.hostId,
        placement.binding.id,
        developer,
      );
      const cancel = await adminRequest(
        fixture,
        `/v1/workers/${placement.hostId}/provider-bindings/${placement.binding.id}/auth-attempts/${attempt.authAttemptId}`,
        {},
        {
          method: "PATCH",
          idempotencyKey: crypto.randomUUID(),
          scope: developer,
        },
      );
      assertEquals(cancel.status, 200, await cancel.clone().text());
      await cancel.body?.cancel();
      await reportSignInState(
        fixture,
        placement.worker,
        "signed_in",
        new Date(Date.now() + 60_000).toISOString(),
      );
      assertEquals(await act("checks"), "signed_out_on_request");
    })
  ));

test("a check with no sign-in report from the machine changes nothing and announces nothing", () =>
  withWorkerFixture((fixture) =>
    withDeveloper(fixture, async (developer) => {
      const placement = await signedInPlacement(
        fixture,
        "issue1164-check-without-report",
        developer,
      );
      await fixture.pgDatabase.query(
        `delete from bakery.worker_components where worker_host_id = $1`,
        [placement.hostId],
      );
      const changes = async () =>
        (await fixture.pgDatabase.query<{ rows: number }>(
          `select count(*)::int as rows from bakery.domain_events
           where aggregate_id::text = $1
             and event_type = 'worker.provider_binding_changed'`,
          [placement.binding.id],
        )).rows[0]?.rows;
      const before = await changes();
      const stateBefore = await placementState(fixture, placement.binding.id);
      const check = await placementRequest(
        fixture,
        placement.hostId,
        placement.binding.id,
        "checks",
        developer,
      );
      assertEquals(check.status, 200, await check.clone().text());
      await check.body?.cancel();
      assertEquals(await changes(), before);
      assertEquals(
        await placementState(fixture, placement.binding.id),
        stateBefore,
      );
    })
  ));
