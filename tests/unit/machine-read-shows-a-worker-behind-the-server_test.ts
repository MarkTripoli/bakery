import { test } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertEquals, assertNotEquals } from "../helpers/assert.ts";
import {
  createWorkerBuilds,
  serveWorkerBuilds,
  type WorkerBuildOptions,
} from "../../apps/server/src/modules/execution/worker-build.ts";
import { safeWorkerProjection } from "../../apps/server/src/modules/execution/machines.ts";
import { readWorkerVersion } from "../../apps/worker/src/config.ts";

const SERVER_COMMIT = "abcdef0123456789abcdef0123456789abcdef01";
const OLDER_COMMIT = "1234567890abcdef1234567890abcdef12345678";
const NOW = new Date("2026-12-22T00:00:00.000Z");
const HOST_ID = "00000000-0000-4000-8000-000000000001";

async function withServerBuildOf(
  commit: string,
  body: (options: WorkerBuildOptions) => Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "bakery-worker-behind-"));
  try {
    const secretsFile = join(dir, "secrets.key");
    await writeFile(secretsFile, new Uint8Array(32).fill(7), { mode: 0o600 });
    const buildDir = join(dir, "build");
    await mkdir(buildDir);
    await writeFile(
      join(buildDir, "bakery-worker"),
      new TextEncoder().encode("#!/bin/sh\necho bakery worker build\n"),
      { mode: 0o755 },
    );
    const releaseShaFile = join(dir, ".bakery-release-sha");
    await writeFile(releaseShaFile, `${commit}\n`);
    await body({
      directory: buildDir,
      secretsKey: { file: secretsFile, keyId: "test-key" },
      releaseShaFile,
      now: () => NOW,
    });
  } finally {
    serveWorkerBuilds({});
    await rm(dir, { recursive: true, force: true });
  }
}

function hostRow(workerVersion: string) {
  return {
    id: HOST_ID,
    organization_id: "00000000-0000-4000-8000-000000000002",
    principal_id: "00000000-0000-4000-8000-000000000003",
    name: "mini1-build",
    os: "linux",
    architecture: "arm64",
    capabilities: [],
    toolchain_versions: {},
    slots: 1,
    status: "online",
    desired_mode: "accepting",
    last_heartbeat_at: NOW,
    credential_generation: 1,
    inventory_revision: 1,
    archived_at: null,
    cleanup_state: "not_requested",
    cleanup_requested_at: null,
    cleanup_confirmed_at: null,
    created_at: NOW,
    updated_at: NOW,
    version: 1,
    now: NOW,
    active_attempt_count: 0,
    worker_version: workerVersion,
    worker_update_state: null,
    worker_update_target: null,
    worker_update_detail: null,
    worker_update_reason: null,
    worker_update_at: null,
  };
}

async function machineRead(workerVersion: string) {
  const host = hostRow(workerVersion);
  const transaction = {
    query: (sql: string) => {
      if (sql.includes("from bakery.worker_hosts host")) {
        return Promise.resolve({ rows: [host], rowCount: 1 });
      }
      if (sql.includes("count(*)::int as count")) {
        return Promise.resolve({ rows: [{ count: 0 }], rowCount: 1 });
      }
      if (sql.includes("clock_timestamp")) {
        return Promise.resolve({ rows: [{ now: NOW }], rowCount: 1 });
      }
      return Promise.resolve({ rows: [], rowCount: 0 });
    },
  };
  return await safeWorkerProjection(transaction as never, HOST_ID);
}

function checkoutWorkerBuild(commit: string): string {
  return readWorkerVersion({
    BAKERY_VERSION: "0.0.0-dev",
    BAKERY_WORKER_CHECKOUT_COMMIT: commit,
  });
}

test("the server's build of a commit has the version a worker started from that commit reports", async () => {
  await withServerBuildOf(SERVER_COMMIT, async (options) => {
    const served = await createWorkerBuilds(options).current();
    assertEquals(served?.version, checkoutWorkerBuild(SERVER_COMMIT));
  });
});

test("the machines read carries a checkout worker on an older commit as behind the server", async () => {
  await withServerBuildOf(SERVER_COMMIT, async (options) => {
    serveWorkerBuilds(options);
    const read = await machineRead(checkoutWorkerBuild(OLDER_COMMIT));
    assertEquals(read?.workerVersion, "0.0.0-build.1234567890ab");
    assertEquals(read?.serverWorkerVersion, "0.0.0-build.abcdef012345");
    assertNotEquals(read?.workerVersion, read?.serverWorkerVersion);
    assertEquals(read?.workerUpdate, {
      state: "needs_update",
      targetVersion: "0.0.0-build.abcdef012345",
      detail: null,
      reason: null,
      reportedAt: NOW.toISOString(),
    });
  });
});

test("the machines read carries a checkout worker on the server's commit as on the server's build", async () => {
  await withServerBuildOf(SERVER_COMMIT, async (options) => {
    serveWorkerBuilds(options);
    const read = await machineRead(checkoutWorkerBuild(SERVER_COMMIT));
    assertEquals(read?.workerVersion, read?.serverWorkerVersion);
  });
});
