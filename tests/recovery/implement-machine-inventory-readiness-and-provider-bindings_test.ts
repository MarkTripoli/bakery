// Machine readiness recovery suite: replay ledgers make retried enrollment mutations,
// inventory reports and provider auth reports idempotent; re-pairing
// invalidates the old host generation; terminal-only fallback stays explicit.
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  adminRequest,
  enrollWorker,
  problemCode,
  registeredWorker,
  registerWorker,
  workerCredential,
  workerFixtureCapabilities,
  workerRequest,
  type WorkerScope,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { withMember } from "../helpers/provider-sign-ins.ts";
import { browserStartBody } from "../helpers/browser-sign-in.ts";
import { sweepExecutionRetention } from "../../apps/server/src/modules/execution/coordination.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import {
  cancelSignIn,
  claimCode,
  CLEARED_RELAY,
  readSignIn,
  relayColumns,
  reportClaudeLink,
  reportSignIn,
  sealedCode,
  sendCode,
  type SignInMachine,
  signInMachine,
  startRemoteSignIn,
} from "../helpers/remote-sign-in.ts";
import { writeFile } from "node:fs/promises";
import { fakeSignInLogin } from "../helpers/fake-sign-in-login.ts";
import {
  endedSignIn,
  machineWorker,
  NO_SCRIPT,
  processAlive,
  processGone,
  shownLink,
} from "../helpers/sign-in-acceptance.ts";

const OBSERVED = "2026-09-20T00:00:00.000Z";
const PROTOCOL = { "X-Bakery-Worker-Protocol-Version": "2" };

async function waitingWithCode(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  machine: SignInMachine,
  scope?: WorkerScope,
) {
  const signIn = await startRemoteSignIn(fixture, machine, scope);
  const worker = await reportClaudeLink(fixture, machine, signIn.authAttemptId);
  const sent = await sendCode(
    fixture,
    machine,
    signIn.authAttemptId,
    await sealedCode(signIn.binding, worker.publicKey, "made-up-code-3310"),
    scope,
  );
  assertEquals(sent.status, 200, await sent.clone().text());
  await sent.body?.cancel();
  return signIn.authAttemptId;
}

async function expire(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  authAttemptId: string,
) {
  await fixture.pgDatabase.query(
    `update bakery.worker_provider_auth_attempts
        set expires_at = clock_timestamp() - interval '1 second'
      where id = $1`,
    [authAttemptId],
  );
}

async function reasonOf(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  machine: SignInMachine,
  authAttemptId: string,
) {
  const read = await readSignIn(fixture, machine, authAttemptId);
  const body = await read.json() as { state: string; reason?: string };
  return [body.state, body.reason];
}

async function loginUnderWay(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  name: string,
) {
  const machine = await signInMachine(fixture, name);
  const fake = await fakeSignInLogin("claude_code", {
    spawnSessionChild: true,
  });
  await writeFile(fake.credential, "earlier-login");
  const signInOn = async () => {
    const signIn = await startRemoteSignIn(fixture, machine);
    await shownLink(fixture, machine, signIn.authAttemptId);
    const pids = [await fake.loginPid(), await fake.sessionChildPid()];
    for (const pid of pids) assert(await processAlive(pid));
    return { authAttemptId: signIn.authAttemptId, pids };
  };
  const assertStopped = async (pids: number[]) => {
    for (const pid of pids) await processGone(pid);
    assertEquals(await fake.credentialText(), "earlier-login");
  };
  return { machine, fake, signInOn, assertStopped };
}

test("cancel leaves no login process and the earlier login unchanged", {
  skip: NO_SCRIPT,
}, () =>
  withWorkerFixture(async (fixture) => {
    const run = await loginUnderWay(fixture, "issue2429-rec-cancel");
    const worker = machineWorker(fixture, run.machine, run.fake);
    try {
      worker.start();
      const { authAttemptId, pids } = await run.signInOn();
      const canceled = await cancelSignIn(fixture, run.machine, authAttemptId);
      assertEquals(canceled.status, 200);
      await canceled.body?.cancel();
      await run.assertStopped(pids);
    } finally {
      await worker.stop();
      await run.fake.remove();
    }
  }));

test("a stopped worker ends its login and the next one serves a new sign-in", {
  skip: NO_SCRIPT,
}, () =>
  withWorkerFixture(async (fixture) => {
    const run = await loginUnderWay(fixture, "issue2429-rec-stop");
    const first = machineWorker(fixture, run.machine, run.fake);
    const next = machineWorker(fixture, run.machine, run.fake);
    try {
      first.start();
      const stopped = await run.signInOn();
      await first.stop();
      await run.assertStopped(stopped.pids);
      assertEquals(
        await reasonOf(fixture, run.machine, stopped.authAttemptId),
        ["failed", "worker_stopped"],
      );
      next.start();
      const again = await run.signInOn();
      await next.stop();
      await run.assertStopped(again.pids);
    } finally {
      await first.stop();
      await next.stop();
      await run.fake.remove();
    }
  }));

test("a restarted worker stops the login its crashed predecessor left", {
  skip: NO_SCRIPT,
}, () =>
  withWorkerFixture(async (fixture) => {
    const run = await loginUnderWay(fixture, "issue2429-rec-crash");
    const crashed = machineWorker(fixture, run.machine, run.fake);
    const restarted = machineWorker(fixture, run.machine, run.fake);
    try {
      crashed.start();
      const left = await run.signInOn();
      crashed.disconnect();
      restarted.start();
      await run.assertStopped(left.pids);
      assertEquals(
        await endedSignIn(fixture, run.machine, left.authAttemptId),
        ["failed", "worker_stopped"],
      );
    } finally {
      await crashed.stop();
      await restarted.stop();
      await run.fake.remove();
    }
  }));

test("a lost connection stops the login and reports why once it is back", {
  skip: NO_SCRIPT,
}, () =>
  withWorkerFixture(async (fixture) => {
    const run = await loginUnderWay(fixture, "issue2429-rec-lost");
    const worker = machineWorker(fixture, run.machine, run.fake, {
      lostConnectionMs: 3_000,
    });
    try {
      worker.start();
      const lost = await run.signInOn();
      worker.disconnect();
      await run.assertStopped(lost.pids);
      worker.reconnect();
      assertEquals(
        await endedSignIn(fixture, run.machine, lost.authAttemptId),
        ["failed", "worker_stopped"],
      );
    } finally {
      await worker.stop();
      await run.fake.remove();
    }
  }));

test("every way a remote sign-in ends removes the relayed data and allows another", () =>
  withWorkerFixture(async (fixture) => {
    const machine = await signInMachine(fixture, "issue2429-rec-endings");

    const refused = await waitingWithCode(fixture, machine);
    const report = await reportSignIn(fixture, machine, refused, {
      phase: "failed_with_reason",
      reason: "code_refused",
    });
    assertEquals(report.status, 200, await report.clone().text());
    assertEquals(await reasonOf(fixture, machine, refused), [
      "failed",
      "code_refused",
    ]);
    assertEquals(await relayColumns(fixture, refused), CLEARED_RELAY);

    const readExpired = await waitingWithCode(fixture, machine);
    await expire(fixture, readExpired);
    assertEquals((await claimCode(fixture, machine, readExpired)).status, 409);
    assertEquals(await reasonOf(fixture, machine, readExpired), [
      "expired",
      "expired",
    ]);
    assertEquals(await relayColumns(fixture, readExpired), CLEARED_RELAY);
    const late = await reportSignIn(fixture, machine, readExpired, {
      phase: "failed_with_reason",
      reason: "expired",
    });
    assertEquals(late.status, 200, await late.clone().text());

    const swept = await waitingWithCode(fixture, machine);
    await expire(fixture, swept);
    await withPgTransaction(
      fixture.runtimePgDatabase,
      (transaction) => sweepExecutionRetention(transaction),
    );
    assertEquals(await relayColumns(fixture, swept), CLEARED_RELAY);

    const replaced = await waitingWithCode(fixture, machine);
    await expire(fixture, replaced);
    const canceled = await waitingWithCode(fixture, machine);
    assertEquals(await relayColumns(fixture, replaced), CLEARED_RELAY);
    assertEquals(
      (await cancelSignIn(fixture, machine, canceled)).status,
      200,
    );
    assertEquals(await relayColumns(fixture, canceled), CLEARED_RELAY);
    assertEquals((await claimCode(fixture, machine, canceled)).status, 409);

    const signedOut = await waitingWithCode(fixture, machine);
    const turnedOff = await adminRequest(
      fixture,
      `/v1/workers/${machine.hostId}/provider-bindings/${machine.bindingId}/turn-offs`,
      {},
      { idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(turnedOff.status, 200, await turnedOff.clone().text());
    assertEquals(await relayColumns(fixture, signedOut), CLEARED_RELAY);
  }));

async function storedRelayValues(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  authAttemptId: string,
) {
  const columns = await relayColumns(fixture, authAttemptId);
  return Object.values(columns).filter((value) => value !== null).length;
}

test("a failure report and another person's sign-in remove the relayed data", () =>
  withWorkerFixture((fixture) =>
    withMember(fixture, "Issue2429Other", "admin", async (other) => {
      const machine = await signInMachine(fixture, "issue2429-rec-superseded");

      const theirs = await waitingWithCode(fixture, machine, other);
      assertEquals(await storedRelayValues(fixture, theirs), 4);
      const mine = await waitingWithCode(fixture, machine);
      assertEquals(await relayColumns(fixture, theirs), CLEARED_RELAY);

      assertEquals(await storedRelayValues(fixture, mine), 4);
      const failed = await reportSignIn(fixture, machine, mine, {
        phase: "failure",
      });
      assertEquals(failed.status, 200, await failed.clone().text());
      assertEquals(await relayColumns(fixture, mine), CLEARED_RELAY);
    })
  ));

test("a sign-in refused for another person's account removes the relayed data", () =>
  withWorkerFixture((fixture) =>
    withMember(fixture, "Issue2429Owner", "admin", async (other) => {
      const theirs = await signInMachine(fixture, "issue2429-rec-owner");
      const completion = {
        phase: "completion",
        result: {
          billingIdentity: "acct_issue2429_theirs",
          displayIdentity: "Theirs",
        },
      };
      const owned = await waitingWithCode(fixture, theirs, other);
      const signedIn = await reportSignIn(fixture, theirs, owned, completion);
      assertEquals(signedIn.status, 200, await signedIn.clone().text());

      const completing = await signInMachine(
        fixture,
        "issue2429-rec-completing",
      );
      const refused = await waitingWithCode(fixture, completing);
      assertEquals(await storedRelayValues(fixture, refused), 4);
      const takeover = await reportSignIn(
        fixture,
        completing,
        refused,
        completion,
      );
      assertEquals(takeover.status, 403, await takeover.clone().text());
      assertEquals(await relayColumns(fixture, refused), CLEARED_RELAY);

      const remote = await signInMachine(fixture, "issue2429-rec-signed-in");
      const reported = await waitingWithCode(fixture, remote);
      await fixture.pgDatabase.query(
        `update bakery.worker_provider_bindings
            set model_provider_account_id = (
              select model_provider_account_id
                from bakery.worker_provider_bindings where id = $2
            )
          where id = $1`,
        [remote.bindingId, theirs.bindingId],
      );
      assertEquals(await storedRelayValues(fixture, reported), 4);
      const claimed = await reportSignIn(fixture, remote, reported, {
        phase: "signed_in",
      });
      assertEquals(claimed.status, 403, await claimed.clone().text());
      assertEquals(await relayColumns(fixture, reported), CLEARED_RELAY);
    })
  ));

test("a replayed link report is answered once and a changed one is refused", () =>
  withWorkerFixture(async (fixture) => {
    const machine = await signInMachine(fixture, "issue2429-rec-replay");
    const signIn = await startRemoteSignIn(fixture, machine);
    const reportId = crypto.randomUUID();
    const body = {
      reportId,
      phase: "link_ready",
      link: "https://claude.ai/oauth/authorize?state=first",
      codeNeeded: false,
    };
    const first = await reportSignIn(
      fixture,
      machine,
      signIn.authAttemptId,
      body,
    );
    assertEquals(first.status, 200, await first.clone().text());
    const replay = await reportSignIn(
      fixture,
      machine,
      signIn.authAttemptId,
      body,
    );
    assertEquals(replay.status, 200, await replay.clone().text());
    const changed = await reportSignIn(
      fixture,
      machine,
      signIn.authAttemptId,
      { ...body, link: "https://claude.ai/oauth/authorize?state=second" },
    );
    assertEquals(changed.status, 422);
  }));

function inventoryBody(
  hostGeneration: number,
  expectedInventoryRevision: number,
  reportId: string,
  remoteLogin = "none",
) {
  return {
    reportId,
    hostGeneration,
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
    checks: [{
      checkId: "capability:git",
      checkVersion: "1",
      status: "pass",
      observedAt: OBSERVED,
    }],
  };
}

async function reportInventory(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  credential: string,
  hostGeneration: number,
  expectedInventoryRevision: number,
  reportId = crypto.randomUUID(),
  remoteLogin = "none",
) {
  return await workerRequest(
    fixture,
    credential,
    "/v1/worker/inventory",
    inventoryBody(
      hostGeneration,
      expectedInventoryRevision,
      reportId,
      remoteLogin,
    ),
    { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
  );
}

test("inventory report replays return the original receipt without mutating state", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue59-rec-inventory",
    });
    const reportId = crypto.randomUUID();
    const first = await reportInventory(
      fixture,
      worker.credential,
      worker.registration.registrationGeneration,
      1,
      reportId,
    );
    assertEquals(first.status, 200);
    const firstReceipt = await first.json() as {
      inventoryRevision: number;
      replayed: boolean;
    };
    assertEquals(firstReceipt.replayed, false);
    assertEquals(first.headers.get("Idempotent-Replayed"), null);

    const retry = await reportInventory(
      fixture,
      worker.credential,
      worker.registration.registrationGeneration,
      1,
      reportId,
    );
    assertEquals(retry.status, 200);
    assertEquals(retry.headers.get("Idempotent-Replayed"), "true");
    const retryReceipt = await retry.json() as {
      inventoryRevision: number;
      replayed: boolean;
    };
    // The replay marker lives on the response envelope; the stored receipt
    // body is returned verbatim.
    assertEquals(retryReceipt.replayed, false);
    assertEquals(
      retryReceipt.inventoryRevision,
      firstReceipt.inventoryRevision,
    );
  }));

test("enrollment mutation replays return the stored response", () =>
  withWorkerFixture(async (fixture) => {
    const enrollmentResponse = await enrollWorker(fixture, {
      name: "issue59-rec-enrollment",
      capabilities: ["git"],
    });
    assertEquals(enrollmentResponse.status, 201);
    const enrollment = await enrollmentResponse.json() as {
      enrollmentId: string;
    };
    const cancelKey = crypto.randomUUID();
    const cancel = await adminRequest(
      fixture,
      `/v1/worker-enrollments/${enrollment.enrollmentId}`,
      {},
      { method: "PATCH", idempotencyKey: cancelKey },
    );
    assertEquals(cancel.status, 200);
    const cancelBody = await cancel.json() as { state: string };
    assertEquals(cancelBody.state, "canceled");

    const cancelReplay = await adminRequest(
      fixture,
      `/v1/worker-enrollments/${enrollment.enrollmentId}`,
      {},
      { method: "PATCH", idempotencyKey: cancelKey },
    );
    assertEquals(cancelReplay.status, 200);
    assertEquals(cancelReplay.headers.get("Idempotent-Replayed"), "true");

    // Replacement under one key always resolves to the same successor.
    const pendingResponse = await enrollWorker(fixture, {
      name: "issue59-rec-enrollment",
      capabilities: ["git"],
    });
    assertEquals(pendingResponse.status, 201);
    const pending = await pendingResponse.json() as {
      enrollmentId: string;
    };
    const replaceKey = crypto.randomUUID();
    const replace = await adminRequest(
      fixture,
      `/v1/worker-enrollments/${pending.enrollmentId}/replacements`,
      {},
      { method: "POST", idempotencyKey: replaceKey },
    );
    assertEquals(replace.status, 201);
    const replaceBody = await replace.json() as { enrollmentId: string };
    const replaceReplay = await adminRequest(
      fixture,
      `/v1/worker-enrollments/${pending.enrollmentId}/replacements`,
      {},
      { method: "POST", idempotencyKey: replaceKey },
    );
    assertEquals(replaceReplay.status, 201);
    assertEquals(replaceReplay.headers.get("Idempotent-Replayed"), "true");
    const replaceReplayBody = await replaceReplay.json() as {
      enrollmentId: string;
    };
    assertEquals(replaceReplayBody.enrollmentId, replaceBody.enrollmentId);
    // A superseded (replaced) predecessor cannot be replaced again.
    const superseded = await adminRequest(
      fixture,
      `/v1/worker-enrollments/${pending.enrollmentId}/replacements`,
      {},
      { method: "POST", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(superseded.status, 409);
    assertEquals(await problemCode(superseded), "STATE_CONFLICT");
  }));

test("provider auth report replays re-deliver the active challenge and store no nonce", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue59-rec-auth",
    });
    const inventory = await reportInventory(
      fixture,
      worker.credential,
      worker.registration.registrationGeneration,
      1,
      crypto.randomUUID(),
      "device",
    );
    assertEquals(inventory.status, 200);
    const binding = await adminRequest(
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
    assertEquals(binding.status, 201);
    const bindingBody = await binding.json() as { id: string };
    const attempt = await adminRequest(
      fixture,
      `/v1/workers/${worker.registration.workerHostId}/provider-bindings/${bindingBody.id}/auth-attempts`,
      await browserStartBody(fixture, worker.registration.workerHostId),
      { method: "POST", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(attempt.status, 201);
    const attemptBody = await attempt.json() as { authAttemptId: string };

    const reportId = crypto.randomUUID();
    const first = await workerRequest(
      fixture,
      worker.credential,
      `/v1/worker/provider-auth-attempts/${attemptBody.authAttemptId}/reports`,
      { reportId, phase: "challenge_requested" },
      { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(first.status, 200);
    const firstBody = await first.json() as {
      challenge: { nonce: string; issuedAt: string };
    };
    const replay = await workerRequest(
      fixture,
      worker.credential,
      `/v1/worker/provider-auth-attempts/${attemptBody.authAttemptId}/reports`,
      { reportId, phase: "challenge_requested" },
      { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(replay.status, 200);
    const replayBody = await replay.json() as {
      challenge: { nonce: string } | null;
    };
    // The attempt is still active, so the retry re-delivers the SAME nonce
    // from the attempt's encrypted protected_state.
    assert(replayBody.challenge !== null);
    assertEquals(replayBody.challenge.nonce, firstBody.challenge.nonce);
    // The report ledger stores the challenge response WITHOUT the raw nonce
    // (only the attempt's encrypted protected_state holds it), keyed by the
    // report id, so a retried report can never mint a second binding
    // identity out of the same attempt.
    const ledger = await fixture.pgDatabase.query<{ response: unknown }>(
      `select response from bakery.worker_provider_auth_reports
        where worker_provider_auth_attempt_id = $1 and report_id = $2`,
      [attemptBody.authAttemptId, reportId],
    );
    assertEquals(ledger.rows.length, 1);
    const ledgerResponse = ledger.rows[0].response as {
      challenge: { nonce: string } | null;
    };
    assertEquals(ledgerResponse.challenge ?? null, null);
  }));

test("unchanged inventory reports neither bump revisions nor emit events", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue59-rec-noop",
    });
    const body = inventoryBody(
      worker.registration.registrationGeneration,
      1,
      crypto.randomUUID(),
    );
    const first = await workerRequest(
      fixture,
      worker.credential,
      "/v1/worker/inventory",
      body,
      { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(first.status, 200);
    const firstReceipt = await first.json() as {
      inventoryRevision: number;
      readinessRevision: number;
    };
    // The first report changes the host from an empty inventory, so both
    // revisions move once.
    assertEquals(firstReceipt.inventoryRevision, 2);
    assertEquals(firstReceipt.readinessRevision, 2);

    // An identical re-report (new report id) is a no-op: the canonical
    // fingerprint matches, so the inventory revision holds and no
    // inventory_changed event is minted; only the check freshness refreshes.
    const identical = await workerRequest(
      fixture,
      worker.credential,
      "/v1/worker/inventory",
      inventoryBody(
        worker.registration.registrationGeneration,
        firstReceipt.inventoryRevision,
        crypto.randomUUID(),
      ),
      { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(identical.status, 200);
    const identicalReceipt = await identical.json() as {
      inventoryRevision: number;
      readinessRevision: number;
    };
    assertEquals(
      identicalReceipt.inventoryRevision,
      firstReceipt.inventoryRevision,
    );
    assertEquals(
      identicalReceipt.readinessRevision,
      firstReceipt.readinessRevision + 1,
    );

    // A fully empty report with the same components changes nothing at all.
    const noop = await workerRequest(
      fixture,
      worker.credential,
      "/v1/worker/inventory",
      {
        reportId: crypto.randomUUID(),
        hostGeneration: worker.registration.registrationGeneration,
        expectedInventoryRevision: identicalReceipt.inventoryRevision,
        components: body.components,
        checks: [],
      },
      { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(noop.status, 200);
    const noopReceipt = await noop.json() as {
      inventoryRevision: number;
      readinessRevision: number;
    };
    assertEquals(
      noopReceipt.inventoryRevision,
      identicalReceipt.inventoryRevision,
    );
    assertEquals(
      noopReceipt.readinessRevision,
      identicalReceipt.readinessRevision,
    );
    const events = await fixture.pgDatabase.query<{ count: string }>(
      `select count(*) as count from bakery.domain_events
        where worker_host_id = $1
          and event_type = 'worker.inventory_changed'`,
      [worker.registration.workerHostId],
    );
    assertEquals(events.rows[0].count, "1");
  }));

test("challenge replay after a terminal state returns the attempt without a nonce", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue59-rec-terminal-replay",
    });
    const inventory = await reportInventory(
      fixture,
      worker.credential,
      worker.registration.registrationGeneration,
      1,
      crypto.randomUUID(),
      "device",
    );
    assertEquals(inventory.status, 200);
    const binding = await adminRequest(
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
    assertEquals(binding.status, 201);
    const bindingBody = await binding.json() as { id: string };
    const attempt = await adminRequest(
      fixture,
      `/v1/workers/${worker.registration.workerHostId}/provider-bindings/${bindingBody.id}/auth-attempts`,
      await browserStartBody(fixture, worker.registration.workerHostId),
      { method: "POST", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(attempt.status, 201);
    const attemptBody = await attempt.json() as { authAttemptId: string };

    const reportId = crypto.randomUUID();
    const first = await workerRequest(
      fixture,
      worker.credential,
      `/v1/worker/provider-auth-attempts/${attemptBody.authAttemptId}/reports`,
      { reportId, phase: "challenge_requested" },
      { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(first.status, 200);
    const firstBody = await first.json() as {
      challenge: { nonce: string };
    };
    const nonce = firstBody.challenge.nonce;

    const completion = await workerRequest(
      fixture,
      worker.credential,
      `/v1/worker/provider-auth-attempts/${attemptBody.authAttemptId}/reports`,
      {
        reportId: crypto.randomUUID(),
        phase: "completion",
        result: {
          billingIdentity: "acct_terminal_replay",
          displayIdentity: "Terminal Replay",
        },
      },
      { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(completion.status, 200);

    // Replaying the challenge report once the attempt has completed must
    // never re-deliver (or keep, in plaintext) the nonce.
    const replay = await workerRequest(
      fixture,
      worker.credential,
      `/v1/worker/provider-auth-attempts/${attemptBody.authAttemptId}/reports`,
      { reportId, phase: "challenge_requested" },
      { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(replay.status, 200);
    const replayBody = await replay.json() as {
      state: string;
      challenge: { nonce: string } | null;
    };
    assertEquals(replayBody.state, "completed");
    assertEquals(replayBody.challenge ?? null, null);
    assert(!JSON.stringify(replayBody).includes(nonce));
  }));

test("repair enrollment replays the original outcome for a retried key", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue59-rec-repair-retry",
    });
    const hostId = worker.registration.workerHostId;
    const revoked = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/revocations`,
      {},
      { method: "POST", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(revoked.status, 200);

    const repairKey = crypto.randomUUID();
    const repair = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/enrollments`,
      {},
      { method: "POST", idempotencyKey: repairKey },
    );
    assertEquals(repair.status, 201);
    const repairBody = await repair.json() as { enrollmentId: string };

    // The retry with the same key replays the original enrollment instead of
    // hitting the pending-repair unique index.
    const retry = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/enrollments`,
      {},
      { method: "POST", idempotencyKey: repairKey },
    );
    assertEquals(retry.status, 201);
    assertEquals(retry.headers.get("Idempotent-Replayed"), "true");
    const retryBody = await retry.json() as { enrollmentId: string };
    assertEquals(retryBody.enrollmentId, repairBody.enrollmentId);

    // A different key while the pending repair still owns the host's single
    // pending-repair slot is a conflict, not a raw 23505.
    const otherKey = await adminRequest(
      fixture,
      `/v1/workers/${hostId}/enrollments`,
      {},
      { method: "POST", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(otherKey.status, 409);
    assertEquals(await problemCode(otherKey), "STATE_CONFLICT");
  }));

test("re-pairing invalidates the old host generation and credential", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue59-rec-repair",
    });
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
      enrollmentToken: string;
    };
    const newCredential = workerCredential();
    const rePair = await registerWorker(
      fixture,
      repairEnrollment.enrollmentToken,
      newCredential,
      {
        name: "issue59-rec-repair",
        protocolVersion: 2,
      },
    );
    assertEquals(rePair.status, 200);
    const rePairBody = await rePair.json() as {
      workerHostId: string;
      registrationGeneration: number;
      status: string;
    };
    assertEquals(rePairBody.workerHostId, hostId);
    assertEquals(rePairBody.status, "updated");

    // The superseded credential can no longer check in.
    const oldHeartbeat = await workerRequest(
      fixture,
      worker.credential,
      "/v1/worker/heartbeat",
      {
        workerHostId: hostId,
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
        headers: { ...PROTOCOL },
      },
    );
    assertEquals(oldHeartbeat.status, 403);

    // The superseded credential cannot report inventory at any generation.
    const staleGeneration = await reportInventory(
      fixture,
      worker.credential,
      rePairBody.registrationGeneration,
      1,
    );
    assertEquals(staleGeneration.status, 403);
    assertEquals(await problemCode(staleGeneration), "AUTH_FORBIDDEN");
    const revisionRow = await fixture.pgDatabase.query<{ revision: number }>(
      `select inventory_revision as revision from bakery.worker_hosts where id = $1`,
      [hostId],
    );
    const currentGeneration = await reportInventory(
      fixture,
      newCredential,
      rePairBody.registrationGeneration,
      revisionRow.rows[0].revision,
    );
    assertEquals(currentGeneration.status, 200);
  }));

test("terminal-only fallback records an explicit handoff and never fabricates a challenge", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "issue59-rec-terminal",
    });
    const inventory = await reportInventory(
      fixture,
      worker.credential,
      worker.registration.registrationGeneration,
      1,
    );
    assertEquals(inventory.status, 200);
    const binding = await adminRequest(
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
    assertEquals(binding.status, 201);
    const bindingBody = await binding.json() as { id: string };
    const attempt = await adminRequest(
      fixture,
      `/v1/workers/${worker.registration.workerHostId}/provider-bindings/${bindingBody.id}/auth-attempts`,
      {},
      { method: "POST", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(attempt.status, 201);
    const attemptBody = await attempt.json() as {
      authAttemptId: string;
      flow: string;
      state: string;
      challenge: unknown;
      instructions: string | null;
    };
    assertEquals(attemptBody.flow, "terminal");
    assertEquals(attemptBody.state, "terminal");
    assertEquals(attemptBody.challenge, null);
    assert(attemptBody.instructions !== null);
    // A terminal attempt is terminal: no challenge phase can be manufactured.
    const report = await workerRequest(
      fixture,
      worker.credential,
      `/v1/worker/provider-auth-attempts/${attemptBody.authAttemptId}/reports`,
      { reportId: crypto.randomUUID(), phase: "challenge_requested" },
      { headers: { ...PROTOCOL }, idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(report.status, 409);
    assertEquals(await problemCode(report), "STATE_CONFLICT");
  }));
