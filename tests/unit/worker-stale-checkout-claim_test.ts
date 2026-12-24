import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  WorkerApiClient,
  WorkerAssignmentUnreadableError,
} from "../../apps/worker/src/client.ts";
import {
  handUnreadableAssignment,
  runClaimLoop,
} from "../../apps/worker/src/supervisor-claims.ts";
import type { SupervisorState } from "../../apps/worker/src/supervisor-state.ts";
import { reportedWorkerUpdate } from "../../apps/worker/src/supervisor-heartbeat.ts";
import {
  createWorkerUpdater,
  type ServerWorkerBuild,
  UPDATE_REQUEST_FILE,
} from "../../apps/worker/src/worker-update.ts";
import { nonmodelAssignment } from "../helpers/worker-execution/recovery-support.ts";
import { makeTempDir } from "../helpers/temp.ts";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";

const ATTEMPT_ID = "11111111-1111-4111-8111-111111111111";

function claimingClient(body: unknown): WorkerApiClient {
  return new WorkerApiClient({
    baseUrl: "https://worker.example.test",
    credential: "synthetic-credential",
    logger: () => undefined,
    fetcher: () =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "X-Bakery-Worker-Protocol-Version": "2",
          },
        }),
      ),
  });
}

function claimRequest() {
  return {
    claimKey: crypto.randomUUID(),
    workerHostId: crypto.randomUUID(),
    capabilities: ["git"],
    workerSessionId: crypto.randomUUID(),
    workerSessionGeneration: "1",
  };
}

type Probe = {
  state: SupervisorState;
  clearedClaimKeys: number;
  acceptedBuilds: (ServerWorkerBuild | null)[];
  handedBack: { attemptId: string; body: Record<string, unknown> }[];
  sleeps: number[];
  claims: number;
};

const LEASE = { leaseToken: "lease-token", fence: "7" };

function probeState(build: ServerWorkerBuild | null): Probe {
  const probe: Probe = {
    clearedClaimKeys: 0,
    acceptedBuilds: [],
    handedBack: [],
    sleeps: [],
    claims: 0,
    state: undefined as unknown as SupervisorState,
  };
  probe.state = {
    config: {
      version: "0.0.0-build.aaaaaaaaaaaa",
      claimBackoffBaseMs: 10,
      claimBackoffMaxMs: 100,
      slots: 1,
      capabilities: ["git"],
    },
    latestWorkerBuild: build,
    claimHold: null,
    registration: null,
    processSessionId: "session",
    processSessionGeneration: "1",
    lifecycleController: new AbortController(),
    spool: { journalState: () => ({ nextLocalSeq: "1", ackedLocalSeq: "0" }) },
    client: {
      postResult: (attemptId: string, body: Record<string, unknown>) => {
        probe.handedBack.push({ attemptId, body });
        return Promise.resolve({});
      },
    },
    registrationStore: {
      savePendingClaimKey: (key: string | undefined) => {
        assertEquals(key, undefined);
        probe.clearedClaimKeys += 1;
        return Promise.resolve(null);
      },
    },
    workerUpdate: {
      report: () => ({ state: "current" }),
      claimsClosed: () => false,
      accept: (next: ServerWorkerBuild | null | undefined) => {
        probe.acceptedBuilds.push(next ?? null);
        return Promise.resolve();
      },
    },
  } as unknown as SupervisorState;
  return probe;
}

const NEWER_BUILD: ServerWorkerBuild = {
  version: "0.0.0-build.bbbbbbbbbbbb",
  keyId: "build-key",
  publicKey: "cHVibGljLWtleQ==",
};

test("an assignment the worker cannot parse raises a typed error naming the attempt", async () => {
  const client = claimingClient({
    attemptId: ATTEMPT_ID,
    stepTimeLimitMs: 1000,
    unreadable: true,
  });
  const error = await assertRejects(
    () => client.claim(claimRequest()),
    WorkerAssignmentUnreadableError,
    "WORKER_RESPONSE_ASSIGNMENT_INVALID",
  );
  assertEquals(error.attemptId, ATTEMPT_ID);
  assertEquals(error.code, "WORKER_RESPONSE_ASSIGNMENT_INVALID");
});

test("an unreadable assignment without an attempt id still raises the typed error", async () => {
  const client = claimingClient({ unreadable: true });
  const error = await assertRejects(
    () => client.claim(claimRequest()),
    WorkerAssignmentUnreadableError,
  );
  assertEquals(error.attemptId, undefined);
});

test("an unreadable assignment clears the claim key and asks the updater for the server build", async () => {
  const probe = probeState(NEWER_BUILD);
  await handUnreadableAssignment(
    probe.state,
    new WorkerAssignmentUnreadableError(ATTEMPT_ID, LEASE),
  );
  assertEquals(probe.clearedClaimKeys, 1);
  assertEquals(probe.acceptedBuilds, [NEWER_BUILD]);
});

test("an unreadable assignment goes back to the queue with the reason reported", async () => {
  const probe = probeState(NEWER_BUILD);
  await handUnreadableAssignment(
    probe.state,
    new WorkerAssignmentUnreadableError(ATTEMPT_ID, LEASE),
  );
  assertEquals(probe.handedBack.length, 1);
  const [{ attemptId, body }] = probe.handedBack;
  assertEquals(attemptId, ATTEMPT_ID);
  assertEquals(body.status, "failed");
  assertEquals(body.leaseToken, LEASE.leaseToken);
  assertEquals(body.fence, LEASE.fence);
  const fault = body.fault as Record<string, unknown>;
  assertEquals(fault.code, "WORKER_RESPONSE_ASSIGNMENT_INVALID");
  assertEquals(fault.retryable, true);
});

test("an unreadable assignment without a known server build reports the failure", async () => {
  const probe = probeState(null);
  const buildKnown = await handUnreadableAssignment(
    probe.state,
    new WorkerAssignmentUnreadableError(ATTEMPT_ID, LEASE),
  );
  assertEquals(buildKnown, false);
  assertEquals(probe.acceptedBuilds, []);
  assertEquals(
    probe.state.lastFailure,
    "ASSIGNMENT_UNREADABLE_SERVER_BUILD_UNKNOWN",
  );
});

function loopingState(build: ServerWorkerBuild | null): Probe {
  const probe = probeState(build);
  const state = probe.state as unknown as Record<string, unknown>;
  Object.assign(state, {
    stopping: false,
    draining: false,
    healthy: true,
    freshHeartbeatReady: true,
    processSessionAcquired: true,
    lastFailure: null,
    executor: { supportedActions: [] },
    controlState: { admissionPaused: false },
    active: new Map(),
    readiness: { localCapabilityStatus: new Map() },
    inFlightClaimController: null,
    registration: { workerHostId: "host" },
    sleep: (ms: number) => {
      probe.sleeps.push(ms);
      if (probe.sleeps.length >= 3) state.stopping = true;
      return Promise.resolve();
    },
  });
  Object.assign(state.spool as object, { attemptIds: () => [] });
  Object.assign(state.registrationStore as object, {
    savePendingClaim: () => Promise.resolve({ workerHostId: "host" }),
    savePendingClaimKey: () => {
      probe.clearedClaimKeys += 1;
      return Promise.resolve({ workerHostId: "host" });
    },
  });
  Object.assign(state.client as object, {
    claim: () => {
      probe.claims += 1;
      return Promise.reject(
        new WorkerAssignmentUnreadableError(ATTEMPT_ID, LEASE),
      );
    },
  });
  return probe;
}

const loopCallbacks = {
  withControlPlane: <T>(work: (signal: AbortSignal) => Promise<T>) =>
    work(new AbortController().signal),
  releaseAttempt: () => Promise.resolve(),
  executeAssignment: () => Promise.resolve(),
  failFatal: () => {
    throw new Error("the claim loop must not fail fatally");
  },
};

test("the claim loop asks the updater for the server build before claiming again", async () => {
  const probe = loopingState(NEWER_BUILD);
  await runClaimLoop(probe.state, loopCallbacks);
  assertEquals(probe.acceptedBuilds[0], NEWER_BUILD);
  assertEquals(probe.handedBack.length, probe.claims);
});

test("the claim loop holds claims after backing off when no server build is known", async () => {
  const probe = loopingState(null);
  await runClaimLoop(probe.state, loopCallbacks);
  assertEquals(probe.acceptedBuilds, []);
  assertEquals(probe.sleeps, [100, 10, 10]);
  assertEquals(probe.claims, 1);
});

test("the claim loop with a refused update stops claiming without exiting", async () => {
  const probe = loopingState(NEWER_BUILD);
  await runClaimLoop(probe.state, loopCallbacks);
  assertEquals(probe.sleeps, [10, 10, 10]);
  assertEquals(probe.acceptedBuilds.length, 1);
  assertEquals(probe.claims, 1);
});

test("an older worker given a newer assignment shape stops claiming and reports it needs an update", async () => {
  const probe = loopingState(NEWER_BUILD);
  probe.state.workerUpdate = null;
  await runClaimLoop(probe.state, loopCallbacks);
  assertEquals(probe.claims, 1);
  assertEquals(probe.handedBack.length, 1);
  assertEquals(reportedWorkerUpdate(probe.state), {
    state: "needs_update",
    targetVersion: NEWER_BUILD.version,
  });
});

test("a new server build clears the claim hold", async () => {
  const probe = loopingState(NEWER_BUILD);
  probe.state.workerUpdate = null;
  await runClaimLoop(probe.state, loopCallbacks);
  probe.state.latestWorkerBuild = {
    ...NEWER_BUILD,
    version: "0.0.0-build.cccccccccccc",
  };
  assertEquals(reportedWorkerUpdate(probe.state), { state: "current" });
  Object.assign(probe.state, { stopping: false });
  probe.sleeps.length = 0;
  await runClaimLoop(probe.state, loopCallbacks);
  assertEquals(probe.claims, 2);
});

test("a worker on the server's build keeps claiming after an unreadable assignment", async () => {
  const probe = loopingState({
    ...NEWER_BUILD,
    version: "0.0.0-build.aaaaaaaaaaaa",
  });
  probe.state.workerUpdate = null;
  await runClaimLoop(probe.state, loopCallbacks);
  assertEquals(probe.claims, 3);
  assertEquals(reportedWorkerUpdate(probe.state), { state: "current" });
});

const STALE_VERSION = "0.0.0-build.aaaaaaaaaaaa";
const UPDATED_VERSION = "0.0.0-build.bbbbbbbbbbbb";
const HOST_ID = "22222222-2222-4222-8222-222222222222";

function checkoutUpdater(
  stateDir: string,
  version: string,
  restarts: { count: number },
) {
  return createWorkerUpdater({
    stateDir,
    serverUrl: "https://worker.example.test/",
    version,
    platform: "linux",
    arch: "x64",
    checkoutCommit: version.slice(version.lastIndexOf(".") + 1),
    protocol: 2,
    fetch: () => Promise.reject(new Error("NO_NETWORK_IN_TEST")),
    now: () => new Date(),
    selfCheck: () => Promise.resolve(true),
    log: () => undefined,
  }, {
    isIdle: () => true,
    beginRestart: () => Promise.resolve(true),
    endRestart: () => Promise.resolve(),
    restart: () => {
      restarts.count += 1;
    },
  });
}

test("a stale checkout is updated through the real updater and the updated checkout then runs the job", async () => {
  const directory = await makeTempDir({ prefix: "bakery-stale-claim-" });
  try {
    const restarts = { count: 0 };
    const staleUpdater = await checkoutUpdater(
      directory,
      STALE_VERSION,
      restarts,
    );
    assert(staleUpdater !== null);
    const stale = loopingState({ ...NEWER_BUILD, version: UPDATED_VERSION });
    stale.state.workerUpdate = staleUpdater;
    await runClaimLoop(stale.state, loopCallbacks);
    assertEquals(stale.claims, 1);
    assertEquals(stale.handedBack.length, 1);
    assertEquals(restarts.count, 1);
    assertEquals(staleUpdater.claimsClosed(), true);
    assertEquals(
      JSON.parse(await readFile(join(directory, UPDATE_REQUEST_FILE), "utf8")),
      { checkout: "bbbbbbbbbbbb" },
    );

    const assignment = { ...nonmodelAssignment(), workerHostId: HOST_ID };
    const updatedUpdater = await checkoutUpdater(
      directory,
      UPDATED_VERSION,
      restarts,
    );
    assert(updatedUpdater !== null);
    const updated = loopingState(null);
    const updatedState = updated.state as unknown as Record<string, unknown>;
    Object.assign(updatedState, {
      workerUpdate: updatedUpdater,
      processSessionId: crypto.randomUUID(),
      registration: { workerHostId: HOST_ID },
      terminationEvidence: new Set(),
      publicationAuthorities: new Map(),
      sleep: () => {
        updatedState.stopping = true;
        return Promise.resolve();
      },
    });
    const updatedClient = claimingClient(assignment);
    Object.assign(updatedState.client as object, {
      claim: updatedClient.claim.bind(updatedClient),
    });
    Object.assign(updatedState.registrationStore as object, {
      savePendingClaim: () => Promise.resolve({ workerHostId: HOST_ID }),
      commitClaimAssignment: () => Promise.resolve({ workerHostId: HOST_ID }),
    });
    const executed: string[] = [];
    await runClaimLoop(updated.state, {
      ...loopCallbacks,
      executeAssignment: (job) => {
        executed.push(job.attemptId);
        return Promise.resolve();
      },
    });
    assertEquals(executed, [assignment.attemptId]);
    assertEquals(restarts.count, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("repeated unreadable assignments never throw and keep clearing the claim key", async () => {
  const probe = probeState(null);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await handUnreadableAssignment(
      probe.state,
      new WorkerAssignmentUnreadableError(undefined),
    );
  }
  assertEquals(probe.clearedClaimKeys, 3);
  assertEquals(probe.acceptedBuilds, []);
  assert(probe.state.latestWorkerBuild === null);
});

test("a worker without an updater still survives an unreadable assignment", async () => {
  const probe = probeState(NEWER_BUILD);
  probe.state.workerUpdate = null;
  await handUnreadableAssignment(
    probe.state,
    new WorkerAssignmentUnreadableError(ATTEMPT_ID),
  );
  assertEquals(probe.clearedClaimKeys, 1);
});
