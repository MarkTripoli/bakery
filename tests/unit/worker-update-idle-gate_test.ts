import { assertEquals } from "../helpers/assert.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import { EventSpool } from "../../apps/worker/src/spool.ts";
import { RegistrationStore } from "../../apps/worker/src/registration.ts";
import {
  createSupervisorState,
  isIdleForUpdate,
} from "../../apps/worker/src/supervisor-state.ts";
import {
  fastSleep,
  supervisorConfig,
} from "../helpers/worker-execution/recovery-support.ts";
import { rm } from "node:fs/promises";
import { makeTempDir } from "../helpers/temp.ts";
import { test } from "node:test";

async function idleState(directory: string) {
  const workerHostId = crypto.randomUUID();
  const store = new RegistrationStore(`${directory}/registration.json`);
  const state = createSupervisorState({
    config: supervisorConfig(directory),
    client: new WorkerApiClient({
      baseUrl: "http://127.0.0.1:8788",
      credential: "credential",
      fetcher: () => Promise.reject(new Error("NO_NETWORK_IN_TEST")),
    }),
    registrationStore: store,
    spool: await EventSpool.open({
      path: `${directory}/spool.json`,
      maxRecords: 20,
      maxBytes: 20_000,
    }),
    sleep: fastSleep,
  });
  state.registration = await store.saveRegistered("credential", {
    workerHostId,
    principalId: crypto.randomUUID(),
    status: "registered",
    registrationGeneration: 1,
    workerSessionId: crypto.randomUUID(),
    workerSessionGeneration: "1",
  });
  return { state, store, workerHostId };
}

async function withDirectory(work: (directory: string) => Promise<void>) {
  const directory = await makeTempDir({ prefix: "bakery-update-gate-" });
  try {
    await work(directory);
  } finally {
    await rm(directory, { recursive: true }).catch(() => undefined);
  }
}

test("a worker with nothing running and nothing being claimed is idle for an update", () =>
  withDirectory(async (directory) => {
    const { state } = await idleState(directory);
    assertEquals(isIdleForUpdate(state), true);
  }));

test("a claim request in flight keeps the worker from restarting for an update", () =>
  withDirectory(async (directory) => {
    const { state } = await idleState(directory);
    state.inFlightClaimController = new AbortController();
    assertEquals(isIdleForUpdate(state), false);
    state.inFlightClaimController = null;
    assertEquals(isIdleForUpdate(state), true);
  }));

test("a claim the server may have answered but the worker has not settled keeps it from restarting", () =>
  withDirectory(async (directory) => {
    const { state, store, workerHostId } = await idleState(directory);
    state.registration = await store.savePendingClaim({
      claimKey: crypto.randomUUID(),
      workerHostId,
      capabilities: [],
    });
    assertEquals(isIdleForUpdate(state), false);
    state.registration = await store.savePendingClaimKey(undefined);
    assertEquals(isIdleForUpdate(state), true);
  }));
