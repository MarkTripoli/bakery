import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readFile,
  readlink,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import {
  buildTrustPath,
  readBuildTrustFile,
} from "../../../packages/worker-bootstrap/src/build-trust.ts";
import {
  CANDIDATE_FILE,
  ROLLED_BACK_INTEGRITY,
  SIGNED_MANIFEST_FILE,
  STAGING_DIRECTORY,
  UPDATE_REQUEST_FILE,
  UPDATE_ROLLED_BACK_FILE,
  UPDATE_TRIAL_FILE,
  workerStartPath,
} from "../../../packages/worker-bootstrap/src/worker-start.ts";
import {
  detectTarget,
  type VerifiedManifest,
  verifySignedManifest,
} from "../../../packages/worker-bootstrap/src/manifest.ts";
import { WORKER_BUILD_VERSION } from "../../../packages/config/src/worker-build.ts";
import { BootstrapError } from "../../../packages/worker-bootstrap/src/errors.ts";
import { ROOT_SETUP_FILE } from "../../../packages/worker-bootstrap/src/service-bwrap.ts";

export {
  ROOT_SETUP_FILE,
  UPDATE_REQUEST_FILE,
  UPDATE_ROLLED_BACK_FILE,
  UPDATE_TRIAL_FILE,
};
export const SELF_CHECK_CANDIDATE = CANDIDATE_FILE;
export const ROLLED_BACK_INTEGRITY_DETAIL =
  "The new release failed its integrity check";
export const SELF_CHECK_TIMEOUT_MS = 60_000;
export const UPDATE_RETRY_AFTER_MS = 5 * 60_000;
export const KEY_CHANGED_MESSAGE =
  "The Bakery server signing key changed: link this machine again to get updates";

const CHECKOUT_REFUSED_FILE = "update-refused.json";
const MANIFEST_PATH = "/v1/worker/build/manifest.json";
const FILE_PATH = "/v1/worker/build/bakery-worker";
const MAX_MANIFEST_BYTES = 128 * 1024;
const MAX_RECORD_BYTES = 4 * 1024;
const RELEASE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export type WorkerUpdateState =
  | "current"
  | "waiting_for_idle"
  | "downloading"
  | "restarting"
  | "failed"
  | "rolled_back"
  | "key_changed"
  | "needs_relink"
  | "needs_update";

export type WorkerUpdateReport = Readonly<{
  state: WorkerUpdateState;
  targetVersion?: string;
  detail?: string;
  reason?: WorkerRollbackReason;
}>;

export type WorkerRollbackReason = "integrity" | "start_failed";

export type ServerWorkerBuild = Readonly<{
  version: string;
  keyId: string;
  publicKey: string;
  rootSetup?: number;
}>;

export type ManagedRoot = Readonly<{ root: string; currentName: string }>;

export type WorkerUpdateEnvironment = Readonly<{
  stateDir: string;
  serverUrl: string;
  version: string;
  platform: string;
  arch: string;
  autoUpdate?: string;
  buildTrustFile?: string;
  startPath?: string;
  checkoutCommit?: string;
  protocol: number;
  fetch: typeof fetch;
  now: () => Date;
  selfCheck: (binaryPath: string) => Promise<boolean>;
  log: (line: string) => void;
}>;

export type WorkerUpdateHost = Readonly<{
  isIdle: () => boolean;
  beginRestart: () => Promise<boolean>;
  endRestart: () => Promise<void>;
  restart: () => void;
}>;

export type WorkerUpdater = Readonly<{
  report: () => WorkerUpdateReport;
  claimsClosed: () => boolean;
  accept: (build: ServerWorkerBuild | null | undefined) => Promise<void>;
}>;

type ReleaseRecord = Readonly<{
  stateFormat: number;
}>;

class UpdateRefused extends Error {
  readonly detail: string;

  constructor(detail: string) {
    super(detail);
    this.detail = detail;
  }
}

function errnoOf(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

async function readSmallJson(path: string): Promise<unknown> {
  const text = await readFile(path, "utf8").catch((error) => {
    if (errnoOf(error) === "ENOENT") return null;
    throw error;
  });
  if (text === null || text.length > MAX_RECORD_BYTES) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export async function managedRoot(
  stateDir: string,
  startPath?: string,
): Promise<ManagedRoot | null> {
  const root = dirname(stateDir);
  const current = join(root, "current");
  const info = await lstat(current).catch(() => null);
  if (!info?.isSymbolicLink()) return null;
  const start = await lstat(startPath ?? workerStartPath(root)).catch(() =>
    null
  );
  if (!start?.isFile()) return null;
  const target = await readlink(current);
  const resolved = isAbsolute(target) ? target : join(root, target);
  const inside = relative(join(root, "releases"), resolved);
  if (
    inside === "" || inside.startsWith("..") || isAbsolute(inside) ||
    inside.includes("/") || !RELEASE_NAME.test(inside)
  ) return null;
  return { root, currentName: inside };
}

export type RolledBackRelease = Readonly<{
  version: string;
  failedIntegrity: boolean;
}>;

export async function readRolledBackRelease(
  stateDir: string,
): Promise<RolledBackRelease | null> {
  const body = recordOf(
    await readSmallJson(join(stateDir, UPDATE_ROLLED_BACK_FILE)),
  );
  return typeof body?.version === "string"
    ? {
      version: body.version,
      failedIntegrity: body.reason === ROLLED_BACK_INTEGRITY,
    }
    : null;
}

export async function readRootSetupLevel(root: string): Promise<number> {
  const body = recordOf(await readSmallJson(join(root, ROOT_SETUP_FILE)));
  return typeof body?.level === "number" && Number.isInteger(body.level)
    ? body.level
    : 0;
}

export async function confirmUpdateTrial(stateDir: string): Promise<void> {
  await rm(join(stateDir, UPDATE_TRIAL_FILE), { force: true });
}

async function writeAtomically(path: string, text: string): Promise<void> {
  const staged = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(staged, text, { mode: 0o644, flag: "wx" });
    await rename(staged, path);
  } catch (error) {
    await rm(staged, { force: true });
    throw error;
  }
}

async function readBounded(
  response: Response,
  limit: number,
): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) throw new UpdateRefused("The server sent an empty answer");
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new UpdateRefused("The download was larger than its signed size");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

async function fetchFromServer(
  env: WorkerUpdateEnvironment,
  origin: string,
  path: string,
  limit: number,
): Promise<Uint8Array> {
  const url = new URL(path, origin);
  if (url.origin !== origin) {
    throw new UpdateRefused("The download address left the Bakery server");
  }
  const response = await env.fetch(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(5 * 60_000),
  });
  if (
    response.status !== 200 || response.redirected ||
    (response.url !== "" && new URL(response.url).origin !== origin)
  ) {
    await response.body?.cancel().catch(() => undefined);
    throw new UpdateRefused(
      `The Bakery server answered ${response.status} for the worker build`,
    );
  }
  return await readBounded(response, limit);
}

function failureDetail(error: unknown): string {
  if (error instanceof UpdateRefused) return error.detail;
  if (error instanceof BootstrapError) {
    switch (error.code) {
      case "MANIFEST_SIGNATURE_INVALID":
      case "MANIFEST_KEY_UNKNOWN":
        return "The build was not signed by this server's key";
      case "MANIFEST_EXPIRED":
      case "MANIFEST_NOT_YET_VALID":
        return "The build manifest is out of date; check this machine's clock";
      case "MANIFEST_RELEASE_MISMATCH":
        return "The server's manifest names a different version";
      case "MANIFEST_PROTOCOL_INCOMPATIBLE":
      case "MANIFEST_STATE_FORMAT_INCOMPATIBLE":
        return "The new build cannot run with this machine's saved state";
      case "MANIFEST_TARGET_UNSUPPORTED":
        return "The new build does not support this machine";
      default:
        return "The build manifest could not be read";
    }
  }
  return "The update could not be written to this machine";
}

async function currentStateFormat(
  root: string,
  currentName: string,
): Promise<number> {
  const record = recordOf(
    await readSmallJson(join(root, "releases", currentName, "release.json")),
  ) as ReleaseRecord | null;
  return typeof record?.stateFormat === "number" ? record.stateFormat : 1;
}

async function stageRelease(
  env: WorkerUpdateEnvironment,
  managed: ManagedRoot,
  origin: string,
  build: ServerWorkerBuild,
  trust: Readonly<{ keyId: string; publicKey: string }>,
): Promise<{ name: string; binaryPath: string }> {
  const target = detectTarget(env.platform, env.arch);
  if (target === null) {
    throw new UpdateRefused("This machine's platform cannot update itself");
  }
  const signed = new TextDecoder("utf-8", { fatal: true }).decode(
    await fetchFromServer(env, origin, MANIFEST_PATH, MAX_MANIFEST_BYTES),
  );
  const manifest: VerifiedManifest = verifySignedManifest(signed, {
    trustRoot: [trust],
    release: build.version,
    target,
    now: env.now(),
    protocol: env.protocol,
    stateFormat: await currentStateFormat(managed.root, managed.currentName),
  });
  const name = `${manifest.release}-${manifest.target}`;
  if (!RELEASE_NAME.test(name) || name === managed.currentName) {
    throw new UpdateRefused("The new build has the running release's name");
  }
  const bytes = await fetchFromServer(env, origin, FILE_PATH, manifest.size);
  if (bytes.byteLength !== manifest.size) {
    throw new UpdateRefused("The download did not match its signed size");
  }
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== manifest.sha256) {
    throw new UpdateRefused("The download did not match its signed digest");
  }
  const staging = join(managed.root, STAGING_DIRECTORY);
  await mkdir(staging, { recursive: true, mode: 0o755 });
  const work = join(staging, randomBytes(8).toString("hex"));
  await mkdir(work, { mode: 0o700 });
  try {
    await writeFile(join(work, "bakery-worker"), bytes, {
      mode: 0o755,
      flag: "wx",
    });
    await chmod(join(work, "bakery-worker"), 0o755);
    await writeFile(
      join(work, "release.json"),
      JSON.stringify(
        {
          release: manifest.release,
          target: manifest.target,
          file: manifest.file,
          size: manifest.size,
          sha256: manifest.sha256,
          keyId: manifest.keyId,
          stateFormat: manifest.stateFormat,
          protocol: { ...manifest.protocol },
          installedAt: env.now().toISOString(),
        },
        null,
        2,
      ) + "\n",
      { mode: 0o644, flag: "wx" },
    );
    await writeFile(join(work, SIGNED_MANIFEST_FILE), signed, {
      mode: 0o644,
      flag: "wx",
    });
    await chmod(work, 0o755);
    const releaseDir = join(staging, name);
    await rm(releaseDir, { recursive: true, force: true });
    await rename(work, releaseDir);
    return { name, binaryPath: join(releaseDir, "bakery-worker") };
  } catch (error) {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

async function placeCandidate(
  root: string,
  binaryPath: string,
): Promise<string> {
  const candidate = join(root, SELF_CHECK_CANDIDATE);
  await mkdir(dirname(candidate), { recursive: true, mode: 0o755 });
  const pending = `${candidate}.${randomBytes(6).toString("hex")}`;
  try {
    await copyFile(binaryPath, pending);
    await chmod(pending, 0o755);
    await rename(pending, candidate);
  } catch (error) {
    await rm(pending, { force: true });
    throw error;
  }
  return candidate;
}

export function runSelfCheck(binaryPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      binaryPath,
      ["--self-check"],
      { timeout: SELF_CHECK_TIMEOUT_MS, killSignal: "SIGKILL" },
      (error) => resolve(error === null),
    );
  });
}

function checkoutTarget(version: string): string | null {
  return WORKER_BUILD_VERSION.test(version)
    ? version.slice(version.lastIndexOf(".") + 1)
    : null;
}

function createCheckoutUpdater(
  env: WorkerUpdateEnvironment,
  host: WorkerUpdateHost,
): WorkerUpdater {
  let report: WorkerUpdateReport = { state: "current" };
  let closed = false;
  let busy = false;
  let failedVersion: string | null = null;
  let failedAt = 0;

  const settle = (next: WorkerUpdateReport) => {
    report = next;
    closed = next.state === "waiting_for_idle" ||
      next.state === "restarting";
  };

  const fail = (target: string, detail: string) => {
    failedVersion = target;
    failedAt = env.now().getTime();
    settle({ state: "failed", targetVersion: target, detail });
  };

  const step = async (build: ServerWorkerBuild | null | undefined) => {
    if (!build || build.version === env.version) {
      settle({ state: "current" });
      return;
    }
    const target = build.version;
    const commit = checkoutTarget(target);
    if (commit === null) {
      fail(target, "The server's worker build is not a checkout build");
      return;
    }
    const refused = recordOf(
      await readSmallJson(join(env.stateDir, CHECKOUT_REFUSED_FILE)),
    );
    const refusedAt = refused?.at;
    const refusedRecently = typeof refusedAt === "number" &&
      env.now().getTime() - refusedAt * 1000 < UPDATE_RETRY_AFTER_MS;
    if (refused?.checkout === commit && refusedRecently) {
      const detail = typeof refused.detail === "string"
        ? refused.detail
        : "The checkout could not be updated";
      settle({ state: "failed", targetVersion: target, detail });
      return;
    }
    if (failedVersion === target) {
      if (env.now().getTime() - failedAt < UPDATE_RETRY_AFTER_MS) return;
      failedVersion = null;
    }
    if (!host.isIdle() || !(await host.beginRestart())) {
      settle({ state: "waiting_for_idle", targetVersion: target });
      return;
    }
    const requestPath = join(env.stateDir, UPDATE_REQUEST_FILE);
    try {
      await writeAtomically(
        requestPath,
        JSON.stringify({ checkout: commit }) + "\n",
      );
    } catch (error) {
      await rm(requestPath, { force: true });
      fail(target, failureDetail(error).slice(0, 200));
      await host.endRestart();
      return;
    }
    settle({ state: "restarting", targetVersion: target });
    host.restart();
  };

  return {
    report: () => report,
    claimsClosed: () => closed,
    async accept(build) {
      if (
        build && build.version !== env.version &&
        failedVersion !== build.version
      ) closed = true;
      if (busy || report.state === "restarting") return;
      busy = true;
      try {
        await step(build);
      } catch (error) {
        settle({
          state: "failed",
          ...(build ? { targetVersion: build.version } : {}),
          detail: failureDetail(error).slice(0, 200),
        });
      } finally {
        busy = false;
      }
    },
  };
}

export async function createWorkerUpdater(
  env: WorkerUpdateEnvironment,
  host: WorkerUpdateHost,
): Promise<WorkerUpdater | null> {
  if (env.platform !== "linux" || env.autoUpdate === "off") return null;
  const managed = await managedRoot(env.stateDir, env.startPath);
  if (managed === null) {
    return env.checkoutCommit ? createCheckoutUpdater(env, host) : null;
  }
  const origin = new URL(env.serverUrl).origin;
  let report: WorkerUpdateReport = { state: "current" };
  let closed = false;
  let busy = false;
  let confirmed = false;
  let failedVersion: string | null = null;
  let failedAt = 0;
  let keyChangedFor: string | null = null;

  const settle = (next: WorkerUpdateReport) => {
    report = next;
    closed = next.state === "waiting_for_idle" ||
      next.state === "downloading" || next.state === "restarting";
  };

  const step = async (build: ServerWorkerBuild | null | undefined) => {
    if (!confirmed) {
      await confirmUpdateTrial(env.stateDir);
      confirmed = true;
    }
    if (!build || build.version === env.version) {
      keyChangedFor = null;
      settle({ state: "current" });
      return;
    }
    const target = build.version;
    const rolledBack = await readRolledBackRelease(env.stateDir);
    if (rolledBack?.version === target) {
      settle({
        state: "rolled_back",
        targetVersion: target,
        detail: rolledBack.failedIntegrity
          ? ROLLED_BACK_INTEGRITY_DETAIL
          : "The new release would not start",
        reason: rolledBack.failedIntegrity ? "integrity" : "start_failed",
      });
      return;
    }
    if (rolledBack !== null) {
      await rm(join(env.stateDir, UPDATE_ROLLED_BACK_FILE), { force: true });
    }
    if (failedVersion === target) {
      if (env.now().getTime() - failedAt < UPDATE_RETRY_AFTER_MS) return;
      failedVersion = null;
    }
    const trust = await readBuildTrustFile(
      env.buildTrustFile ?? buildTrustPath(managed.root),
    );
    if (trust === null) {
      settle({
        state: "needs_relink",
        targetVersion: target,
        detail: "This machine has no pinned build key",
      });
      return;
    }
    if (trust.serverOrigin !== origin || trust.keyId !== build.keyId) {
      const change = `${origin} ${build.keyId}`;
      if (keyChangedFor !== change) {
        keyChangedFor = change;
        env.log(KEY_CHANGED_MESSAGE);
      }
      settle({
        state: "key_changed",
        targetVersion: target,
        detail: "Link this machine again to get updates",
      });
      return;
    }
    keyChangedFor = null;
    if ((build.rootSetup ?? 0) > await readRootSetupLevel(managed.root)) {
      settle({
        state: "needs_relink",
        targetVersion: target,
        detail: "This update needs an administrator setup step",
      });
      return;
    }
    if (!host.isIdle()) {
      settle({ state: "waiting_for_idle", targetVersion: target });
      return;
    }
    settle({ state: "downloading", targetVersion: target });
    try {
      const staged = await stageRelease(env, managed, origin, build, trust);
      const candidate = await placeCandidate(managed.root, staged.binaryPath);
      if (!(await env.selfCheck(candidate))) {
        throw new UpdateRefused("The new release failed its self-check");
      }
      if (!(await host.beginRestart())) {
        settle({ state: "waiting_for_idle", targetVersion: target });
        return;
      }
      const requestPath = join(env.stateDir, UPDATE_REQUEST_FILE);
      try {
        await writeAtomically(
          requestPath,
          JSON.stringify({ to: staged.name }) + "\n",
        );
        settle({ state: "restarting", targetVersion: target });
      } catch (error) {
        await rm(requestPath, { force: true });
        failedVersion = target;
        failedAt = env.now().getTime();
        settle({
          state: "failed",
          targetVersion: target,
          detail: failureDetail(error).slice(0, 200),
        });
      } finally {
        host.restart();
      }
    } catch (error) {
      failedVersion = target;
      failedAt = env.now().getTime();
      settle({
        state: "failed",
        targetVersion: target,
        detail: failureDetail(error).slice(0, 200),
      });
    }
  };

  return {
    report: () => report,
    claimsClosed: () => closed,
    async accept(build) {
      if (
        build && build.version !== env.version &&
        failedVersion !== build.version
      ) closed = true;
      if (busy || report.state === "restarting") return;
      busy = true;
      try {
        await step(build);
      } catch (error) {
        settle({
          state: "failed",
          ...(build ? { targetVersion: build.version } : {}),
          detail: failureDetail(error).slice(0, 200),
        });
      } finally {
        busy = false;
      }
    },
  };
}
