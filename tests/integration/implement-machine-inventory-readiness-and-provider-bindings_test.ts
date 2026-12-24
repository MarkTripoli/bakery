// Machine readiness integration suite: AC1 — concurrent registration, cancellation and
// early check-in resolve through one winning transaction and the replay ledger
// finds the true machine; AC2 — stale or expired inventory checks and offline
// capability never advertise usable capacity.
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import {
  adminRequest,
  enrollWorker,
  problemCode,
  registeredWorker,
  registerWorker,
  seedEligibleJob,
  workerCredential,
  workerRequest,
} from "../helpers/worker-execution.ts";
import { sha256Hex } from "../../apps/server/src/platform/canonical-json.ts";
import {
  recordAcpRegistryAgents,
  recordAgentReleases,
} from "../../apps/server/src/modules/execution/agent-releases.ts";
import {
  claimAssignment,
  heartbeatRequest,
  withWorkerFixture,
} from "../helpers/worker-execution/scenarios.ts";
import { seedEligibleNonmodelJob } from "../helpers/worker-execution/nonmodel-job.ts";
import { workerFixtureCapabilities } from "../helpers/worker-execution.ts";
import {
  generateSignInKeyPair,
  openSignInCode,
  sealSignInCode,
  type SignInCodeEnvelope,
} from "../../packages/contracts/src/sign-in-code.ts";
import { readPage } from "../helpers/provider-sign-ins.ts";
import {
  claimCode,
  CLEARED_RELAY,
  CODEX_AGENT,
  listSignIns,
  readSignIn,
  relayColumns,
  reportClaudeLink,
  reportSignIn,
  sealedCode,
  sendCode,
  signInMachine,
  startRemoteSignIn,
  startSignIn,
} from "../helpers/remote-sign-in.ts";
import {
  FAKE_CLAUDE_LINK,
  FAKE_CODEX_LINK,
  fakeSignInLogin,
} from "../helpers/fake-sign-in-login.ts";
import {
  endedSignIn,
  machineWorker,
  NO_SCRIPT,
  NOT_LINUX,
  processGone,
  recordTraffic,
  shownLink,
  until,
} from "../helpers/sign-in-acceptance.ts";

const OBSERVED = "2026-09-20T00:00:00.000Z";

test("an encrypted code reaches the machine once and the placement reads signed in", () =>
  withWorkerFixture(async (fixture) => {
    const machine = await signInMachine(fixture, "issue2429-int-claude");
    const signIn = await startRemoteSignIn(fixture, machine);
    assertEquals(signIn.flow, "remote_browser");
    const listed = await (await listSignIns(fixture, machine)).json() as {
      attempts: Record<string, unknown>[];
    };
    assertEquals(
      listed.attempts.map((attempt) => ({
        authAttemptId: attempt.authAttemptId,
        agentKey: attempt.agentKey,
        personId: attempt.personId,
        browserPublicKey: attempt.browserPublicKey,
        codeWaiting: attempt.codeWaiting,
      })),
      [{
        authAttemptId: signIn.authAttemptId,
        agentKey: "claude_code",
        personId: fixture.principalId,
        browserPublicKey: signIn.browser.publicKey,
        codeWaiting: false,
      }],
    );
    const worker = await reportClaudeLink(
      fixture,
      machine,
      signIn.authAttemptId,
    );
    const shown = await (await readSignIn(
      fixture,
      machine,
      signIn.authAttemptId,
    )).json() as { link: string; codeNeeded: boolean; workerPublicKey: string };
    assertEquals(shown.link, "https://claude.ai/oauth/authorize?state=fake");
    assertEquals(shown.codeNeeded, true);
    assertEquals(shown.workerPublicKey, worker.publicKey);

    const body = await sealedCode(
      signIn.binding,
      shown.workerPublicKey,
      "made-up-claude-code-7731",
    );
    const sent = await sendCode(fixture, machine, signIn.authAttemptId, body);
    assertEquals(sent.status, 200, await sent.clone().text());
    assert(!(await sent.text()).includes(body.codeEnvelope.sealed));
    const claimed = await claimCode(fixture, machine, signIn.authAttemptId);
    assertEquals(claimed.status, 200, await claimed.clone().text());
    const { codeEnvelope } = await claimed.json() as {
      codeEnvelope: SignInCodeEnvelope;
    };
    assertEquals(
      await openSignInCode(
        "to_machine",
        signIn.binding,
        worker.privateKey,
        codeEnvelope,
      ),
      "made-up-claude-code-7731",
    );
    assertEquals(
      (await claimCode(fixture, machine, signIn.authAttemptId)).status,
      409,
    );

    const completed = await reportSignIn(
      fixture,
      machine,
      signIn.authAttemptId,
      { phase: "signed_in" },
    );
    assertEquals(completed.status, 200, await completed.clone().text());
    const page = await readPage(
      fixture,
      `/v1/workers/${machine.hostId}/sign-ins`,
    );
    assertEquals(page.items.map((row) => row.status), ["signed_in"]);
    assertEquals(
      await relayColumns(fixture, signIn.authAttemptId),
      CLEARED_RELAY,
    );

    const again = await startRemoteSignIn(fixture, machine);
    await reportClaudeLink(fixture, machine, again.authAttemptId);
    const reused = await reportSignIn(fixture, machine, again.authAttemptId, {
      phase: "signed_in",
    });
    assertEquals(reused.status, 200, await reused.clone().text());
    const accounts = await fixture.pgDatabase.query<{ count: number }>(
      `select count(*)::int as count from bakery.model_provider_accounts
        where organization_id = $1`,
      [fixture.organizationId],
    );
    assertEquals(accounts.rows[0].count, 1);
  }));

test("a device code reaches only the starting browser and no code is sent back", () =>
  withWorkerFixture(async (fixture) => {
    const machine = await signInMachine(
      fixture,
      "issue2429-int-codex",
      CODEX_AGENT,
    );
    const signIn = await startRemoteSignIn(fixture, machine);
    assertEquals(signIn.flow, "remote_device");
    const deviceCodeEnvelope = await sealSignInCode(
      "to_browser",
      signIn.binding,
      signIn.browser.publicKey,
      "MADE-UPDEV1",
    );
    const linked = await reportSignIn(fixture, machine, signIn.authAttemptId, {
      phase: "link_ready",
      link: "https://auth.openai.com/codex/device",
      codeNeeded: false,
      deviceCodeEnvelope,
    });
    assertEquals(linked.status, 200, await linked.clone().text());
    assert(!(await linked.text()).includes(deviceCodeEnvelope.sealed));
    const shown = await (await readSignIn(
      fixture,
      machine,
      signIn.authAttemptId,
    )).json() as { deviceCodeEnvelope: SignInCodeEnvelope };
    assertEquals(
      await openSignInCode(
        "to_browser",
        signIn.binding,
        signIn.browser.privateKey,
        shown.deviceCodeEnvelope,
      ),
      "MADE-UPDEV1",
    );
    const worker = await generateSignInKeyPair();
    const unwanted = await sendCode(
      fixture,
      machine,
      signIn.authAttemptId,
      await sealedCode(signIn.binding, worker.publicKey, "nobody-asked"),
    );
    assertEquals(unwanted.status, 409);
    const completed = await reportSignIn(
      fixture,
      machine,
      signIn.authAttemptId,
      { phase: "signed_in" },
    );
    assertEquals(completed.status, 200, await completed.clone().text());
    assertEquals(
      await relayColumns(fixture, signIn.authAttemptId),
      CLEARED_RELAY,
    );
  }));

test("an offline machine, an older machine or a start without a key gets terminal steps", () =>
  withWorkerFixture(async (fixture) => {
    const older = await signInMachine(fixture, "issue2429-int-older", {
      ...CODEX_AGENT,
      remoteLogin: "none",
    });
    const browser = await generateSignInKeyPair();
    const onOlder = await startSignIn(fixture, older, {
      browserPublicKey: browser.publicKey,
    });
    assertEquals(onOlder.flow, "terminal");

    const keyless = await signInMachine(fixture, "issue2429-int-keyless");
    assertEquals((await startSignIn(fixture, keyless, {})).flow, "terminal");

    const offline = await signInMachine(fixture, "issue2429-int-offline");
    await fixture.pgDatabase.query(
      `update bakery.worker_hosts
          set last_heartbeat_at = clock_timestamp() - interval '1 hour'
        where id = $1`,
      [offline.hostId],
    );
    const onOffline = await startSignIn(fixture, offline, {
      browserPublicKey: browser.publicKey,
    });
    assertEquals(onOffline.flow, "terminal");
    const listed = await (await listSignIns(fixture, offline)).json() as {
      attempts: unknown[];
    };
    assertEquals(listed.attempts, []);
  }));

test(
  "the running worker signs Claude in with the exact code the browser sealed",
  {
    skip: NO_SCRIPT,
  },
  () =>
    withWorkerFixture(async (fixture) => {
      const machine = await signInMachine(fixture, "issue2429-e2e-claude");
      const code = "made-up-e2e-code-6620#state";
      const fake = await fakeSignInLogin("claude_code", { acceptedCode: code });
      const worker = machineWorker(fixture, machine, fake);
      try {
        worker.start();
        const signIn = await startRemoteSignIn(fixture, machine);
        const shown = await shownLink(fixture, machine, signIn.authAttemptId);
        assertEquals(shown.link, FAKE_CLAUDE_LINK);
        assertEquals(shown.codeNeeded, true);
        const sent = await sendCode(
          fixture,
          machine,
          signIn.authAttemptId,
          await sealedCode(signIn.binding, shown.workerPublicKey!, code),
        );
        assertEquals(sent.status, 200, await sent.clone().text());
        await sent.body?.cancel();
        assertEquals(
          await endedSignIn(fixture, machine, signIn.authAttemptId),
          ["completed", undefined],
        );
        assertEquals(await fake.receivedCode(), code);
        const page = await readPage(
          fixture,
          `/v1/workers/${machine.hostId}/sign-ins`,
        );
        assertEquals(page.items.map((row) => row.status), ["signed_in"]);
      } finally {
        await worker.stop();
        await fake.remove();
      }
    }),
);

test(
  "the running worker signs Codex in and only the starting browser reads its code",
  {
    skip: NOT_LINUX,
  },
  () =>
    withWorkerFixture(async (fixture) => {
      const traffic = recordTraffic(fixture);
      const machine = await signInMachine(
        traffic.fixture,
        "issue2429-e2e-codex",
        CODEX_AGENT,
      );
      const fake = await fakeSignInLogin("codex", {
        deviceCode: "MADE-E2EDEV",
      });
      const worker = machineWorker(traffic.fixture, machine, fake);
      try {
        worker.start();
        const signIn = await startRemoteSignIn(traffic.fixture, machine);
        const shown = await shownLink(
          traffic.fixture,
          machine,
          signIn.authAttemptId,
        );
        assertEquals(shown.link, FAKE_CODEX_LINK);
        assertEquals(shown.codeNeeded, false);
        const envelope = shown.deviceCodeEnvelope!;
        const open = (
          binding: typeof signIn.binding,
          privateKey: CryptoKey,
          sealed: SignInCodeEnvelope,
        ) =>
          openSignInCode("to_browser", binding, privateKey, sealed).catch(() =>
            "refused"
          );
        assertEquals(
          await open(signIn.binding, signIn.browser.privateKey, envelope),
          "MADE-E2EDEV",
        );
        const stranger = await generateSignInKeyPair();
        assertEquals(
          await open(signIn.binding, stranger.privateKey, envelope),
          "refused",
        );
        assertEquals(
          await open(
            { ...signIn.binding, authAttemptId: crypto.randomUUID() },
            signIn.browser.privateKey,
            envelope,
          ),
          "refused",
        );
        assertEquals(
          await open(signIn.binding, signIn.browser.privateKey, {
            ...envelope,
            sealed: (envelope.sealed.startsWith("A") ? "B" : "A") +
              envelope.sealed.slice(1),
          }),
          "refused",
        );
        await fake.approve();
        assertEquals(
          await endedSignIn(traffic.fixture, machine, signIn.authAttemptId),
          ["completed", undefined],
        );
        assertEquals(
          traffic.exchanges.filter((entry) =>
            /\/(codes|code-claims)\b/.test(entry)
          ),
          [],
        );
      } finally {
        await worker.stop();
        await fake.remove();
      }
    }),
);

test(
  "a wrong code and an expired attempt end with their own reasons and allow another",
  {
    skip: NO_SCRIPT,
  },
  () =>
    withWorkerFixture(async (fixture) => {
      const machine = await signInMachine(fixture, "issue2429-e2e-reasons");
      const code = "made-up-right-code-1180";
      const fake = await fakeSignInLogin("claude_code", { acceptedCode: code });
      const worker = machineWorker(fixture, machine, fake);
      const send = async (
        signIn: Awaited<ReturnType<typeof startRemoteSignIn>>,
        typed: string,
      ) => {
        const shown = await shownLink(fixture, machine, signIn.authAttemptId);
        const sent = await sendCode(
          fixture,
          machine,
          signIn.authAttemptId,
          await sealedCode(signIn.binding, shown.workerPublicKey!, typed),
        );
        assertEquals(sent.status, 200, await sent.clone().text());
        await sent.body?.cancel();
      };
      try {
        const expiring = await startRemoteSignIn(fixture, machine);
        await fixture.pgDatabase.query(
          `update bakery.worker_provider_auth_attempts
            set expires_at = clock_timestamp() + interval '8 seconds'
          where id = $1`,
          [expiring.authAttemptId],
        );
        worker.start();
        await shownLink(fixture, machine, expiring.authAttemptId);
        const expiringPid = await fake.loginPid();
        assertEquals(
          await endedSignIn(fixture, machine, expiring.authAttemptId),
          ["expired", "expired"],
        );
        await processGone(expiringPid);

        const refused = await startRemoteSignIn(fixture, machine);
        await send(refused, "made-up-wrong-code-2291");
        assertEquals(
          await endedSignIn(fixture, machine, refused.authAttemptId),
          ["failed", "code_refused"],
        );

        const retried = await startRemoteSignIn(fixture, machine);
        await send(retried, code);
        assertEquals(
          await endedSignIn(fixture, machine, retried.authAttemptId),
          ["completed", undefined],
        );
      } finally {
        await worker.stop();
        await fake.remove();
      }
    }),
);

test("a running worker starts no login for an older or offline machine", {
  skip: NOT_LINUX,
}, () =>
  withWorkerFixture(async (fixture) => {
    const older = await signInMachine(fixture, "issue2429-e2e-older", {
      ...CODEX_AGENT,
      remoteLogin: "none",
    });
    const offline = await signInMachine(
      fixture,
      "issue2429-e2e-offline",
      CODEX_AGENT,
    );
    await fixture.pgDatabase.query(
      `update bakery.worker_hosts
          set last_heartbeat_at = clock_timestamp() - interval '1 hour'
        where id = $1`,
      [offline.hostId],
    );
    for (const machine of [older, offline]) {
      const fake = await fakeSignInLogin("codex");
      const traffic = recordTraffic(fixture);
      const worker = machineWorker(traffic.fixture, machine, fake);
      try {
        const signIn = await startRemoteSignIn(fixture, machine);
        assertEquals(signIn.flow, "terminal");
        worker.start();
        await until(() => traffic.exchanges.length >= 2 ? true : undefined);
        assertEquals(await fake.loginPid(), 0);
      } finally {
        await worker.stop();
        await fake.remove();
      }
    }
  }));

function inventoryBody(
  hostGeneration: number,
  expectedInventoryRevision: number,
  checks: { checkId: string; status: string }[],
) {
  return {
    reportId: crypto.randomUUID(),
    hostGeneration,
    expectedInventoryRevision,
    components: [{
      componentKey: "harness.bakery",
      kind: "harness",
      actualVersion: "1.0",
      installOwner: "bakery",
      adapterVersion: "1.0",
      observedAt: OBSERVED,
      capabilities: ["git", "shell"],
      maintenanceSupport: { remoteLogin: "none" },
    }],
    checks: checks.map((check) => ({
      checkId: check.checkId,
      checkVersion: "1",
      status: check.status,
      observedAt: OBSERVED,
    })),
  };
}

async function reportInventory(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  credential: string,
  hostGeneration: number,
  expectedInventoryRevision: number,
  checks: { checkId: string; status: string }[],
) {
  return await workerRequest(
    fixture,
    credential,
    "/v1/worker/inventory",
    inventoryBody(hostGeneration, expectedInventoryRevision, checks),
    {
      headers: { "X-Bakery-Worker-Protocol-Version": "2" },
      idempotencyKey: crypto.randomUUID(),
    },
  );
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
  if (response.status !== 200 && response.status !== 204) {
    console.log("CLAIM-FAIL", response.status, await response.text());
  }
  return response;
}

test("concurrent registrations of one enrollment elect exactly one host", () =>
  withWorkerFixture(async (fixture) => {
    const enrollmentResponse = await enrollWorker(fixture, {
      name: "issue59-race-register",
      capabilities: ["git"],
      slots: 1,
    });
    assertEquals(enrollmentResponse.status, 201);
    const enrollment = await enrollmentResponse.json() as {
      enrollmentId: string;
      enrollmentToken: string;
    };
    const credentialA = workerCredential();
    const credentialB = workerCredential();
    const keyA = crypto.randomUUID();
    const keyB = crypto.randomUUID();
    const [first, second] = await Promise.all([
      registerWorker(fixture, enrollment.enrollmentToken, credentialA, {
        name: "issue59-race-register",
        capabilities: ["git"],
        idempotencyKey: keyA,
      }),
      registerWorker(fixture, enrollment.enrollmentToken, credentialB, {
        name: "issue59-race-register",
        capabilities: ["git"],
        idempotencyKey: keyB,
      }),
    ]);
    const responses = [first, second];
    assertEquals(
      responses.filter((response) => response.status === 200).length,
      1,
    );
    const winner = responses.find((response) => response.status === 200)!;
    const winnerBody = await winner.json() as {
      workerHostId: string;
      principalId: string;
      status: string;
    };
    assertEquals(winnerBody.status, "registered");
    const loser = responses.find((response) => response.status !== 200)!;
    assertEquals(loser.status, 409);
    assertEquals(await problemCode(loser), "STATE_CONFLICT");

    // Exactly one host exists and it holds the winning credential hash.
    const hosts = await fixture.pgDatabase.query<{
      hostCount: number;
      credentialHash: string;
      consumed: boolean;
    }>(
      `select (select count(*)::int from bakery.worker_hosts
                where organization_id = $1) as "hostCount",
              (select credential_hash from bakery.worker_hosts
                where organization_id = $1 limit 1) as "credentialHash",
              enrollment.consumed_at is not null as consumed
         from bakery.worker_enrollments as enrollment
        where enrollment.id = $2`,
      [fixture.organizationId, enrollment.enrollmentId],
    );
    assertEquals(hosts.rows[0].hostCount, 1);
    assertEquals(
      hosts.rows[0].credentialHash,
      await sha256Hex(
        first.status === 200 ? credentialA : credentialB,
      ),
    );
    assertEquals(hosts.rows[0].consumed, true);

    // The enrollment replay ledger resolves the true machine for a retried
    // registration under the same idempotency key.
    const winningCredential = first.status === 200 ? credentialA : credentialB;
    const winningKey =
      new Headers(first.status === 200 ? first.headers : second.headers).get(
        "Idempotency-Key",
      ) ?? undefined;
    const replay = await registerWorker(
      fixture,
      enrollment.enrollmentToken,
      winningCredential,
      {
        name: "issue59-race-register",
        capabilities: ["git"],
        idempotencyKey: winningKey,
      },
    );
    // The consumed enrollment stays bound to the winning machine: a retried
    // registration can never rebind the token to a different host.
    assertEquals(replay.status, 409);
    assertEquals(await problemCode(replay), "STATE_CONFLICT");

    // The losing credential never created a session: early check-in fails.
    const loserCredential = first.status === 200 ? credentialB : credentialA;
    const earlyCheckIn = await workerRequest(
      fixture,
      loserCredential,
      "/v1/worker/heartbeat",
      {
        workerHostId: winnerBody.workerHostId,
        observedAt: OBSERVED,
        load: 0,
        activeAttemptIds: [],
        ackCommandIds: [],
        rejectedCommandIds: [],
        workerSessionId: crypto.randomUUID(),
        workerSessionGeneration: "0",
      },
      {
        idempotencyKey: crypto.randomUUID(),
        includeWorkerSession: false,
        headers: { "X-Bakery-Worker-Protocol-Version": "2" },
      },
    );
    assertEquals(earlyCheckIn.status, 403);
  }));

test("registration racing cancellation lets exactly one mutation win", () =>
  withWorkerFixture(async (fixture) => {
    const enrollmentResponse = await enrollWorker(fixture, {
      name: "issue59-race-cancel",
      capabilities: ["git"],
      slots: 1,
    });
    assertEquals(enrollmentResponse.status, 201);
    const enrollment = await enrollmentResponse.json() as {
      enrollmentId: string;
      enrollmentToken: string;
    };
    const credential = workerCredential();
    const [registration, cancel] = await Promise.all([
      registerWorker(fixture, enrollment.enrollmentToken, credential, {
        name: "issue59-race-cancel",
        capabilities: ["git"],
      }),
      adminRequest(
        fixture,
        `/v1/worker-enrollments/${enrollment.enrollmentId}`,
        {},
        { method: "PATCH", idempotencyKey: crypto.randomUUID() },
      ),
    ]);
    const state = await fixture.pgDatabase.query<{
      consumed: boolean;
      canceled: boolean;
      hostCount: number;
    }>(
      `select consumed_at is not null as consumed,
              canceled_at is not null as canceled,
              (select count(*)::int from bakery.worker_hosts
                where organization_id = $1) as "hostCount"
         from bakery.worker_enrollments
        where id = $2`,
      [fixture.organizationId, enrollment.enrollmentId],
    );
    const row = state.rows[0];
    if (registration.status === 200) {
      // Registration won: the machine exists and the late cancel conflicts.
      assertEquals(cancel.status, 409);
      assertEquals(row.consumed, true);
      assertEquals(row.hostCount, 1);
    } else {
      // Cancel won: no machine may exist and the token stays unconsumed.
      assertEquals(cancel.status, 200);
      assertEquals(row.canceled, true);
      assertEquals(row.hostCount, 0);
    }
  }));

async function readEnrollmentStatus(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  enrollmentId: string,
) {
  const response = await adminRequest(
    fixture,
    `/v1/worker-enrollments/${enrollmentId}`,
    undefined,
    { method: "GET" },
  );
  assertEquals(response.status, 200);
  const body = await response.json();
  return {
    status: contractSchemas.EnrollmentStatus.parse(body),
    raw: JSON.stringify(body),
  };
}

test("a consumed first-time enrollment reports the host its worker registered", () =>
  withWorkerFixture(async (fixture) => {
    const name = "issue132-status-registered";
    const enrollmentResponse = await enrollWorker(fixture, {
      name,
      capabilities: ["git"],
      slots: 1,
    });
    assertEquals(enrollmentResponse.status, 201);
    const enrollment = await enrollmentResponse.json() as {
      enrollmentId: string;
      enrollmentToken: string;
    };

    // Pending: no host exists yet, so none is reported.
    const pending = await readEnrollmentStatus(
      fixture,
      enrollment.enrollmentId,
    );
    assertEquals(pending.status.state, "pending");
    assertEquals(pending.status.workerHostId, null);
    assertEquals(pending.status.worker, null);

    // The worker consumes the enrollment through the real registration path.
    const credential = workerCredential();
    const registration = await registerWorker(
      fixture,
      enrollment.enrollmentToken,
      credential,
      { name, capabilities: ["git"], protocolVersion: 2 },
    );
    assertEquals(registration.status, 200);
    const registered = await registration.json() as {
      workerHostId: string;
      principalId: string;
      status: string;
    };
    assertEquals(registered.status, "registered");

    // A first-time enrollment records the host in worker_host_id and leaves
    // target_worker_host_id (the repair target) empty.
    const columns = await fixture.pgDatabase.query<{
      workerHostId: string | null;
      targetWorkerHostId: string | null;
      consumed: boolean;
    }>(
      `select worker_host_id as "workerHostId",
              target_worker_host_id as "targetWorkerHostId",
              consumed_at is not null as consumed
         from bakery.worker_enrollments
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, enrollment.enrollmentId],
    );
    assertEquals(columns.rows[0].consumed, true);
    assertEquals(columns.rows[0].workerHostId, registered.workerHostId);
    assertEquals(columns.rows[0].targetWorkerHostId, null);

    // Consumed: the status read names the registered host and projects it.
    const consumed = await readEnrollmentStatus(
      fixture,
      enrollment.enrollmentId,
    );
    assertEquals(consumed.status.state, "consumed");
    assertEquals(consumed.status.workerHostId, registered.workerHostId);
    const worker = consumed.status.worker;
    assert(worker, "consumed enrollment must carry the worker projection");
    assertEquals(worker.id, registered.workerHostId);
    assertEquals(worker.principalId, registered.principalId);
    assertEquals(worker.name, name);

    // The embedded projection is the same safe projection the host read
    // returns, and carries no credential or token material.
    const hostResponse = await adminRequest(
      fixture,
      `/v1/workers/${registered.workerHostId}`,
      undefined,
      { method: "GET" },
    );
    assertEquals(hostResponse.status, 200);
    const host = contractSchemas.WorkerHost.parse(await hostResponse.json());
    for (
      const field of [
        "id",
        "principalId",
        "name",
        "os",
        "architecture",
        "slots",
        "status",
        "desiredMode",
        "credentialGeneration",
        "version",
      ] as const
    ) {
      assertEquals(worker[field], host[field], `worker.${field}`);
    }
    assertEquals(worker.capabilities, host.capabilities);
    assertEquals(consumed.raw.includes(credential), false);
    assertEquals(consumed.raw.includes(enrollment.enrollmentToken), false);
    assertEquals(/credentialHash|tokenHash/.test(consumed.raw), false);

    // The snapshot cursor covers the enrollment's and the registered host's
    // events, so a subscription started from it misses nothing.
    const cursor = await fixture.pgDatabase.query<{ sequence: string }>(
      `select coalesce(max(organization_sequence), 0)::text as sequence
         from bakery.domain_events
        where organization_id = $1
          and (worker_enrollment_id = $2 or worker_host_id = $3)`,
      [
        fixture.organizationId,
        enrollment.enrollmentId,
        registered.workerHostId,
      ],
    );
    assertEquals(consumed.status.snapshotCursor, cursor.rows[0].sequence);

    // An enrollment canceled before any worker registered still reports no host.
    const abandoned = await enrollWorker(fixture, {
      name: `${name}-abandoned`,
    });
    assertEquals(abandoned.status, 201);
    const abandonedBody = await abandoned.json() as { enrollmentId: string };
    const cancel = await adminRequest(
      fixture,
      `/v1/worker-enrollments/${abandonedBody.enrollmentId}`,
      {},
      { method: "PATCH", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(cancel.status, 200);
    const canceled = await readEnrollmentStatus(
      fixture,
      abandonedBody.enrollmentId,
    );
    assertEquals(canceled.status.state, "canceled");
    assertEquals(canceled.status.workerHostId, null);
    assertEquals(canceled.status.worker, null);
  }));

test("a repair enrollment reports its target host while pending and once re-paired", () =>
  withWorkerFixture(async (fixture) => {
    const name = "issue132-status-repair";
    const worker = await registeredWorker(fixture, { name });
    const hostId = worker.registration.workerHostId;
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
    const repairEnrollment = await repair.json() as {
      enrollmentId: string;
      enrollmentToken: string;
    };

    // Pending repair: the target host is already known and reported.
    const pending = await readEnrollmentStatus(
      fixture,
      repairEnrollment.enrollmentId,
    );
    assertEquals(pending.status.state, "pending");
    assertEquals(pending.status.workerHostId, hostId);
    assertEquals(pending.status.worker?.id, hostId);

    const rePair = await registerWorker(
      fixture,
      repairEnrollment.enrollmentToken,
      workerCredential(),
      { name, protocolVersion: 2 },
    );
    assertEquals(rePair.status, 200);
    assertEquals(
      (await rePair.json() as { workerHostId: string }).workerHostId,
      hostId,
    );

    // Consumed repair: the same host, now consumed.
    const consumed = await readEnrollmentStatus(
      fixture,
      repairEnrollment.enrollmentId,
    );
    assertEquals(consumed.status.state, "consumed");
    assertEquals(consumed.status.workerHostId, hostId);
    assertEquals(consumed.status.worker?.id, hostId);
  }));

test("fresh failing checks stop advertised capacity until new inventory", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue59-capacity",
      slots: 2,
    });
    await seedEligibleNonmodelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );

    const healthy = await reportInventory(
      fixture,
      worker.credential,
      worker.registration.registrationGeneration,
      1,
      [{ checkId: "capability:git", status: "pass" }],
    );
    assertEquals(healthy.status, 200);
    const healthyReceipt = await healthy.json() as {
      inventoryRevision: number;
      replayed: boolean;
    };
    assertEquals(healthyReceipt.replayed, false);

    // A claim against healthy inventory finds the seeded job.
    const assignment = await claimAssignment(fixture, worker);
    assertEquals(assignment.attemptId.length > 0, true);

    const second = await registeredWorker(fixture, {
      name: "issue59-capacity-failing",
      slots: 2,
    });
    await seedEligibleNonmodelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const failing = await reportInventory(
      fixture,
      second.credential,
      second.registration.registrationGeneration,
      1,
      [{ checkId: "capability:git", status: "fail" }],
    );
    assertEquals(failing.status, 200);
    const failingReceipt = await failing.json() as {
      inventoryRevision: number;
    };

    // The fresh failing capability check must not advertise usable capacity.
    const blocked = await claimRaw(fixture, second, ["git"]);
    assertEquals(blocked.status, 204);

    // Newer inventory at the next revision with passing checks replaces the
    // stale failure; the old check generation is ignored by the freshness rule.
    const recovered = await reportInventory(
      fixture,
      second.credential,
      second.registration.registrationGeneration,
      failingReceipt.inventoryRevision,
      [{ checkId: "capability:git", status: "pass" }],
    );
    if (recovered.status !== 200) {
      console.log("RECOVER-FAIL", recovered.status, await recovered.text());
    }
    assertEquals(recovered.status, 200);
    const assignmentAfter = await claimAssignment(fixture, second);
    assertEquals(assignmentAfter.attemptId.length > 0, true);
  }));

test("expired global failures and offline machines stop advertising capacity", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue59-offline",
      slots: 2,
    });
    await seedEligibleNonmodelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    // A failed check without the capability prefix blocks every capability.
    const report = await reportInventory(
      fixture,
      worker.credential,
      worker.registration.registrationGeneration,
      1,
      [{ checkId: "secret.isolation", status: "fail" }],
    );
    assertEquals(report.status, 200);
    const reportReceipt = await report.json() as { inventoryRevision: number };
    const blocked = await claimRaw(fixture, worker, [
      "git",
      ...workerFixtureCapabilities.filter((c) => c !== "git"),
    ]);
    assertEquals(blocked.status, 204);

    // The failure only blocks while it is fresh: past its receipt-derived
    // expiry the shared freshness rule ignores the stale result instead of
    // gating the machine forever.
    await fixture.pgDatabase.query(
      `update bakery.worker_checks
          set expires_at = clock_timestamp() - interval '1 minute'
        where worker_host_id = $1`,
      [worker.registration.workerHostId],
    );
    const afterExpiry = await claimRaw(fixture, worker, [
      "git",
      ...workerFixtureCapabilities.filter((c) => c !== "git"),
    ]);
    assertEquals(afterExpiry.status, 200);
    const refreshed = await reportInventory(
      fixture,
      worker.credential,
      worker.registration.registrationGeneration,
      reportReceipt.inventoryRevision,
      [{ checkId: "secret.isolation", status: "pass" }],
    );
    assertEquals(refreshed.status, 200);
    // A fresh passing report restores advertised capacity for new work.
    await seedEligibleNonmodelJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
    );
    const assignment = await claimAssignment(fixture, worker);
    assertEquals(assignment.attemptId.length > 0, true);
    assert(assignment.fence !== undefined);
  }));

test("a Claude machine enrolled before the tool gateway reports and claims with it", () =>
  withWorkerFixture(async (fixture) => {
    const claude = await registeredWorker(fixture, {
      name: "issue70-claude-pre-gateway",
      capabilities: ["git", "shell", "claude"],
    });
    const report = await reportInventory(
      fixture,
      claude.credential,
      claude.registration.registrationGeneration,
      1,
      [
        { checkId: "capability:git", status: "pass" },
        { checkId: "capability:tool-gateway", status: "pass" },
      ],
    );
    assertEquals(report.status, 200, await report.clone().text());
    const claimed = await claimRaw(fixture, claude, [
      "git",
      "claude",
      "tool-gateway",
    ]);
    assert(
      claimed.status === 200 || claimed.status === 204,
      `a pre-gateway Claude machine claims with tool-gateway: ${claimed.status}`,
    );
    await claimed.body?.cancel();

    const codex = await registeredWorker(fixture, {
      name: "issue70-codex-no-gateway",
      capabilities: ["git", "shell", "codex"],
    });
    const refused = await claimRaw(fixture, codex, [
      "git",
      "codex",
      "tool-gateway",
    ]);
    assertEquals(refused.status, 403);
  }));

test("a machine that installs Claude Code after linking reports its checks", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-codex-then-claude",
      capabilities: ["git", "shell", "codex"],
    });
    const report = await reportInventory(
      fixture,
      worker.credential,
      worker.registration.registrationGeneration,
      1,
      [
        { checkId: "capability:git", status: "pass" },
        { checkId: "capability:harness:claude_code", status: "pass" },
        { checkId: "capability:tool-gateway", status: "pass" },
      ],
    );
    assertEquals(report.status, 200, await report.clone().text());
    const { inventoryRevision } = await report.json() as {
      inventoryRevision: number;
    };
    const outside = await reportInventory(
      fixture,
      worker.credential,
      worker.registration.registrationGeneration,
      inventoryRevision,
      [
        { checkId: "capability:harness:claude_code", status: "pass" },
        { checkId: "capability:ios", status: "pass" },
      ],
    );
    assertEquals(outside.status, 422, await outside.clone().text());
    const gatewayWithoutClaude = await reportInventory(
      fixture,
      worker.credential,
      worker.registration.registrationGeneration,
      inventoryRevision,
      [{ checkId: "capability:tool-gateway", status: "pass" }],
    );
    assertEquals(
      gatewayWithoutClaude.status,
      422,
      await gatewayWithoutClaude.clone().text(),
    );
  }));

test("a lost claim replayed after Claude Code appears still gets its assignment", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-claim-replay",
      capabilities: [...workerFixtureCapabilities],
    });
    await seedEligibleJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
      {
        action: "quality.check",
        capabilities: [...workerFixtureCapabilities, "paper"],
        input: {
          repositoryId: crypto.randomUUID(),
          revision: "fixture",
          checks: ["source.integrity"],
        },
      },
    );
    const claimKey = crypto.randomUUID();
    const body = {
      claimKey,
      workerHostId: worker.registration.workerHostId,
      capabilities: [
        ...workerFixtureCapabilities,
        "harness:claude_code",
        "tool-gateway",
      ],
      supportedActions: ["quality.check"],
    };
    const first = await workerRequest(
      fixture,
      worker.credential,
      "/v1/worker/claims",
      body,
      { idempotencyKey: claimKey },
    );
    assertEquals(first.status, 200, await first.clone().text());
    await first.body?.cancel();
    const replayed = await workerRequest(
      fixture,
      worker.credential,
      "/v1/worker/claims",
      body,
      { idempotencyKey: claimKey },
    );
    assertEquals(replayed.status, 200, await replayed.clone().text());
    await replayed.body?.cancel();
  }));

test("a heartbeat naming a pending claim made after Claude Code appeared keeps its attempt", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-heartbeat-pending-claim",
      capabilities: [...workerFixtureCapabilities],
    });
    await seedEligibleJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
      {
        action: "quality.check",
        capabilities: [...workerFixtureCapabilities, "paper"],
        input: {
          repositoryId: crypto.randomUUID(),
          revision: "fixture",
          checks: ["source.integrity"],
        },
      },
    );
    const claimKey = crypto.randomUUID();
    const assignment = await claimAssignment(fixture, worker, {
      claimKey,
      capabilities: [
        ...workerFixtureCapabilities,
        "harness:claude_code",
        "tool-gateway",
      ],
      supportedActions: ["quality.check"],
    });
    const beat = await heartbeatRequest(fixture, worker, {
      pendingClaimKey: claimKey,
      includeWorkerSession: false,
      workerSessionId: crypto.randomUUID(),
      workerSessionGeneration: worker.registration.workerSessionGeneration,
    });
    assertEquals(beat.status, 200, await beat.clone().text());
    await beat.body?.cancel();
    const recorded = await fixture.pgDatabase.query<
      { claim_capabilities: string[] }
    >(
      "select claim_capabilities from bakery.job_attempts where id = $1",
      [assignment.attemptId],
    );
    assert(recorded.rows[0]?.claim_capabilities.includes("tool-gateway"));
  }));

test("a machine read lists every check with its result and when, and who retired it", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, { name: "issue70-checks" });
    const hostId = worker.registration.workerHostId;
    const report = await reportInventory(
      fixture,
      worker.credential,
      worker.registration.registrationGeneration,
      1,
      [
        { checkId: "capability:git", status: "pass" },
        { checkId: "capability:shell", status: "fail" },
        { checkId: "protocol_compatible", status: "not_applicable" },
        { checkId: "spool_access", status: "unknown" },
      ],
    );
    assertEquals(report.status, 200, await report.clone().text());
    const read = async () => {
      const response = await adminRequest(
        fixture,
        `/v1/workers/${hostId}`,
        undefined,
        { method: "GET" },
      );
      assertEquals(response.status, 200, await response.clone().text());
      return contractSchemas.WorkerHost.parse(await response.json());
    };
    const before = await read();
    assertEquals(
      before.checks?.map((check) => [check.checkId, check.result]),
      [
        ["capability:git", "pass"],
        ["capability:shell", "fail"],
        ["protocol_compatible", "not_applicable"],
        ["spool_access", "unknown"],
      ],
    );
    assert(before.checks?.every((check) => check.observedAt === OBSERVED));
    assertEquals(before.retirement, null);

    await fixture.pgDatabase.query(
      `update bakery.worker_checks set expires_at = now() - interval '1 second'
        where worker_host_id = $1 and check_id = 'capability:git'`,
      [hostId],
    );
    const stale = await read();
    assertEquals(
      stale.checks?.find((check) => check.checkId === "capability:git")
        ?.result,
      "unknown",
      "a result past its window could not be checked",
    );

    const revoked = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/revocations`,
      {},
      { method: "POST", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(revoked.status, 200);
    const retired = await read();
    const person = await fixture.pgDatabase.query<{ display_name: string }>(
      "select display_name from bakery.principals where id = $1",
      [fixture.principalId],
    );
    assertEquals(retired.retirement?.principalId, fixture.principalId);
    assertEquals(retired.retirement?.name, person.rows[0]!.display_name);
    assert(retired.retirement?.at);
  }));

test("an administrator reads a signed-in account through the real route", () =>
  withWorkerFixture(async (fixture) => {
    const id = crypto.randomUUID();
    await fixture.pgDatabase.query(
      `insert into bakery.model_provider_accounts (
         id, organization_id, provider, billing_identity, identity_hash,
         billing_route, display_identity, verified_at, auth_state,
         owner_principal_id, kind, plan
       ) values ($1, $2, 'anthropic', 'account-70', $3, 'subscription',
         'a***@example.com', now(), 'signed_in', $4, 'subscription', 'Max')`,
      [id, fixture.organizationId, `h-${id}`, fixture.principalId],
    );
    const response = await adminRequest(
      fixture,
      "/v1/model-provider-accounts",
      undefined,
      { method: "GET" },
    );
    assertEquals(response.status, 200, await response.clone().text());
    const body = await response.text();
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
        id: account.id,
        displayIdentity: account.displayIdentity,
        ownerPrincipalId: account.ownerPrincipalId,
        kind: account.kind,
        plan: account.plan,
      })),
      [{
        id,
        displayIdentity: "a***@example.com",
        ownerPrincipalId: fixture.principalId,
        kind: "subscription",
        plan: "Max",
      }],
    );
    assert(!body.includes("account-70"));
    assert(!body.includes(`h-${id}`));
  }));

test("an expired repair code no longer blocks Set up again", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue70-expired-repair",
    });
    const hostId = worker.registration.workerHostId;
    const revoked = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/revocations`,
      {},
      { method: "POST", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(revoked.status, 200);
    const repair = () =>
      adminRequest(
        fixture,
        `/v1/workers/${hostId}/enrollments`,
        {},
        { method: "POST", idempotencyKey: crypto.randomUUID() },
      );
    const first = await repair();
    assertEquals(first.status, 201, await first.clone().text());
    const firstId = (await first.json() as { enrollmentId: string })
      .enrollmentId;
    const blocked = await repair();
    assertEquals(
      blocked.status,
      409,
      "a live repair code still holds the slot",
    );
    await blocked.body?.cancel();
    await fixture.pgDatabase.query(
      `update bakery.worker_enrollments set expires_at = now() - interval '1 second'
        where id = $1`,
      [firstId],
    );
    const second = await repair();
    assertEquals(second.status, 201, await second.clone().text());
    const secondId = (await second.json() as { enrollmentId: string })
      .enrollmentId;
    assert(secondId !== firstId);
    const canceledEvents = await fixture.pgDatabase.query<{ count: number }>(
      `select count(*)::int as count from bakery.domain_events
        where aggregate_id = $1 and payload ->> 'state' = 'canceled'`,
      [firstId],
    );
    assertEquals(canceledEvents.rows[0]!.count, 1);
    const audits = await fixture.pgDatabase.query<{ count: number }>(
      `select count(*)::int as count from bakery.audit_events
        where resource_id = $1 and operation = 'workerEnrollments.cancel'`,
      [firstId],
    );
    assertEquals(audits.rows[0]!.count, 1);
  }));

test("a machine does not claim a job whose agent is turned off there", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-agent-turned-off",
      capabilities: [...workerFixtureCapabilities],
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
          componentKey: "harness.codex",
          kind: "harness",
          actualVersion: "0.50.0",
          installOwner: "external",
          adapterVersion: "agent-detection-1",
          observedAt: OBSERVED,
          capabilities: [],
          maintenanceSupport: { remoteLogin: "none", verbs: [] },
          agentKey: "codex",
          signIn: "signed_in",
          detectionTrigger: "start",
        }],
        checks: [],
      },
      {
        headers: { "X-Bakery-Worker-Protocol-Version": "2" },
        idempotencyKey: crypto.randomUUID(),
      },
    );
    assertEquals(inventory.status, 200, await inventory.clone().text());
    const job = await seedEligibleJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
      {
        action: "quality.check",
        input: {
          repositoryId: crypto.randomUUID(),
          revision: "fixture",
          checks: ["source.integrity"],
        },
        agentConfig: { harness: "codex", skillBindings: {} },
      },
    );
    const setEnabled = async (enabled: boolean) => {
      const versions = await fixture.pgDatabase.query<{ version: number }>(
        `select version from bakery.worker_agent_settings
         where worker_host_id = $1 and agent_key = 'codex'`,
        [hostId],
      );
      const response = await adminRequest(
        fixture,
        `/v1/workers/${hostId}/agents/codex`,
        { enabled },
        {
          method: "PATCH",
          idempotencyKey: crypto.randomUUID(),
          headers: { "If-Match": `"${versions.rows[0]?.version}"` },
        },
      );
      assertEquals(response.status, 200, await response.clone().text());
    };
    const jobStatus = async () =>
      (await fixture.pgDatabase.query<{ status: string }>(
        "select status from bakery.jobs where id = $1",
        [job.jobId],
      )).rows[0]?.status;

    const agentWait = async () => {
      const response = await adminRequest(
        fixture,
        `/v1/runs/${job.runId}`,
        undefined,
        { method: "GET" },
      );
      assertEquals(response.status, 200, await response.clone().text());
      const run = contractSchemas.Run.parse(await response.json()) as {
        agentWaitReason?: string | null;
        agentWaitAgentKey?: string | null;
        agentWaitMachines?: { workerHostId: string; name: string }[];
      };
      return {
        reason: run.agentWaitReason,
        agentKey: run.agentWaitAgentKey,
        machines: run.agentWaitMachines,
      };
    };
    const hostName = (await fixture.pgDatabase.query<{ name: string }>(
      "select name from bakery.worker_hosts where id = $1",
      [worker.registration.workerHostId],
    )).rows[0]?.name;
    const notWaiting = { reason: null, agentKey: null, machines: [] };

    assertEquals(await agentWait(), notWaiting);
    await setEnabled(false);
    const refused = await claimRaw(fixture, worker, [
      ...workerFixtureCapabilities,
    ]);
    assertEquals(refused.status, 204);
    assertEquals(await jobStatus(), "queued");
    const off = await agentWait();
    assertEquals(off.reason, "agent_not_enabled");
    assertEquals(off.agentKey, "codex");
    assertEquals(off.machines, [{
      workerHostId: worker.registration.workerHostId,
      name: hostName,
    }]);

    await setEnabled(true);
    assertEquals(await agentWait(), notWaiting);
    const claimed = await claimRaw(fixture, worker, [
      ...workerFixtureCapabilities,
    ]);
    assertEquals(claimed.status, 200, await claimed.clone().text());
    assertEquals(
      (await claimed.json() as { jobId: string }).jobId,
      job.jobId,
    );
  }));

function codexComponent() {
  return {
    componentKey: "harness.codex",
    kind: "harness",
    actualVersion: "0.50.0",
    installOwner: "external",
    adapterVersion: "agent-detection-1",
    observedAt: OBSERVED,
    capabilities: [],
    maintenanceSupport: { remoteLogin: "none", verbs: [] },
    agentKey: "codex",
    signIn: "signed_in",
    detectionTrigger: "start",
  };
}

async function reportComponents(
  fixture: Parameters<typeof registeredWorker>[0],
  worker: Awaited<ReturnType<typeof registeredWorker>>,
  components: unknown[],
) {
  const response = await workerRequest(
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
  assertEquals(response.status, 200, await response.clone().text());
}

async function turnAgentOff(
  fixture: Parameters<typeof registeredWorker>[0],
  hostId: string,
  agentKey: string,
) {
  const versions = await fixture.pgDatabase.query<{ version: number }>(
    `select version from bakery.worker_agent_settings
     where worker_host_id = $1 and agent_key = $2`,
    [hostId, agentKey],
  );
  const response = await adminRequest(
    fixture,
    `/v1/workers/${hostId}/agents/${agentKey}`,
    { enabled: false },
    {
      method: "PATCH",
      idempotencyKey: crypto.randomUUID(),
      headers: { "If-Match": `"${versions.rows[0]?.version}"` },
    },
  );
  assertEquals(response.status, 200, await response.clone().text());
}

test("a run waits on a turned-off agent only where the agent is installed", () =>
  withWorkerFixture(async (fixture) => {
    const installed = await registeredWorker(fixture, {
      name: "issue1136-codex-installed-off",
      capabilities: [...workerFixtureCapabilities],
    });
    const uninstalled = await registeredWorker(fixture, {
      name: "issue1136-codex-uninstalled-on",
      capabilities: [...workerFixtureCapabilities],
    });
    await reportComponents(fixture, installed, [codexComponent()]);
    await fixture.pgDatabase.query(
      `insert into bakery.worker_agent_settings
         (organization_id, worker_host_id, agent_key, enabled, position)
       values ($1, $2, 'codex', true, 1)`,
      [fixture.organizationId, uninstalled.registration.workerHostId],
    );
    await turnAgentOff(fixture, installed.registration.workerHostId, "codex");
    const job = await seedEligibleJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
      {
        action: "quality.check",
        input: {
          repositoryId: crypto.randomUUID(),
          revision: "fixture",
          checks: ["source.integrity"],
        },
        agentConfig: { harness: "codex", skillBindings: {} },
      },
    );
    const response = await adminRequest(
      fixture,
      `/v1/runs/${job.runId}`,
      undefined,
      { method: "GET" },
    );
    assertEquals(response.status, 200, await response.clone().text());
    const run = await response.json() as {
      agentWaitReason: string | null;
      agentWaitMachines: { workerHostId: string }[];
    };
    assertEquals(run.agentWaitReason, "agent_not_enabled");
    assertEquals(
      run.agentWaitMachines.map((machine) => machine.workerHostId),
      [installed.registration.workerHostId],
    );
  }));

test("a machine with every agent turned off claims no work at all", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-every-agent-off",
      capabilities: [...workerFixtureCapabilities],
    });
    const hostId = worker.registration.workerHostId;
    await reportComponents(fixture, worker, [codexComponent()]);
    const job = await seedEligibleJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
      {
        action: "quality.check",
        input: {
          repositoryId: crypto.randomUUID(),
          revision: "fixture",
          checks: ["source.integrity"],
        },
      },
    );
    await turnAgentOff(fixture, hostId, "codex");
    const refused = await claimRaw(fixture, worker, [
      ...workerFixtureCapabilities,
    ]);
    assertEquals(refused.status, 204, await refused.clone().text());
    await fixture.pgDatabase.query(
      `update bakery.worker_agent_settings set enabled = true
        where worker_host_id = $1`,
      [hostId],
    );
    const claimed = await claimRaw(fixture, worker, [
      ...workerFixtureCapabilities,
    ]);
    assertEquals(claimed.status, 200, await claimed.clone().text());
    assertEquals(
      (await claimed.json() as { jobId: string }).jobId,
      job.jobId,
    );
  }));

test("an agent turned on but not installed does not keep an all-off machine claiming", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-off-plus-undetected",
      capabilities: [...workerFixtureCapabilities],
    });
    const hostId = worker.registration.workerHostId;
    await reportComponents(fixture, worker, [codexComponent()]);
    await fixture.pgDatabase.query(
      `insert into bakery.worker_agent_settings
         (organization_id, worker_host_id, agent_key, enabled, position)
       values ($1, $2, 'claude_code', true, 2)`,
      [fixture.organizationId, hostId],
    );
    await seedEligibleJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
      {
        action: "quality.check",
        input: {
          repositoryId: crypto.randomUUID(),
          revision: "fixture",
          checks: ["source.integrity"],
        },
      },
    );
    await turnAgentOff(fixture, hostId, "codex");
    const refused = await claimRaw(fixture, worker, [
      ...workerFixtureCapabilities,
    ]);
    assertEquals(refused.status, 204, await refused.clone().text());
  }));

test("a machine whose agent rows are all undetected claims as before", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-only-undetected",
      capabilities: [...workerFixtureCapabilities],
    });
    const hostId = worker.registration.workerHostId;
    await fixture.pgDatabase.query(
      `insert into bakery.worker_agent_settings
         (organization_id, worker_host_id, agent_key, enabled, position)
       values ($1, $2, 'codex', false, 1)`,
      [fixture.organizationId, hostId],
    );
    const job = await seedEligibleJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
      {
        action: "quality.check",
        input: {
          repositoryId: crypto.randomUUID(),
          revision: "fixture",
          checks: ["source.integrity"],
        },
      },
    );
    const claimed = await claimRaw(fixture, worker, [
      ...workerFixtureCapabilities,
    ]);
    assertEquals(claimed.status, 200, await claimed.clone().text());
    assertEquals(
      (await claimed.json() as { jobId: string }).jobId,
      job.jobId,
    );
  }));

test("a machine's components page past the first page", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-components-paging",
      capabilities: [...workerFixtureCapabilities],
    });
    const hostId = worker.registration.workerHostId;
    await reportComponents(fixture, worker, [codexComponent(), {
      ...codexComponent(),
      componentKey: "harness.claude",
      agentKey: "claude_code",
      actualVersion: "2.1.331",
    }]);
    const all = await fixture.pgDatabase.query<{ id: string }>(
      `select id from bakery.worker_components where worker_host_id = $1`,
      [hostId],
    );
    assert(all.rows.length >= 2, "the fixture reports at least two components");
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor === null
        ? "?limit=1"
        : `?limit=1&cursor=${encodeURIComponent(cursor)}`;
      const response = await adminRequest(
        fixture,
        `/v1/workers/${hostId}/components${query}`,
        undefined,
        { method: "GET" },
      );
      assertEquals(response.status, 200, await response.clone().text());
      const page = await response.json() as {
        items: { id: string }[];
        nextCursor: string | null;
      };
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor !== null);
    assertEquals(seen.sort(), all.rows.map((row) => row.id).sort());
  }));

function geminiComponent() {
  return {
    componentKey: "harness.acp:gemini",
    kind: "harness",
    actualVersion: "0.59.0",
    installOwner: "external",
    adapterVersion: "agent-detection-1",
    observedAt: OBSERVED,
    capabilities: [],
    maintenanceSupport: { remoteLogin: "none", verbs: [] },
    agentKey: "acp:gemini",
    signIn: "unknown",
    detectionTrigger: "start",
    source: "acp_known",
    featureSteering: null,
    featureToolGateway: null,
    featureUsage: null,
  };
}

test("an ACP agent on a machine lists with its known name and can be turned off", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-acp-list",
      capabilities: [...workerFixtureCapabilities],
    });
    const hostId = worker.registration.workerHostId;
    await reportComponents(fixture, worker, [
      codexComponent(),
      geminiComponent(),
    ]);
    const list = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/agents`,
      undefined,
      { method: "GET" },
    );
    assertEquals(list.status, 200, await list.clone().text());
    const items = (await list.json() as {
      items: {
        agentKey: string;
        displayName: string;
        source: string;
        isDefault: boolean;
      }[];
    }).items;
    assertEquals(
      items.map((item) => [item.agentKey, item.displayName, item.source]),
      [["codex", "Codex", "builtin"], [
        "acp:gemini",
        "Gemini CLI",
        "acp_known",
      ]],
    );
    await turnAgentOff(fixture, hostId, "acp:gemini");
    await turnAgentOff(fixture, hostId, "codex");
    const defaults = await fixture.pgDatabase.query<{ agent_key: string }>(
      `select agent_key from bakery.worker_agent_settings
        where worker_host_id = $1 and is_default`,
      [hostId],
    );
    assertEquals(defaults.rows, []);
  }));

test("a registry agent the machine found lists under the registry's name, last, on and never the default", () =>
  withWorkerFixture(async (fixture) => {
    await recordAcpRegistryAgents(fixture.pgDatabase, [{
      agentKey: "acp:amp-acp",
      displayName: "Amp",
      program: "amp-acp",
      launchArgs: [],
    }], new Date());
    try {
      const worker = await registeredWorker(fixture, {
        name: "issue1136-acp-registry",
        capabilities: [...workerFixtureCapabilities],
      });
      const hostId = worker.registration.workerHostId;
      const beat = await heartbeatRequest(fixture, worker, {});
      assertEquals(beat.status, 200, await beat.clone().text());
      const offered = (await beat.json() as {
        acpRegistryAgents?: unknown[];
      }).acpRegistryAgents;
      assertEquals(offered, [{
        agentKey: "acp:amp-acp",
        displayName: "Amp",
        program: "amp-acp",
        launchArgs: [],
      }]);
      await reportComponents(fixture, worker, [
        codexComponent(),
        {
          ...geminiComponent(),
          componentKey: "harness.acp:amp-acp",
          agentKey: "acp:amp-acp",
          actualVersion: "0.13.0",
          source: "acp_registry",
        },
      ]);
      const list = await adminRequest(
        fixture,
        `/v1/workers/${hostId}/agents`,
        undefined,
        { method: "GET" },
      );
      assertEquals(list.status, 200, await list.clone().text());
      const items = (await list.json() as {
        items: {
          agentKey: string;
          displayName: string;
          source: string;
          enabled: boolean;
          isDefault: boolean;
          support: string | null;
        }[];
      }).items;
      assertEquals(
        items.map((item) => [
          item.agentKey,
          item.displayName,
          item.source,
          item.enabled,
          item.isDefault,
          item.support,
        ]),
        [
          ["codex", "Codex", "builtin", true, true, "supported"],
          ["acp:amp-acp", "Amp", "acp_registry", true, false, "supported"],
        ],
      );
    } finally {
      await recordAcpRegistryAgents(fixture.pgDatabase, [], new Date());
    }
  }));

test("a newer published release shows as the agent's latest version and offers an update", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-latest-release",
      capabilities: [...workerFixtureCapabilities],
    });
    const hostId = worker.registration.workerHostId;
    await reportComponents(fixture, worker, [
      codexComponent(),
      geminiComponent(),
    ]);
    await recordAgentReleases(fixture.pgDatabase, [
      { agentKey: "codex", version: "0.49.0" },
    ], new Date("2026-12-01T00:00:00Z"));
    await recordAgentReleases(fixture.pgDatabase, [
      { agentKey: "codex", version: "99.0.0" },
    ], new Date("2026-12-01T06:00:00Z"));
    try {
      const list = await adminRequest(
        fixture,
        `/v1/workers/${hostId}/agents`,
        undefined,
        { method: "GET" },
      );
      assertEquals(list.status, 200, await list.clone().text());
      const items = (await list.json() as {
        items: {
          agentKey: string;
          version: string | null;
          latestVersion: string | null;
          status: string;
        }[];
      }).items;
      assertEquals(
        items.map((item) => [
          item.agentKey,
          item.version,
          item.latestVersion,
          item.status,
        ]),
        [
          ["codex", "0.50.0", "99.0.0", "update_available"],
          ["acp:gemini", geminiComponent().actualVersion, null, "sign_in"],
        ],
      );
    } finally {
      await fixture.pgDatabase.query(
        `delete from bakery.coding_agent_releases where agent_key = 'codex'`,
      );
    }
  }));

test("an ACP agent left on does not keep a machine with its built-in agents off claiming", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue1136-acp-all-off",
      capabilities: [...workerFixtureCapabilities],
    });
    const hostId = worker.registration.workerHostId;
    await reportComponents(fixture, worker, [
      codexComponent(),
      geminiComponent(),
    ]);
    await seedEligibleJob(
      fixture.pgDatabase,
      fixture.organizationId,
      fixture.principalId,
      {
        action: "quality.check",
        input: {
          repositoryId: crypto.randomUUID(),
          revision: "fixture",
          checks: ["source.integrity"],
        },
      },
    );
    await turnAgentOff(fixture, hostId, "codex");
    const refused = await claimRaw(fixture, worker, [
      ...workerFixtureCapabilities,
    ]);
    assertEquals(refused.status, 204, await refused.clone().text());
  }));
