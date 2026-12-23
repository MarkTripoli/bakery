import { assertEquals } from "../helpers/assert.ts";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  createWorkerUpdater,
  UPDATE_REQUEST_FILE,
  UPDATE_RETRY_AFTER_MS,
  type WorkerUpdateEnvironment,
} from "../../apps/worker/src/worker-update.ts";
import { makeTempDir } from "../helpers/temp.ts";

const RUNNING = "0.0.0-build.aaaaaaaaaaaa";
const SERVER = "0.0.0-build.bbbbbbbbbbbb";

function serverBuild(version: string) {
  return { version, keyId: "key", publicKey: "public" };
}

async function withUpdater(
  work: (setup: {
    stateDir: string;
    clock: { at: number };
    restarts: { count: number; ended: number };
    idle: { value: boolean };
    make: (
      overrides?: Partial<WorkerUpdateEnvironment>,
    ) => ReturnType<typeof createWorkerUpdater>;
  }) => Promise<void>,
) {
  const directory = await makeTempDir({ prefix: "bakery-checkout-update-" });
  const stateDir = join(directory, "state");
  await mkdir(stateDir);
  const clock = { at: Date.parse("2026-12-22T00:00:00Z") };
  const restarts = { count: 0, ended: 0 };
  const idle = { value: false };
  const make = (overrides: Partial<WorkerUpdateEnvironment> = {}) =>
    createWorkerUpdater({
      stateDir,
      serverUrl: "http://127.0.0.1:8788",
      version: RUNNING,
      platform: "linux",
      arch: "x64",
      checkoutCommit: "a".repeat(40),
      protocol: 1,
      fetch: () => Promise.reject(new Error("NO_NETWORK_IN_TEST")),
      now: () => new Date(clock.at),
      selfCheck: () => Promise.resolve(true),
      log: () => undefined,
      ...overrides,
    }, {
      isIdle: () => idle.value,
      beginRestart: () => Promise.resolve(idle.value),
      endRestart: () => {
        restarts.ended += 1;
        return Promise.resolve();
      },
      restart: () => {
        restarts.count += 1;
      },
    });
  try {
    await work({ stateDir, clock, restarts, idle, make });
  } finally {
    await rm(directory, { recursive: true }).catch(() => undefined);
  }
}

test("a busy checkout worker behind the server waits and does not restart", () =>
  withUpdater(async ({ stateDir, restarts, make }) => {
    const updater = (await make())!;
    await updater.accept(serverBuild(SERVER));
    assertEquals(updater.report().state, "waiting_for_idle");
    assertEquals(updater.claimsClosed(), true);
    assertEquals(restarts.count, 0);
    await readFile(join(stateDir, UPDATE_REQUEST_FILE)).then(
      () => assertEquals("request written", "no request"),
      () => undefined,
    );
  }));

test("a checkout worker requests the server's build and restarts once when idle", () =>
  withUpdater(async ({ stateDir, restarts, idle, make }) => {
    const updater = (await make())!;
    await updater.accept(serverBuild(SERVER));
    idle.value = true;
    await updater.accept(serverBuild(SERVER));
    await updater.accept(serverBuild(SERVER));
    assertEquals(updater.report().state, "restarting");
    assertEquals(restarts.count, 1);
    const request = await readFile(join(stateDir, UPDATE_REQUEST_FILE), "utf8");
    assertEquals(JSON.parse(request), { checkout: "bbbbbbbbbbbb" });
  }));

test("a checkout worker whose request cannot be written keeps running and ends the restart", () =>
  withUpdater(async ({ stateDir, restarts, idle, make }) => {
    idle.value = true;
    const updater = (await make())!;
    await rm(stateDir, { recursive: true });
    await updater.accept(serverBuild(SERVER));
    assertEquals(updater.report().state, "failed");
    assertEquals(updater.report().targetVersion, SERVER);
    assertEquals(updater.claimsClosed(), false);
    assertEquals(restarts.count, 0);
    assertEquals(restarts.ended, 1);
  }));

test("a checkout worker on the server's build is current", () =>
  withUpdater(async ({ restarts, idle, make }) => {
    idle.value = true;
    const updater = (await make())!;
    await updater.accept(serverBuild(RUNNING));
    assertEquals(updater.report().state, "current");
    assertEquals(updater.claimsClosed(), false);
    assertEquals(restarts.count, 0);
  }));

test("a checkout worker with auto-update off has no updater", () =>
  withUpdater(async ({ make }) => {
    assertEquals(await make({ autoUpdate: "off" }), null);
  }));

test("a worker with neither a release root nor a checkout has no updater", () =>
  withUpdater(async ({ make }) => {
    assertEquals(await make({ checkoutCommit: undefined }), null);
  }));

test("a server version that is not a checkout build is refused", () =>
  withUpdater(async ({ restarts, idle, make }) => {
    idle.value = true;
    const updater = (await make())!;
    await updater.accept(serverBuild("1.2.3"));
    assertEquals(updater.report().state, "failed");
    assertEquals(restarts.count, 0);
  }));

test("a refused checkout update is not requested again until the throttle has elapsed", () =>
  withUpdater(async ({ stateDir, clock, restarts, idle, make }) => {
    idle.value = true;
    await writeFile(
      join(stateDir, "update-refused.json"),
      JSON.stringify({
        checkout: "bbbbbbbbbbbb",
        detail: "the checkout has local changes",
        at: Math.floor(clock.at / 1000),
      }),
    );
    const updater = (await make())!;
    await updater.accept(serverBuild(SERVER));
    assertEquals(updater.report().state, "failed");
    assertEquals(updater.report().detail, "the checkout has local changes");
    assertEquals(restarts.count, 0);
    clock.at += UPDATE_RETRY_AFTER_MS + 1000;
    await updater.accept(serverBuild(SERVER));
    assertEquals(updater.report().state, "restarting");
    assertEquals(restarts.count, 1);
  }));
