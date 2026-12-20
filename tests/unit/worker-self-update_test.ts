import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createWorkerUpdater,
  KEY_CHANGED_MESSAGE,
  ROLLED_BACK_INTEGRITY_DETAIL,
  ROOT_SETUP_FILE,
  type ServerWorkerBuild,
  UPDATE_REQUEST_FILE,
  UPDATE_RETRY_AFTER_MS,
  UPDATE_ROLLED_BACK_FILE,
  UPDATE_TRIAL_FILE,
  type WorkerUpdateEnvironment,
} from "../../apps/worker/src/worker-update.ts";
import { serveWorkerBuilds } from "../../apps/server/src/modules/execution/worker-build.ts";
import { safeWorkerProjection } from "../../apps/server/src/modules/execution/machines.ts";
import { createHeartbeatRepository } from "../../packages/persistence/src/heartbeat.ts";
import { writeBuildTrust } from "../../packages/worker-bootstrap/src/build-trust.ts";
import { ROLLED_BACK_INTEGRITY } from "../../packages/worker-bootstrap/src/worker-start.ts";

const OLD = "0.0.0-build.aaaaaaaaaaaa";
const NEW = "0.0.0-build.bbbbbbbbbbbb";
const SERVER = "https://bakery.example.test";

type Key = Readonly<{
  sign: (payload: Buffer) => Buffer;
  keyId: string;
  publicKey: string;
}>;

function makeKey(): Key {
  const pair = generateKeyPairSync("ed25519");
  const raw = pair.publicKey.export({ format: "der", type: "spki" })
    .subarray(12);
  return {
    sign: (payload) => sign(null, payload, pair.privateKey),
    keyId: `build-${
      createHash("sha256").update(raw).digest("hex").slice(0, 16)
    }`,
    publicKey: raw.toString("base64"),
  };
}

function signedManifest(key: Key, version: string, file: Uint8Array): string {
  const entry = {
    file: "bakery-worker",
    size: file.byteLength,
    sha256: createHash("sha256").update(file).digest("hex"),
  };
  const issuedAt = new Date(Date.now() - 60_000);
  const payload = Buffer.from(JSON.stringify({
    schema: 1,
    release: version,
    issuedAt: issuedAt.toISOString(),
    expiresAt: new Date(issuedAt.getTime() + 86_400_000).toISOString(),
    protocol: { min: 2, max: 2 },
    stateFormat: 1,
    targets: { "linux-x64": entry, "linux-arm64": entry },
  }));
  return JSON.stringify({
    keyId: key.keyId,
    payload: payload.toString("base64"),
    signature: key.sign(payload).toString("base64"),
  });
}

type Served = {
  manifest?: string;
  file?: Uint8Array;
  status?: number;
  requests: string[];
};

function serverFetch(served: Served): typeof fetch {
  return ((input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    served.requests.push(url.href);
    assertEquals(init?.redirect, "manual");
    if (served.status !== undefined) {
      return Promise.resolve(
        new Response(null, {
          status: served.status,
          headers: { location: "https://elsewhere.example.test/x" },
        }),
      );
    }
    if (url.pathname === "/v1/worker/build/manifest.json") {
      return Promise.resolve(new Response(served.manifest ?? ""));
    }
    if (url.pathname === "/v1/worker/build/bakery-worker") {
      return Promise.resolve(new Response(new Uint8Array(served.file ?? [])));
    }
    return Promise.resolve(new Response(null, { status: 404 }));
  }) as typeof fetch;
}

type Fixture = Readonly<{
  root: string;
  stateDir: string;
  key: Key;
  build: ServerWorkerBuild;
  file: Uint8Array;
  served: Served;
  logs: string[];
  restarts: { begun: number; restarted: number };
  idle: { value: boolean };
  selfCheck: { pass: boolean; ran: string[] };
}>;

async function fixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "bakery-self-update-"));
  const stateDir = join(root, "state");
  await mkdir(stateDir, { recursive: true });
  const oldName = `${OLD}-linux-x64`;
  await mkdir(join(root, "releases", oldName), { recursive: true });
  await writeFile(join(root, "releases", oldName, "bakery-worker"), "old\n");
  await writeFile(
    join(root, "releases", oldName, "release.json"),
    JSON.stringify({ release: OLD, stateFormat: 1 }),
  );
  await symlink(join("releases", oldName), join(root, "current"));
  await writeFile(join(root, "bakery-worker-start"), "#!/bin/sh\n");
  const key = makeKey();
  await writeBuildTrust(root, {
    serverOrigin: SERVER,
    keyId: key.keyId,
    publicKey: key.publicKey,
  });
  const file = new TextEncoder().encode("#!/bin/sh\necho new\n");
  return {
    root,
    stateDir,
    key,
    build: { version: NEW, keyId: key.keyId, publicKey: key.publicKey },
    file,
    served: { manifest: signedManifest(key, NEW, file), file, requests: [] },
    logs: [],
    restarts: { begun: 0, restarted: 0 },
    idle: { value: true },
    selfCheck: { pass: true, ran: [] },
  };
}

function environment(
  f: Fixture,
  overrides: Partial<WorkerUpdateEnvironment> = {},
): WorkerUpdateEnvironment {
  return {
    stateDir: f.stateDir,
    serverUrl: `${SERVER}/`,
    version: OLD,
    platform: "linux",
    arch: "x64",
    protocol: 2,
    fetch: serverFetch(f.served),
    now: () => new Date(),
    selfCheck: (path) => {
      f.selfCheck.ran.push(path);
      return Promise.resolve(f.selfCheck.pass);
    },
    log: (line) => f.logs.push(line),
    ...overrides,
  };
}

async function updater(f: Fixture, overrides = {}) {
  const made = await createWorkerUpdater(environment(f, overrides), {
    isIdle: () => f.idle.value,
    beginRestart: () => {
      f.restarts.begun += 1;
      return Promise.resolve(f.idle.value);
    },
    restart: () => {
      f.restarts.restarted += 1;
    },
  });
  assert(made !== null);
  return made;
}

async function currentTarget(root: string): Promise<string> {
  return await readlink(join(root, "current"));
}

async function exists(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => null)) !== null;
}

test("the machine read carries workerVersion equal to serverWorkerVersion once the restarted worker heartbeats", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bakery-machine-read-"));
  try {
    const keyFile = join(dir, "secrets.key");
    await writeFile(keyFile, new Uint8Array(32).fill(7), { mode: 0o600 });
    const buildDir = join(dir, "build");
    await mkdir(buildDir);
    await writeFile(join(buildDir, "bakery-worker"), "#!/bin/sh\n", {
      mode: 0o755,
    });
    await writeFile(join(buildDir, "bakery-worker.version"), `${NEW}\n`);
    const at = new Date("2026-12-08T00:00:00.000Z");
    serveWorkerBuilds({
      directory: buildDir,
      secretsKey: { file: keyFile, keyId: "test-key" },
      now: () => at,
    });
    const hostId = "00000000-0000-4000-8000-000000000001";
    const orgId = "00000000-0000-4000-8000-000000000002";
    const principalId = "00000000-0000-4000-8000-000000000003";
    let stored: string | null = OLD;
    const row = () => ({
      id: hostId,
      organization_id: orgId,
      principal_id: principalId,
      name: "worker",
      os: "linux",
      architecture: "x64",
      capabilities: [],
      toolchain_versions: {},
      slots: 1,
      status: "online",
      desired_mode: "accepting",
      last_heartbeat_at: at,
      credential_generation: 1,
      inventory_revision: 1,
      archived_at: null,
      cleanup_state: "not_requested",
      cleanup_requested_at: null,
      cleanup_confirmed_at: null,
      created_at: at,
      updated_at: at,
      version: 1,
      now: at,
      active_attempt_count: 0,
      worker_version: stored,
      worker_update_state: null,
      worker_update_target: null,
      worker_update_detail: null,
      worker_update_reason: null,
      worker_update_at: null,
    });
    const transaction = {
      query: (sql: string, params: unknown[] = []) => {
        if (sql.includes("update bakery.worker_hosts")) {
          stored = (params[2] as string | null) ?? stored;
          return Promise.resolve({
            rows: [{ inventory_revision: 1 }],
            rowCount: 1,
          });
        }
        if (sql.includes("from bakery.worker_hosts host")) {
          return Promise.resolve({ rows: [row()], rowCount: 1 });
        }
        if (sql.includes("clock_timestamp")) {
          return Promise.resolve({ rows: [{ now: at }], rowCount: 1 });
        }
        if (sql.includes("count(*)::int as count")) {
          return Promise.resolve({ rows: [{ count: 0 }], rowCount: 1 });
        }
        return Promise.resolve({ rows: [], rowCount: 0 });
      },
    };
    const before = await safeWorkerProjection(transaction as never, hostId);
    assertEquals(before?.workerVersion, OLD);
    assertEquals(before?.serverWorkerVersion, NEW);
    await createHeartbeatRepository(transaction as never).heartbeat({
      identity: {
        tokenHash: "hash",
        host: {
          id: hostId,
          organizationId: orgId,
          principalId,
          workerSessionId: null,
          workerSessionGeneration: "0",
        },
      } as never,
      input: {
        workerHostId: hostId,
        activeAttemptIds: [],
        workerVersion: NEW,
      } as never,
      idempotencyKey: "key",
      requestDigest: "digest",
      protocolVersion: 2,
      metadata: { requestId: "request", traceId: "trace" } as never,
      makeResponse: (value) => value as never,
    });
    const after = await safeWorkerProjection(transaction as never, hostId);
    assertEquals(after?.workerVersion, NEW);
    assertEquals(after?.workerVersion, after?.serverWorkerVersion);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a newer server build is verified, self-checked and staged, and the switch is left to the stable starter", async () => {
  const f = await fixture();
  try {
    const update = await updater(f);
    await update.accept(f.build);
    assertEquals(update.report(), { state: "restarting", targetVersion: NEW });
    assertEquals(await currentTarget(f.root), `releases/${OLD}-linux-x64`);
    assertEquals(
      JSON.parse(await readFile(join(f.stateDir, UPDATE_REQUEST_FILE), "utf8")),
      { to: `${NEW}-linux-x64` },
    );
    const staged = join(f.root, "staging", `${NEW}-linux-x64`);
    assertEquals(
      await readFile(join(staged, "bakery-worker")),
      Buffer.from(f.file),
    );
    assertEquals(
      await readFile(join(staged, "signed-manifest.json"), "utf8"),
      f.served.manifest,
    );
    assertEquals(
      await exists(join(f.root, "releases", `${NEW}-linux-x64`)),
      false,
    );
    assertEquals(f.selfCheck.ran, [join(f.root, "candidate", "bakery-worker")]);
    assertEquals(f.restarts, { begun: 1, restarted: 1 });
    assert(
      f.served.requests.every((url) =>
        url.startsWith(`${SERVER}/v1/worker/build/`)
      ),
    );
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a worker behind the server takes no claim from learning of the build until it restarts", async () => {
  const f = await fixture();
  try {
    const closedAt: boolean[] = [];
    let update: Awaited<ReturnType<typeof updater>> | null = null;
    const made = await createWorkerUpdater(environment(f), {
      isIdle: () => {
        closedAt.push(update?.claimsClosed() === true);
        return f.idle.value;
      },
      beginRestart: () => {
        closedAt.push(update?.claimsClosed() === true);
        return Promise.resolve(true);
      },
      restart: () => {},
    });
    assert(made !== null);
    update = made;
    f.idle.value = false;
    const first = update.accept(f.build);
    assertEquals(update.claimsClosed(), true);
    await first;
    assertEquals(update.report().state, "waiting_for_idle");
    assertEquals(update.claimsClosed(), true);
    f.idle.value = true;
    await update.accept(f.build);
    assertEquals(update.report().state, "restarting");
    assertEquals(update.claimsClosed(), true);
    assert(closedAt.length >= 2);
    assert(closedAt.every((closed) => closed));
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("an idle worker updates while another worker on the same server build is busy", async () => {
  const busy = await fixture();
  const idle = await fixture();
  try {
    busy.idle.value = false;
    idle.idle.value = true;
    const busyUpdate = await updater(busy);
    const idleUpdate = await updater(idle);
    await busyUpdate.accept(busy.build);
    await idleUpdate.accept(idle.build);
    assertEquals(busyUpdate.report().state, "waiting_for_idle");
    assertEquals(busy.restarts, { begun: 0, restarted: 0 });
    assertEquals(idleUpdate.report().state, "restarting");
    assertEquals(idle.restarts, { begun: 1, restarted: 1 });
  } finally {
    await rm(busy.root, { recursive: true, force: true });
    await rm(idle.root, { recursive: true, force: true });
  }
});

test("without a pin written at link time nothing is downloaded and the machine reports needs_relink", async () => {
  const f = await fixture();
  try {
    await rm(join(f.root, "trust"), { recursive: true, force: true });
    const update = await updater(f);
    await update.accept(f.build);
    assertEquals(update.report().state, "needs_relink");
    assertEquals(update.claimsClosed(), false);
    assertEquals(f.served.requests, []);
    assertEquals(await exists(join(f.root, "trust")), false);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a linked machine reads its pin and starter from the paths the starter hands over", async () => {
  const f = await fixture();
  const system = await mkdtemp(join(tmpdir(), "bakery-worker-system-"));
  try {
    const pin = join(system, "build-trust.json");
    const start = join(system, "bakery-worker-start");
    await rename(join(f.root, "trust", "build-trust.json"), pin);
    await rm(join(f.root, "trust"), { recursive: true, force: true });
    await rename(join(f.root, "bakery-worker-start"), start);
    const update = await updater(f, { buildTrustFile: pin, startPath: start });
    await update.accept(f.build);
    assert(update.report().state !== "needs_relink");
    assert(f.served.requests.length > 0);
  } finally {
    await rm(f.root, { recursive: true, force: true });
    await rm(system, { recursive: true, force: true });
  }
});

test("a changed signing key keeps the worker on its release with claims open, logs once and reports key_changed", async () => {
  const f = await fixture();
  try {
    const other = makeKey();
    await writeBuildTrust(f.root, {
      serverOrigin: SERVER,
      keyId: other.keyId,
      publicKey: other.publicKey,
    });
    const update = await updater(f);
    await update.accept(f.build);
    await update.accept(f.build);
    assertEquals(update.report().state, "key_changed");
    assertEquals(update.claimsClosed(), false);
    assertEquals(f.logs, [KEY_CHANGED_MESSAGE]);
    assertEquals(f.served.requests, []);
    assertEquals(await currentTarget(f.root), `releases/${OLD}-linux-x64`);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a pin for another server origin is refused as a changed key", async () => {
  const f = await fixture();
  try {
    await writeBuildTrust(f.root, {
      serverOrigin: "https://other.example.test",
      keyId: f.key.keyId,
      publicKey: f.key.publicKey,
    });
    const update = await updater(f);
    await update.accept(f.build);
    assertEquals(update.report().state, "key_changed");
    assertEquals(f.served.requests, []);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a manifest signed by a different key fails and keeps the current release", async () => {
  const f = await fixture();
  try {
    f.served.manifest = signedManifest(makeKey(), NEW, f.file);
    const update = await updater(f);
    await update.accept(f.build);
    assertEquals(update.report().state, "failed");
    assertEquals(update.claimsClosed(), false);
    assertEquals(await currentTarget(f.root), `releases/${OLD}-linux-x64`);
    assertEquals(await exists(join(f.stateDir, UPDATE_REQUEST_FILE)), false);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a download whose digest differs from the signed one fails and keeps the current release", async () => {
  const f = await fixture();
  try {
    const changed = new Uint8Array(f.file);
    changed[0] = changed[0] ^ 1;
    f.served.file = changed;
    const update = await updater(f);
    await update.accept(f.build);
    assertEquals(update.report(), {
      state: "failed",
      targetVersion: NEW,
      detail: "The download did not match its signed digest",
    });
    assertEquals(f.selfCheck.ran, []);
    assertEquals(await currentTarget(f.root), `releases/${OLD}-linux-x64`);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a redirect is not followed and the update fails", async () => {
  const f = await fixture();
  try {
    f.served.status = 302;
    const update = await updater(f);
    await update.accept(f.build);
    assertEquals(update.report().state, "failed");
    assertEquals(f.served.requests.length, 1);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a release that fails its self-check is not switched to and is not retried for the same version", async () => {
  const f = await fixture();
  try {
    f.selfCheck.pass = false;
    const update = await updater(f);
    await update.accept(f.build);
    assertEquals(update.report(), {
      state: "failed",
      targetVersion: NEW,
      detail: "The new release failed its self-check",
    });
    assertEquals(await currentTarget(f.root), `releases/${OLD}-linux-x64`);
    assertEquals(f.restarts, { begun: 0, restarted: 0 });
    const requests = f.served.requests.length;
    await update.accept(f.build);
    assertEquals(f.served.requests.length, requests);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a failed update is tried again for the same version after the retry pause", async () => {
  const f = await fixture();
  try {
    let clock = Date.now();
    f.selfCheck.pass = false;
    const update = await updater(f, { now: () => new Date(clock) });
    await update.accept(f.build);
    assertEquals(update.report().state, "failed");
    clock += UPDATE_RETRY_AFTER_MS - 1;
    await update.accept(f.build);
    assertEquals(f.selfCheck.ran.length, 1);
    f.selfCheck.pass = true;
    clock += 1;
    await update.accept(f.build);
    assertEquals(update.report().state, "restarting");
    assertEquals(f.restarts.restarted, 1);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("an idle worker updates while other runs stay open, and a busy worker updates once its attempt ends", async () => {
  const idle = await fixture();
  const busy = await fixture();
  try {
    busy.idle.value = false;
    const idleUpdate = await updater(idle);
    const busyUpdate = await updater(busy);
    await idleUpdate.accept(idle.build);
    await busyUpdate.accept(busy.build);
    assertEquals(idleUpdate.report().state, "restarting");
    assertEquals(busyUpdate.report().state, "waiting_for_idle");
    busy.idle.value = true;
    await busyUpdate.accept(busy.build);
    assertEquals(busyUpdate.report().state, "restarting");
  } finally {
    await rm(idle.root, { recursive: true, force: true });
    await rm(busy.root, { recursive: true, force: true });
  }
});

test("a running attempt closes claims and waits; nothing is downloaded until the machine is idle", async () => {
  const f = await fixture();
  try {
    f.idle.value = false;
    const update = await updater(f);
    await update.accept(f.build);
    assertEquals(update.report(), {
      state: "waiting_for_idle",
      targetVersion: NEW,
    });
    assertEquals(update.claimsClosed(), true);
    assertEquals(f.served.requests, []);
    f.idle.value = true;
    await update.accept(f.build);
    assertEquals(update.report().state, "restarting");
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("an idle worker updates while another worker on the same server is still busy", async () => {
  const busy = await fixture();
  const idle = await fixture();
  try {
    busy.idle.value = false;
    const busyUpdate = await updater(busy);
    const idleUpdate = await updater(idle);
    await busyUpdate.accept(busy.build);
    await idleUpdate.accept(idle.build);
    assertEquals(busyUpdate.report().state, "waiting_for_idle");
    assertEquals(busyUpdate.claimsClosed(), true);
    assertEquals(busy.served.requests, []);
    assertEquals(idleUpdate.report().state, "restarting");
    assertEquals(idle.restarts.restarted, 1);
  } finally {
    await rm(busy.root, { recursive: true, force: true });
    await rm(idle.root, { recursive: true, force: true });
  }
});

test("a busy worker keeps claims closed until its last run ends, then updates before claiming again", async () => {
  const f = await fixture();
  try {
    f.idle.value = false;
    const update = await updater(f);
    await update.accept(f.build);
    assertEquals(update.claimsClosed(), true);
    await update.accept(f.build);
    assertEquals(update.claimsClosed(), true);
    assertEquals(f.restarts.restarted, 0);
    f.idle.value = true;
    await update.accept(f.build);
    assertEquals(update.report().state, "restarting");
    assertEquals(update.claimsClosed(), true);
    assertEquals(f.restarts.restarted, 1);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a version the launcher rolled back is reported and not retried while the server still names it", async () => {
  const f = await fixture();
  try {
    await writeFile(
      join(f.stateDir, UPDATE_ROLLED_BACK_FILE),
      JSON.stringify({ version: NEW }),
    );
    const update = await updater(f);
    await update.accept(f.build);
    assertEquals(update.report(), {
      state: "rolled_back",
      targetVersion: NEW,
      detail: "The new release would not start",
      reason: "start_failed",
    });
    assertEquals(update.claimsClosed(), false);
    assertEquals(f.served.requests, []);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a version the starter refused for its integrity check is reported with that reason", async () => {
  const f = await fixture();
  try {
    await writeFile(
      join(f.stateDir, UPDATE_ROLLED_BACK_FILE),
      JSON.stringify({ version: NEW, reason: ROLLED_BACK_INTEGRITY }),
    );
    const update = await updater(f);
    await update.accept(f.build);
    assertEquals(update.report(), {
      state: "rolled_back",
      targetVersion: NEW,
      detail: ROLLED_BACK_INTEGRITY_DETAIL,
      reason: "integrity",
    });
    assertEquals(f.served.requests, []);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("the first accepted heartbeat confirms a trial, and a matching version reports current", async () => {
  const f = await fixture();
  try {
    await writeFile(
      join(f.stateDir, UPDATE_TRIAL_FILE),
      JSON.stringify({ from: "x", to: "y", starts: 1 }),
    );
    const update = await updater(f);
    await update.accept({ ...f.build, version: OLD });
    assertEquals(update.report(), { state: "current" });
    assertEquals(await exists(join(f.stateDir, UPDATE_TRIAL_FILE)), false);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a build that needs a newer administrator setup keeps the current version and reports needs_relink", async () => {
  const f = await fixture();
  try {
    await writeFile(
      join(f.root, ROOT_SETUP_FILE),
      JSON.stringify({ level: 1 }),
    );
    const update = await updater(f);
    await update.accept({ ...f.build, rootSetup: 2 });
    assertEquals(update.report().state, "needs_relink");
    assertEquals(update.claimsClosed(), false);
    assertEquals(f.served.requests, []);
    await update.accept({ ...f.build, rootSetup: 1 });
    assertEquals(update.report().state, "restarting");
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("no updater runs off Linux, with updates turned off, without the stable starter, or outside a Bakery-managed root", async () => {
  const f = await fixture();
  try {
    const host = {
      isIdle: () => true,
      beginRestart: () => Promise.resolve(true),
      restart: () => undefined,
    };
    assertEquals(
      await createWorkerUpdater(environment(f, { autoUpdate: "off" }), host),
      null,
    );
    assertEquals(
      await createWorkerUpdater(environment(f, { platform: "darwin" }), host),
      null,
    );
    await rm(join(f.root, "bakery-worker-start"));
    assertEquals(await createWorkerUpdater(environment(f), host), null);
    await writeFile(join(f.root, "bakery-worker-start"), "#!/bin/sh\n");
    await rm(join(f.root, "current"));
    assertEquals(await createWorkerUpdater(environment(f), host), null);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});
