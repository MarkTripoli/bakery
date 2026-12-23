import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  WorkerApiClient,
  WorkerAssignmentUnreadableError,
} from "../../apps/worker/src/client.ts";
import { handUnreadableAssignment } from "../../apps/worker/src/supervisor-claims.ts";
import type { SupervisorState } from "../../apps/worker/src/supervisor-state.ts";
import type { ServerWorkerBuild } from "../../apps/worker/src/worker-update.ts";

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
};

function probeState(build: ServerWorkerBuild | null): Probe {
  const probe: Probe = {
    clearedClaimKeys: 0,
    acceptedBuilds: [],
    state: undefined as unknown as SupervisorState,
  };
  probe.state = {
    config: { version: "0.0.0-build.aaaaaaaaaaaa" },
    latestWorkerBuild: build,
    registration: null,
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
    new WorkerAssignmentUnreadableError(ATTEMPT_ID),
  );
  assertEquals(probe.clearedClaimKeys, 1);
  assertEquals(probe.acceptedBuilds, [NEWER_BUILD]);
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
  assertEquals(probe.acceptedBuilds, [null, null, null]);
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
