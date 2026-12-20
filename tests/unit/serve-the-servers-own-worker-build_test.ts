import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { Buffer } from "node:buffer";
import { generateKeyPairSync } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { Hono } from "hono";
import {
  BootstrapError,
  installForLink,
  installFromServerBuild,
  readBuildTrust,
  type ReleaseConfig,
  verifySignedManifest,
} from "../../packages/worker-bootstrap/src/index.ts";
import {
  BUILD_TRUST_MISSING_EXIT,
  linuxLinkScript,
} from "../../packages/worker-bootstrap/src/service-link.ts";
import { RELEASE_CONFIG } from "../../packages/worker-bootstrap/src/release-config.ts";
import { ROOT_SETUP_LEVEL } from "../../packages/worker-bootstrap/src/service-bwrap.ts";
import {
  createWorkerBuilds,
  deriveWorkerBuildKey,
  serveWorkerBuilds,
  signWorkerBuildManifest,
  workerBuildFileRoute,
  workerBuildManifestRoute,
  type WorkerBuilds,
} from "../../apps/server/src/modules/execution/worker-build.ts";
import { safeWorkerProjection } from "../../apps/server/src/modules/execution/machines.ts";
import { createHeartbeatRepository } from "../../packages/persistence/src/heartbeat.ts";
import { workerLinkTarballRoute } from "../../apps/server/src/modules/execution/worker-link-package.ts";

const SERVER = "http://127.0.0.1:8787";
const VERSION = "0.0.0-build.0123456789ab";
const BODY = new TextEncoder().encode("#!/bin/sh\necho bakery worker build\n");
const NOW = new Date("2026-12-08T00:00:00.000Z");
const PROTOCOL = RELEASE_CONFIG!.protocol;
const STATE_FORMAT = RELEASE_CONFIG!.stateFormat;

async function fixture(withFile = true) {
  const dir = await mkdtemp(join(tmpdir(), "bakery-worker-build-"));
  const keyFile = join(dir, "secrets.key");
  await writeFile(keyFile, new Uint8Array(32).fill(7), { mode: 0o600 });
  const buildDir = join(dir, "build");
  await mkdir(buildDir);
  if (withFile) {
    await writeFile(join(buildDir, "bakery-worker"), BODY, { mode: 0o755 });
    await writeFile(join(buildDir, "bakery-worker.version"), `${VERSION}\n`);
  }
  let now = NOW;
  const builds = createWorkerBuilds({
    directory: buildDir,
    secretsKey: { file: keyFile, keyId: "test-key" },
    now: () => now,
  });
  return {
    dir,
    buildDir,
    builds,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

function routes(builds: WorkerBuilds) {
  const app = new Hono();
  app.get(
    "/v1/worker/build/manifest.json",
    (context) => workerBuildManifestRoute(context, builds),
  );
  app.get(
    "/v1/worker/build/bakery-worker",
    (context) => workerBuildFileRoute(context, builds),
  );
  app.get(
    "/v1/worker/link.tgz",
    async (context) => workerLinkTarballRoute(context, await builds.linkInfo()),
  );
  return app;
}

function serverFetch(app: Hono) {
  const urls: string[] = [];
  return {
    urls,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      return await app.request(url, init);
    }) as typeof fetch,
  };
}

async function refusal(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
  } catch (error) {
    assert(error instanceof BootstrapError, `a BootstrapError, got ${error}`);
    return error.code;
  }
  return "no error";
}

const HOST_CONFIG = { protocol: PROTOCOL, stateFormat: STATE_FORMAT };

test("the build signing key is derived the same way every time from the secrets key", () => {
  const first = deriveWorkerBuildKey(new Uint8Array(32).fill(7));
  const again = deriveWorkerBuildKey(new Uint8Array(32).fill(7));
  const other = deriveWorkerBuildKey(new Uint8Array(32).fill(8));
  assertEquals(first.publicKey, again.publicKey);
  assertEquals(first.keyId, again.keyId);
  assert(/^build-[0-9a-f]{16}$/.test(first.keyId), first.keyId);
  assertEquals(Buffer.from(first.publicKey, "base64").byteLength, 32);
  assert(first.publicKey !== other.publicKey);
  assert(first.keyId !== other.keyId);
});

test("the served manifest verifies for both linux targets and is re-signed after a day", async () => {
  const { dir, builds, advance } = await fixture();
  try {
    const info = await builds.linkInfo();
    assert(info !== null);
    assertEquals(info.version, VERSION);
    assertEquals(info.rootSetup, ROOT_SETUP_LEVEL);
    assertEquals(await builds.current(), {
      version: VERSION,
      keyId: info.keyId,
    });
    const signed = await builds.manifest();
    assert(signed !== null);
    for (const target of ["linux-x64", "linux-arm64"]) {
      const manifest = verifySignedManifest(signed.text, {
        trustRoot: [{ keyId: info.keyId, publicKey: info.publicKey }],
        release: VERSION,
        target,
        now: NOW,
        protocol: PROTOCOL,
        stateFormat: STATE_FORMAT,
      });
      assertEquals(manifest.file, "bakery-worker");
      assertEquals(manifest.size, BODY.byteLength);
      assertEquals(
        Date.parse(manifest.expiresAt) - NOW.getTime(),
        90 * 24 * 60 * 60 * 1000,
      );
    }
    advance(60 * 60 * 1000);
    assertEquals((await builds.manifest())!.etag, signed.etag);
    advance(24 * 60 * 60 * 1000);
    assert((await builds.manifest())!.etag !== signed.etag);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("without a worker file the build routes answer 404 and link.tgz carries no build.json", async () => {
  const { dir, builds } = await fixture(false);
  try {
    const app = routes(builds);
    for (
      const path of [
        "/v1/worker/build/manifest.json",
        "/v1/worker/build/bakery-worker",
      ]
    ) {
      const response = await app.request(`${SERVER}${path}`);
      assertEquals(response.status, 404);
      assertEquals(await response.json(), {
        error: "worker_build_unavailable",
      });
    }
    assertEquals(await builds.current(), null);
    const tarball = await app.request(`${SERVER}/v1/worker/link.tgz`);
    const tar = gunzipSync(new Uint8Array(await tarball.arrayBuffer()));
    assert(!Buffer.from(tar).includes("package/build.json"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("link.tgz carries build.json with the build version and public key", async () => {
  const { dir, builds } = await fixture();
  try {
    const app = routes(builds);
    const info = (await builds.linkInfo())!;
    const response = await app.request(`${SERVER}/v1/worker/link.tgz`);
    assertEquals(response.status, 200);
    const tar = Buffer.from(
      gunzipSync(new Uint8Array(await response.arrayBuffer())),
    );
    const at = tar.indexOf("package/build.json");
    assert(at >= 0, "build.json is in the tarball");
    const data = tar.subarray(at + 512, at + 1024).toString("utf8");
    assertEquals(JSON.parse(data.slice(0, data.indexOf("\n"))), {
      version: info.version,
      keyId: info.keyId,
      publicKey: info.publicKey,
    });
    const etag = response.headers.get("etag");
    const plain = workerLinkTarballRoute(
      { req: { header: () => undefined } } as never,
      null,
    );
    assert(etag !== plain.headers.get("etag"));
    const file = await app.request(`${SERVER}/v1/worker/build/bakery-worker`);
    assertEquals(file.headers.get("cache-control"), "public, max-age=60");
    assertEquals(new Uint8Array(await file.arrayBuffer()), BODY);
    const again = await app.request(
      `${SERVER}/v1/worker/build/bakery-worker`,
      { headers: { "if-none-match": file.headers.get("etag")! } },
    );
    assertEquals(again.status, 304);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("link installs the server's build from --server and pins its key", async () => {
  const { dir, builds } = await fixture();
  try {
    const network = serverFetch(routes(builds));
    const build = (await builds.linkInfo())!;
    const root = join(dir, "root");
    const installed = await installForLink({
      root,
      host: {
        config: { ...HOST_CONFIG, origin: SERVER, trustRoot: [] },
        platform: "linux",
        arch: "arm64",
      },
      fetch: network.fetch,
      now: NOW,
      server: SERVER,
      build,
    });
    assertEquals(installed, VERSION);
    assertEquals(network.urls, [
      `${SERVER}/v1/worker/build/manifest.json`,
      `${SERVER}/v1/worker/build/bakery-worker`,
    ]);
    assertEquals(
      new Uint8Array(await readFile(join(root, "current", "bakery-worker"))),
      BODY,
    );
    assertEquals(await readBuildTrust(root), {
      serverOrigin: SERVER,
      keyId: build.keyId,
      publicKey: build.publicKey,
    });
    assertEquals(
      (await stat(join(root, "trust", "build-trust.json"))).mode & 0o777,
      0o600,
    );
    assertEquals(
      verifySignedManifest(
        await readFile(join(root, "current", "signed-manifest.json"), "utf8"),
        {
          trustRoot: [{ keyId: build.keyId, publicKey: build.publicKey }],
          release: VERSION,
          target: "linux-x64",
          now: NOW,
          protocol: HOST_CONFIG.protocol,
          stateFormat: HOST_CONFIG.stateFormat,
        },
      ).release,
      VERSION,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a manifest signed by a different key is refused and nothing is pinned", async () => {
  const { dir, builds } = await fixture();
  try {
    const build = (await builds.linkInfo())!;
    const { privateKey } = generateKeyPairSync("ed25519");
    const forged = signWorkerBuildManifest(
      { privateKey, publicKey: build.publicKey, keyId: build.keyId },
      {
        version: VERSION,
        size: BODY.byteLength,
        sha256: "0".repeat(64),
        issuedAt: NOW,
        protocol: PROTOCOL,
        stateFormat: STATE_FORMAT,
      },
    );
    const other = deriveWorkerBuildKey(new Uint8Array(32).fill(9));
    const strange = signWorkerBuildManifest(other, {
      version: VERSION,
      size: BODY.byteLength,
      sha256: "0".repeat(64),
      issuedAt: NOW,
      protocol: PROTOCOL,
      stateFormat: STATE_FORMAT,
    });
    for (
      const [manifest, code] of [
        [forged, "MANIFEST_SIGNATURE_INVALID"],
        [strange, "MANIFEST_KEY_UNKNOWN"],
      ] as const
    ) {
      const root = join(dir, code);
      const app = new Hono();
      app.get("/v1/worker/build/manifest.json", () => new Response(manifest));
      app.get("/v1/worker/build/bakery-worker", () => new Response(BODY));
      assertEquals(
        await refusal(() =>
          installFromServerBuild({
            root,
            server: SERVER,
            build,
            config: HOST_CONFIG,
            fetch: serverFetch(app).fetch,
            now: NOW,
            platform: "linux",
            arch: "x64",
          })
        ),
        code,
      );
      assertEquals(await readBuildTrust(root), null);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a redirect from the server's build route is refused", async () => {
  const { dir, builds } = await fixture();
  try {
    const build = (await builds.linkInfo())!;
    const app = new Hono();
    app.get(
      "/v1/worker/build/manifest.json",
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "/v1/worker/build/elsewhere.json" },
        }),
    );
    assertEquals(
      await refusal(() =>
        installFromServerBuild({
          root: join(dir, "root"),
          server: SERVER,
          build,
          config: HOST_CONFIG,
          fetch: serverFetch(app).fetch,
          now: NOW,
          platform: "linux",
          arch: "x64",
        })
      ),
      "DOWNLOAD_REDIRECT_REFUSED",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a server without a build sends link back to the published release", async () => {
  const { dir, builds } = await fixture();
  try {
    const build = (await builds.linkInfo())!;
    const empty = new Hono();
    const network = serverFetch(empty);
    const config: ReleaseConfig = {
      release: "1.2.3",
      origin: SERVER,
      trustRoot: [],
      ...HOST_CONFIG,
    };
    const code = await installForLink({
      root: join(dir, "root"),
      host: { config, platform: "linux", arch: "x64" },
      fetch: network.fetch,
      now: NOW,
      server: SERVER,
      build,
    }).then(() => "installed", (error: Error) => error.name);
    assertEquals(code, "LinkStepFailed");
    assertEquals(network.urls, [
      `${SERVER}/v1/worker/build/manifest.json`,
      `${SERVER}/releases/1.2.3/manifest.json`,
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const LINK_BINDING = {
  version: 1,
  enrollmentId: null,
  serverOrigin: SERVER,
  organizationName: "Acme",
  name: "box",
  os: "linux",
  architecture: "x64",
  slots: 1,
  capabilities: [],
  boundAt: NOW.toISOString(),
} as never;
const LINK_SOURCE = "/home/someone/.local/share/bakery-worker";
const SOURCE_PIN = `'${LINK_SOURCE}/trust/build-trust.json'`;

test("a link with a server build refuses before changing anything when the pin is missing", () => {
  const script = linuxLinkScript(
    LINK_BINDING,
    LINK_SOURCE,
    "/usr/bin/node",
    null,
    true,
  );
  const lines = script.split("\n");
  const guard = lines.indexOf(
    `[ -f ${SOURCE_PIN} ] || exit ${BUILD_TRUST_MISSING_EXIT}`,
  );
  assert(guard > 0, script);
  assert(
    lines.slice(0, guard).every((line) =>
      !/useradd|install |cp |chown|rm |systemctl (enable|restart)/.test(line)
    ),
    script,
  );
  assertEquals(BUILD_TRUST_MISSING_EXIT, 85);
  assert(!script.includes(`if [ -f ${SOURCE_PIN} ]`), script);
});

test("a link without a server build installs from a GitHub release with no pin and removes any old one", () => {
  const script = linuxLinkScript(LINK_BINDING, LINK_SOURCE, "/usr/bin/node");
  assert(!script.includes(SOURCE_PIN), script);
  assert(!script.includes(`exit ${BUILD_TRUST_MISSING_EXIT}`), script);
  assert(
    script.split("\n").includes("rm -f '/etc/bakery-worker/build-trust.json'"),
    script,
  );
});

test("the Linux link script carries the build pin into the service state", () => {
  const script = linuxLinkScript(
    LINK_BINDING,
    LINK_SOURCE,
    "/usr/bin/node",
    null,
    true,
  );
  assert(
    script.split("\n").includes(
      `install -m 0644 -o root -g root ${SOURCE_PIN} '/etc/bakery-worker/build-trust.json'`,
    ),
    script,
  );
  const lines = script.split("\n");
  const chownAll = lines.indexOf(
    "chown -R bakery-worker:bakery-worker '/var/lib/bakery-worker'",
  );
  const trustDirectory = lines.indexOf(
    "install --directory --owner root --group root --mode 0755 /usr/lib/bakery-worker /etc/bakery-worker",
  );
  const trustFile = lines.findIndex((line) =>
    line.includes(
      "install -m 0644 -o root -g root '/home/someone/.local/share/bakery-worker/trust/build-trust.json'",
    )
  );
  const starter = lines.findIndex((line) =>
    line.includes(
      "install -m 0755 -o root -g root /dev/stdin '/usr/lib/bakery-worker/bakery-worker-start'",
    )
  );
  assert(chownAll >= 0, script);
  assert(trustDirectory > chownAll, script);
  assert(trustFile > chownAll, script);
  assert(starter > chownAll, script);
  assert(
    script.includes(
      "install -m 0755 -o root -g root /dev/stdin '/usr/lib/bakery-worker/bakery-worker-start'",
    ),
    script,
  );
  assert(
    script.includes("ExecStart=/usr/lib/bakery-worker/bakery-worker-start"),
    script,
  );
  assert(script.includes("root='/var/lib/bakery-worker'"), script);
  assert(script.includes("pin='/etc/bakery-worker/build-trust.json'"), script);
  assert(
    lines.includes(
      "rm -rf '/var/lib/bakery-worker/trust' '/var/lib/bakery-worker/bakery-worker-start'",
    ),
    script,
  );
  assert(!script.includes("/var/lib/bakery-worker/trust/build-trust.json"));
});

test("the server start script passes the worker build directory through and lets the server read it", async () => {
  const script = await readFile(
    new URL("../../apps/server/scripts/run-main.sh", import.meta.url),
    "utf8",
  );
  const allowed = /readonly allowed_names=\(([^)]*)\)/.exec(script)?.[1] ?? "";
  assert(allowed.split(/\s+/).includes("BAKERY_WORKER_BUILD_DIR"));
  const readable = /for path_name in ([^;]*); do/.exec(script)?.[1] ?? "";
  assert(readable.split(/\s+/).includes("BAKERY_WORKER_BUILD_DIR"));
});

test("a heartbeat from an idle worker gets the build and records its own update state while another worker is busy", async () => {
  const { dir, builds } = await fixture();
  try {
    const link = await builds.linkInfo();
    assert(link !== null);
    const recorded: Array<{ host: unknown; params: unknown[] }> = [];
    const beat = async (
      hostId: string,
      input: Record<string, unknown>,
    ) => {
      const transaction = {
        query: (sql: string, params: unknown[] = []) => {
          if (sql.includes("clock_timestamp")) {
            return Promise.resolve({ rows: [{ now: NOW }], rowCount: 1 });
          }
          if (sql.includes("update bakery.worker_hosts")) {
            recorded.push({ host: params[0], params });
            return Promise.resolve({
              rows: [{ inventory_revision: 1 }],
              rowCount: 1,
            });
          }
          return Promise.resolve({ rows: [], rowCount: 0 });
        },
      };
      const repository = createHeartbeatRepository(transaction as never);
      const result = await repository.heartbeat({
        identity: {
          tokenHash: "hash",
          host: {
            id: hostId,
            organizationId: "org",
            principalId: "principal",
            workerSessionId: null,
            workerSessionGeneration: "0",
          },
        } as never,
        input: { workerHostId: hostId, ...input } as never,
        idempotencyKey: `key-${hostId}`,
        requestDigest: `digest-${hostId}`,
        protocolVersion: 2,
        metadata: { requestId: "request", traceId: "trace" } as never,
        makeResponse: (value) => ({ ...(value as object), workerBuild: link }),
      });
      return JSON.parse(result.body);
    };
    const busy = await beat("worker-b", {
      activeAttemptIds: ["attempt-1"],
      workerVersion: "old",
      workerUpdate: {
        state: "waiting_for_idle",
        targetVersion: VERSION,
        detail: "attempt-1",
      },
    });
    const idle = await beat("worker-a", {
      activeAttemptIds: [],
      workerVersion: "old",
      workerUpdate: { state: "downloading", targetVersion: VERSION },
    });
    assertEquals(idle.workerBuild, link);
    assertEquals(busy.workerBuild, link);
    assertEquals(
      recorded.map(({ params }) => [params[0], params[3], params[5]]),
      [
        ["worker-b", "waiting_for_idle", "attempt-1"],
        ["worker-a", "downloading", null],
      ],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the machine read carries workerVersion equal to serverWorkerVersion once the restarted worker heartbeats", async () => {
  const { dir, buildDir } = await fixture();
  try {
    serveWorkerBuilds({
      directory: buildDir,
      secretsKey: { file: join(dir, "secrets.key"), keyId: "test-key" },
      now: () => NOW,
    });
    let stored: string | null = "old";
    const row = () => ({
      id: "00000000-0000-4000-8000-000000000001",
      organization_id: "00000000-0000-4000-8000-000000000002",
      principal_id: "00000000-0000-4000-8000-000000000003",
      name: "worker",
      os: "linux",
      architecture: "x64",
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
      worker_version: stored,
      worker_update_state: null,
      worker_update_target: null,
      worker_update_detail: null,
      worker_update_reason: null,
      worker_update_at: null,
    });
    const transaction = {
      query: (sql: string, params: unknown[] = []) => {
        if (sql.includes("clock_timestamp")) {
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
          return Promise.resolve({ rows: [{ now: NOW }], rowCount: 1 });
        }
        if (sql.includes("update bakery.worker_hosts")) {
          stored = (params[2] as string | null) ?? stored;
          return Promise.resolve({
            rows: [{ inventory_revision: 1 }],
            rowCount: 1,
          });
        }
        if (sql.includes("count(*)::int as count")) {
          return Promise.resolve({ rows: [{ count: 0 }], rowCount: 1 });
        }
        return Promise.resolve({ rows: [], rowCount: 0 });
      },
    };
    const before = await safeWorkerProjection(
      transaction as never,
      "00000000-0000-4000-8000-000000000001",
    );
    assertEquals(before?.workerVersion, "old");
    assertEquals(before?.serverWorkerVersion, VERSION);
    await createHeartbeatRepository(transaction as never).heartbeat({
      identity: {
        tokenHash: "hash",
        host: {
          id: "00000000-0000-4000-8000-000000000001",
          organizationId: "00000000-0000-4000-8000-000000000002",
          principalId: "00000000-0000-4000-8000-000000000003",
          workerSessionId: null,
          workerSessionGeneration: "0",
        },
      } as never,
      input: {
        workerHostId: "00000000-0000-4000-8000-000000000001",
        activeAttemptIds: [],
        workerVersion: VERSION,
      } as never,
      idempotencyKey: "key",
      requestDigest: "digest",
      protocolVersion: 2,
      metadata: { requestId: "request", traceId: "trace" } as never,
      makeResponse: (value) => value as never,
    });
    const after = await safeWorkerProjection(
      transaction as never,
      "00000000-0000-4000-8000-000000000001",
    );
    assertEquals(after?.workerVersion, VERSION);
    assertEquals(after?.workerVersion, after?.serverWorkerVersion);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the app role may record the worker version and update state a heartbeat reports", async () => {
  const migration = await readFile(
    new URL(
      "../../apps/server/src/modules/work/migrations/bakery/0434_worker_version_and_update.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const grant =
    /grant update \(([^)]*)\)\s+on bakery\.worker_hosts\s+to bakery_app;/i
      .exec(migration)?.[1] ?? "";
  assertEquals(grant.split(",").map((column) => column.trim()).sort(), [
    "worker_update_at",
    "worker_update_detail",
    "worker_update_reason",
    "worker_update_state",
    "worker_update_target",
    "worker_version",
  ]);
});
