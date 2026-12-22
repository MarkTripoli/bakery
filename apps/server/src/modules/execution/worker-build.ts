import { Buffer } from "node:buffer";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  type KeyObject,
  sign,
} from "node:crypto";
import { open, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { type Context } from "hono";
import { type SecretsKeyConfig, SecretsKeyConfigSchema } from "@bakery/config";
import {
  WORKER_BUILD_VERSION,
  workerBuildVersionOf,
} from "@bakery/config/worker-build";
import { RELEASE_CONFIG } from "../../../../../packages/worker-bootstrap/src/release-config.ts";
import { ROOT_SETUP_LEVEL } from "../../../../../packages/worker-bootstrap/src/service-bwrap.ts";

export const DEFAULT_WORKER_BUILD_DIRECTORY = "/workspace/.worker-build";
export const WORKER_BUILD_FILE = "bakery-worker";
export const WORKER_BUILD_VERSION_FILE = "bakery-worker.version";
export const WORKER_BUILD_SIGNING_INFO = "bakery/worker-build-signing/v1";
export const WORKER_BUILD_TARGETS = ["linux-x64", "linux-arm64"] as const;

const MANIFEST_VALID_MS = 90 * 24 * 60 * 60 * 1000;
const RESIGN_AFTER_MS = 24 * 60 * 60 * 1000;
const PKCS8_ED25519_PREFIX = Buffer.from(
  "302e020100300506032b657004220420",
  "hex",
);
const SPKI_ED25519_PREFIX_BYTES = 12;
const RELEASE_SHA = /^[0-9a-f]{12}/;

export type WorkerBuildKey = Readonly<{
  privateKey: KeyObject;
  publicKey: string;
  keyId: string;
}>;

export type WorkerBuildIdentity = Readonly<{ version: string; keyId: string }>;

export type WorkerBuildLinkInfo = Readonly<{
  version: string;
  keyId: string;
  publicKey: string;
  rootSetup: number;
}>;

export type WorkerBuildOptions = Readonly<{
  directory?: string;
  secretsKey?: SecretsKeyConfig;
  releaseShaFile?: string;
  now?: () => Date;
}>;

type LoadedFile = Readonly<{
  version: string;
  bytes: Uint8Array<ArrayBuffer>;
  sha256: string;
  modifiedMs: number;
}>;

type Signed = Readonly<{ text: string; etag: string; signedAtMs: number }>;

export type WorkerBuilds = Readonly<{
  current: () => Promise<WorkerBuildIdentity | null>;
  linkInfo: () => Promise<WorkerBuildLinkInfo | null>;
  manifest: () => Promise<Signed | null>;
  file: () => Promise<
    Readonly<{ bytes: Uint8Array<ArrayBuffer>; etag: string }> | null
  >;
}>;

export function deriveWorkerBuildKey(secret: Uint8Array): WorkerBuildKey {
  const seed = Buffer.from(
    hkdfSync(
      "sha256",
      secret,
      new Uint8Array(0),
      WORKER_BUILD_SIGNING_INFO,
      32,
    ),
  );
  const der = Buffer.concat([PKCS8_ED25519_PREFIX, seed]);
  seed.fill(0);
  const privateKey = createPrivateKey({
    key: der,
    format: "der",
    type: "pkcs8",
  });
  der.fill(0);
  const raw = createPublicKey(privateKey).export({
    format: "der",
    type: "spki",
  })
    .subarray(SPKI_ED25519_PREFIX_BYTES);
  return {
    privateKey,
    publicKey: raw.toString("base64"),
    keyId: `build-${
      createHash("sha256").update(raw).digest("hex").slice(0, 16)
    }`,
  };
}

export function signWorkerBuildManifest(
  key: WorkerBuildKey,
  input: Readonly<{
    version: string;
    size: number;
    sha256: string;
    issuedAt: Date;
    protocol: number;
    stateFormat: number;
  }>,
): string {
  const entry = {
    file: WORKER_BUILD_FILE,
    size: input.size,
    sha256: input.sha256,
  };
  const payload = Buffer.from(
    JSON.stringify({
      schema: 1,
      release: input.version,
      issuedAt: input.issuedAt.toISOString(),
      expiresAt: new Date(input.issuedAt.getTime() + MANIFEST_VALID_MS)
        .toISOString(),
      protocol: { min: input.protocol, max: input.protocol },
      stateFormat: input.stateFormat,
      targets: Object.fromEntries(
        WORKER_BUILD_TARGETS.map((target) => [target, entry]),
      ),
    }),
    "utf8",
  );
  return JSON.stringify({
    keyId: key.keyId,
    payload: payload.toString("base64"),
    signature: sign(null, payload, key.privateKey).toString("base64"),
  });
}

async function readSecret(
  config: SecretsKeyConfig | undefined,
): Promise<Uint8Array | null> {
  const parsed = SecretsKeyConfigSchema.safeParse(config);
  if (!parsed.success) return null;
  try {
    const file = await open(parsed.data.file, "r");
    try {
      if (!(await file.stat()).isFile()) return null;
      const bytes = new Uint8Array(33);
      let read = 0;
      while (read < bytes.length) {
        const { bytesRead } = await file.read(
          bytes,
          read,
          bytes.length - read,
          null,
        );
        if (bytesRead === 0) break;
        read += bytesRead;
      }
      if (read !== 32) {
        bytes.fill(0);
        return null;
      }
      return bytes.subarray(0, 32);
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

async function readText(path: string): Promise<string | null> {
  try {
    return (await readFile(path, "utf8")).trim();
  } catch {
    return null;
  }
}

async function buildVersion(
  directory: string,
  releaseShaFile: string,
  sha256: string,
): Promise<string> {
  const declared = await readText(join(directory, WORKER_BUILD_VERSION_FILE));
  if (declared !== null && WORKER_BUILD_VERSION.test(declared)) return declared;
  const releaseSha = (await readText(releaseShaFile))?.toLowerCase() ?? "";
  return workerBuildVersionOf(RELEASE_SHA.exec(releaseSha)?.[0] ?? sha256);
}

export function createWorkerBuilds(options: WorkerBuildOptions): WorkerBuilds {
  const directory = options.directory ?? DEFAULT_WORKER_BUILD_DIRECTORY;
  const releaseShaFile = options.releaseShaFile ??
    join(directory, "..", ".bakery-release-sha");
  const now = options.now ?? (() => new Date());
  let key: Promise<WorkerBuildKey | null> | undefined;
  let loaded: LoadedFile | null = null;
  let signed: (Signed & { for: LoadedFile }) | null = null;

  const signingKey = () => {
    key ??= readSecret(options.secretsKey).then((secret) => {
      if (secret === null) return null;
      try {
        return deriveWorkerBuildKey(secret);
      } finally {
        secret.fill(0);
      }
    });
    return key;
  };

  const loadFile = async (): Promise<LoadedFile | null> => {
    const path = join(directory, WORKER_BUILD_FILE);
    let modifiedMs: number;
    let size: number;
    try {
      const info = await stat(path);
      if (!info.isFile() || info.size === 0) return null;
      modifiedMs = info.mtimeMs;
      size = info.size;
    } catch {
      return null;
    }
    if (
      loaded !== null && loaded.modifiedMs === modifiedMs &&
      loaded.bytes.byteLength === size
    ) return loaded;
    const bytes = new Uint8Array(await readFile(path));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    loaded = {
      version: await buildVersion(directory, releaseShaFile, sha256),
      bytes,
      sha256,
      modifiedMs,
    };
    return loaded;
  };

  const available = async () => {
    const buildKey = await signingKey();
    if (buildKey === null || RELEASE_CONFIG === undefined) return null;
    const build = await loadFile();
    return build === null ? null : { buildKey, build, release: RELEASE_CONFIG };
  };

  return {
    current: async () => {
      const ready = await available();
      return ready === null
        ? null
        : { version: ready.build.version, keyId: ready.buildKey.keyId };
    },
    linkInfo: async () => {
      const ready = await available();
      return ready === null ? null : {
        version: ready.build.version,
        keyId: ready.buildKey.keyId,
        publicKey: ready.buildKey.publicKey,
        rootSetup: ROOT_SETUP_LEVEL,
      };
    },
    manifest: async () => {
      const ready = await available();
      if (ready === null) return null;
      const at = now();
      if (
        signed === null || signed.for !== ready.build ||
        at.getTime() - signed.signedAtMs >= RESIGN_AFTER_MS ||
        at.getTime() < signed.signedAtMs
      ) {
        const text = signWorkerBuildManifest(ready.buildKey, {
          version: ready.build.version,
          size: ready.build.bytes.byteLength,
          sha256: ready.build.sha256,
          issuedAt: at,
          protocol: ready.release.protocol,
          stateFormat: ready.release.stateFormat,
        });
        signed = {
          text,
          etag: `"${createHash("sha256").update(text).digest("hex")}"`,
          signedAtMs: at.getTime(),
          for: ready.build,
        };
      }
      return signed;
    },
    file: async () => {
      const ready = await available();
      return ready === null
        ? null
        : { bytes: ready.build.bytes, etag: `"${ready.build.sha256}"` };
    },
  };
}

let active: WorkerBuilds = createWorkerBuilds({});

export function serveWorkerBuilds(options: WorkerBuildOptions): WorkerBuilds {
  active = createWorkerBuilds(options);
  return active;
}

export async function currentWorkerBuild(): Promise<
  WorkerBuildIdentity | null
> {
  return await active.current();
}

export async function workerBuildLinkInfo(): Promise<
  WorkerBuildLinkInfo | null
> {
  return await active.linkInfo();
}

function unavailable(): Response {
  return Response.json({ error: "worker_build_unavailable" }, {
    status: 404,
    headers: { "cache-control": "no-store" },
  });
}

function cached(
  context: Context,
  body: Uint8Array<ArrayBuffer> | string,
  etag: string,
  contentType: string,
): Response {
  const headers = {
    "content-type": contentType,
    "cache-control": "public, max-age=60",
    etag,
  };
  if (context.req.header("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(body, { status: 200, headers });
}

export async function workerBuildManifestRoute(
  context: Context,
  builds: WorkerBuilds = active,
): Promise<Response> {
  const signed = await builds.manifest();
  return signed === null
    ? unavailable()
    : cached(context, signed.text, signed.etag, "application/json");
}

export async function workerBuildFileRoute(
  context: Context,
  builds: WorkerBuilds = active,
): Promise<Response> {
  const file = await builds.file();
  return file === null
    ? unavailable()
    : cached(context, file.bytes, file.etag, "application/octet-stream");
}
