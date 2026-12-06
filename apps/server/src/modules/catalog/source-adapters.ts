import { lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import type { SpawnedChild } from "@bakery/config/process";
import {
  fixedLauncherCommand,
  gitLauncherArgs,
  MAX_FETCH_BLOB_OBJECTS,
  SERVER_GIT_LAUNCHER,
} from "../../platform/server-exec.ts";
import type { JsonValue } from "@bakery/contracts/contracts";
import { canonicalJson } from "../../platform/canonical-json.ts";
import type { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import {
  createGuardedLookup,
  type HostResolver,
  isNeverPublicHostName,
  isNonPublicIp,
  nodeResolver,
  normalizeHost,
} from "../../platform/telemetry-destinations/address-policy.ts";
import {
  createPinnedFetch,
  isAddressRefusal,
  isIncompleteBody,
} from "../../platform/telemetry-destinations/pinned-fetch.ts";
import {
  parseGzipUstarArchive,
  type SkillArchiveFile,
  type SkillArchiveInventory,
  TarArchiveError,
} from "./tar-archive.ts";
import {
  MAX_DECODED_FILE_BYTES,
  MAX_MANIFEST_BYTES,
  MAX_PATH_LENGTH,
  MAX_UPLOAD_FILES,
  type ValidatedSkillVersion,
  validateLocalSkillVersion,
} from "./validation.ts";
import { unicodeDefaultCaseFold } from "./unicode-case-fold.ts";
import {
  deriveSkillMdManifest,
  SkillMdManifestInvalid,
} from "./skill-md-manifest.ts";

export const SKILL_SOURCE_TIMEOUT_MS = 30_000;
const MAX_GIT_TEXT_BYTES = 256 * 1024;
const MAX_GIT_HASH_BYTES = 129;
const MAX_ARCHIVE_BYTES = 12 * 1024 * 1024;
const GIT_OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const DIGEST = /^[0-9a-f]{64}$/;
export const MAX_GIT_ERROR_BYTES = 16 * 1024;
const GIT_REF_NOT_FOUND =
  /not our ref|couldn't find remote ref|no such remote ref/;

export async function readBoundedText(
  stream: ReadableStream<Uint8Array>,
  limit: number,
): Promise<string> {
  const kept: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    if (size >= limit) continue;
    const room = limit - size;
    const piece = chunk.byteLength > room ? chunk.subarray(0, room) : chunk;
    kept.push(piece);
    size += piece.byteLength;
  }
  return new TextDecoder().decode(concatenate(kept, size));
}

export const SKILL_SOURCE_GIT_ENVIRONMENT = Object.freeze({
  PATH: "/usr/bin:/bin",
  HOME: "/nonexistent",
  XDG_CONFIG_HOME: "/nonexistent",
  LC_ALL: "C",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
  GIT_ASKPASS: "/bin/false",
  SSH_ASKPASS: "/bin/false",
  GCM_INTERACTIVE: "never",
  GIT_ALLOW_PROTOCOL: "https",
  GIT_PROTOCOL_FROM_USER: "0",
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_NO_LAZY_FETCH: "1",
});

/** Test-only environment for the explicit loopback HTTP source injection. */
export const SKILL_SOURCE_GIT_LOOPBACK_ENVIRONMENT = Object.freeze({
  ...SKILL_SOURCE_GIT_ENVIRONMENT,
  GIT_ALLOW_PROTOCOL: "https:http",
});

export type SkillSourceType = "git" | "url";

export type SkillSourceFetchRequest = Readonly<{
  sourceType: SkillSourceType;
  locator: string;
  requestedRevision: string;
  path?: string;
  expectedSourceRevision?: string;
  signal?: AbortSignal;
}>;

export type SkillSourceProof = Readonly<{
  sourceType: SkillSourceType;
  normalizedLocator: string;
  requestedRevision: string;
  sourceRevision: string;
  sourceProofDigest: string;
  normalizedPath: string;
  inventory: SkillArchiveInventory;
}>;

export type ValidatedPinnedSkillSource = Readonly<{
  proof: SkillSourceProof;
  version: ValidatedSkillVersion;
}>;

export interface SkillSourceAdapter {
  fetchPinnedSource(
    request: SkillSourceFetchRequest,
  ): Promise<SkillSourceProof>;
}

export type SkillSourceAdapterErrorCode =
  | "SOURCE_HOST_NOT_FOUND"
  | "SOURCE_INVALID"
  | "SOURCE_LIMIT_EXCEEDED"
  | "SOURCE_ORIGIN_REJECTED"
  | "SOURCE_REVISION_MISMATCH"
  | "SOURCE_REVISION_NOT_FOUND"
  | "SOURCE_TIMEOUT"
  | "SOURCE_UNAVAILABLE";

export class SkillSourceAdapterError extends Error {
  readonly code: SkillSourceAdapterErrorCode;

  constructor(code: SkillSourceAdapterErrorCode) {
    super(code);
    this.name = "SkillSourceAdapterError";
    this.code = code;
  }
}

function fail(code: SkillSourceAdapterErrorCode): never {
  throw new SkillSourceAdapterError(code);
}

export type HttpSourceResponse = Readonly<{
  status: number;
  url: string;
  headers: Headers;
  body: ReadableStream<Uint8Array> | null;
}>;

export type HttpSourceFetch = (
  url: string,
  init: Readonly<{
    method: "GET";
    headers: Headers;
    redirect: "error";
    credentials: "omit";
    cache: "no-store";
    referrerPolicy: "no-referrer";
    signal: AbortSignal;
  }>,
) => Promise<HttpSourceResponse>;

export type GitCommandInvocation = Readonly<{
  executable: "/usr/bin/git";
  args: readonly string[];
  cwd: string;
  clearEnv: true;
  env: Readonly<Record<string, string>>;
  stdin: "null";
  stdout: "piped";
  stderr: "piped";
  stdoutLimit: number;
  signal: AbortSignal;
}>;

export interface GitCommandRunner {
  run(invocation: GitCommandInvocation): Promise<Uint8Array>;
}

type SkillSourceAdapterDependencies = Readonly<{
  httpFetch: HttpSourceFetch;
  gitRunner: GitCommandRunner;
  makeTempDirectory: () => Promise<string>;
  removeDirectory: (path: string) => Promise<void>;
  allowInsecureLoopback: boolean;
  resolveHost: HostResolver;
  publicAddressesOnly: boolean;
  timeoutMs: number;
}>;

function isLoopbackHostname(hostname: string): boolean {
  if (hostname === "localhost" || hostname === "[::1]" || hostname === "::1") {
    return true;
  }
  const match = hostname.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return false;
  return Number(match[1]) === 127 &&
    match.slice(1).every((part) => Number(part) >= 0 && Number(part) <= 255);
}

function hasAsciiControl(value: string, includeSpace = false): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (
      codePoint !== undefined &&
      (codePoint < (includeSpace ? 0x21 : 0x20) || codePoint === 0x7f)
    ) {
      return true;
    }
  }
  return false;
}

function normalizeLocator(
  value: string,
  allowInsecureLoopback: boolean,
): string {
  if (
    value.length === 0 || value.length > 2_048 || value.trim() !== value ||
    hasAsciiControl(value)
  ) {
    fail("SOURCE_ORIGIN_REJECTED");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fail("SOURCE_ORIGIN_REJECTED");
  }
  const secure = url.protocol === "https:" && url.port === "";
  const injectedLoopback = allowInsecureLoopback && url.protocol === "http:" &&
    isLoopbackHostname(url.hostname);
  if (
    (!secure && !injectedLoopback) || url.username !== "" ||
    url.password !== "" || url.search !== "" || url.hash !== "" ||
    url.hostname.endsWith(".") ||
    /%(?:00|2f|5c)/i.test(url.pathname)
  ) {
    fail("SOURCE_ORIGIN_REJECTED");
  }
  return url.href;
}

type AddressRules = Readonly<{
  resolveHost: HostResolver;
  publicAddressesOnly: boolean;
}>;

type ApprovedAddress = Readonly<{ curlResolve: string }>;

export async function approveAddress(
  rules: AddressRules,
  locator: string,
): Promise<ApprovedAddress> {
  const url = new URL(locator);
  const host = normalizeHost(url.hostname);
  if (rules.publicAddressesOnly && isNeverPublicHostName(host)) {
    fail("SOURCE_ORIGIN_REJECTED");
  }
  let addresses: readonly string[];
  if (isIP(host) !== 0) {
    addresses = [host];
  } else {
    try {
      addresses = await rules.resolveHost(host);
    } catch {
      return fail("SOURCE_HOST_NOT_FOUND");
    }
  }
  const [first] = addresses;
  if (first === undefined) fail("SOURCE_HOST_NOT_FOUND");
  if (rules.publicAddressesOnly && addresses.some(isNonPublicIp)) {
    fail("SOURCE_ORIGIN_REJECTED");
  }
  const port = url.port !== ""
    ? url.port
    : url.protocol === "http:"
    ? "80"
    : "443";
  const address = isIP(first) === 6 ? `[${first}]` : first;
  return Object.freeze({ curlResolve: `${url.hostname}:${port}:${address}` });
}

export type SkillSourceLocatorNormalizer = (value: string) => Promise<string>;

export function createSkillSourceLocatorNormalizer(
  resolveHost: HostResolver,
): SkillSourceLocatorNormalizer {
  return async (value) => {
    const locator = normalizeLocator(value, false);
    await approveAddress({ resolveHost, publicAddressesOnly: true }, locator);
    return locator;
  };
}

export const normalizeSkillSourceLocator = createSkillSourceLocatorNormalizer(
  nodeResolver,
);

const TEST_ENVIRONMENT_ADDRESS = "93.184.216.34";

export const normalizeSkillSourceLocatorWithoutLookup =
  createSkillSourceLocatorNormalizer(() =>
    Promise.resolve([TEST_ENVIRONMENT_ADDRESS])
  );

export const normalizeSkillSourceLocatorForTest: SkillSourceLocatorNormalizer =
  (value) => Promise.resolve(normalizeLocator(value, true));

export function normalizeSkillSourcePath(raw: string | undefined): string {
  return normalizeSourcePath(raw);
}

function normalizeSourcePath(raw: string | undefined): string {
  if (raw === undefined || raw === "") return "";
  if (raw.length > MAX_PATH_LENGTH) fail("SOURCE_INVALID");
  const path = raw.normalize("NFC");
  if (
    path.length === 0 || path.length > MAX_PATH_LENGTH ||
    path.startsWith("/") ||
    path.endsWith("/") || path.includes("\\") || path.includes("\0") ||
    path.includes("//") ||
    path.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    fail("SOURCE_INVALID");
  }
  return path;
}

function requireStrongEtag(value: string): string {
  if (
    value.length < 2 || value.length > 1_024 ||
    !/^"[\x21\x23-\x7e]*"$/.test(value)
  ) {
    fail("SOURCE_REVISION_MISMATCH");
  }
  return value;
}

function requireGitRevision(value: string): string {
  if (
    value.length === 0 || value.length > 255 || value.startsWith("-") ||
    hasAsciiControl(value, true) ||
    [..."~^:?*\\[]"].some((character) => value.includes(character)) ||
    value.includes("..") || value.includes("@{")
  ) {
    fail("SOURCE_INVALID");
  }
  return value;
}

/** A web-address archive pinned by its content: sha256 of the archive bytes. */
const ARCHIVE_DIGEST_REVISION = /^sha256:[0-9a-f]{64}$/;

/** The revision a web-address archive is pinned by: a strong ETag or its digest. */
function requireUrlRevision(value: string): string {
  return ARCHIVE_DIGEST_REVISION.test(value) ? value : requireStrongEtag(value);
}

export function normalizeSkillSourceRevision(
  sourceType: SkillSourceType,
  value: string,
): string {
  return sourceType === "git"
    ? requireGitRevision(value)
    : requireUrlRevision(value);
}

async function sha256(bytes: Uint8Array | string): Promise<string> {
  const input = typeof bytes === "string"
    ? new TextEncoder().encode(bytes)
    : bytes;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new Uint8Array(input).buffer as ArrayBuffer,
  );
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

function concatenate(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new SkillSourceAdapterError("SOURCE_TIMEOUT"));
  }
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(new SkillSourceAdapterError("SOURCE_TIMEOUT"));
    };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

async function readBoundedBody(
  body: ReadableStream<Uint8Array>,
  limit: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const result = await abortable(reader.read(), signal);
      if (result.done) break;
      total += result.value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        fail("SOURCE_LIMIT_EXCEEDED");
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  return concatenate(chunks, total);
}

function createBudget(parent: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal;
  timedOut: () => boolean;
  dispose: () => void;
} {
  const controller = new AbortController();
  let timeout = false;
  const timer = setTimeout(() => {
    timeout = true;
    controller.abort();
  }, timeoutMs);
  const abort = () => controller.abort();
  if (parent?.aborted) abort();
  else parent?.addEventListener("abort", abort, { once: true });
  return {
    signal: controller.signal,
    timedOut: () => timeout,
    dispose: () => {
      clearTimeout(timer);
      parent?.removeEventListener("abort", abort);
    },
  };
}

const loopbackHttpFetch: HttpSourceFetch = async (url, init) => {
  const response = await fetch(url, init);
  return {
    status: response.status,
    url: response.url,
    headers: response.headers,
    body: response.body,
  };
};

export function createPinnedHttpSourceFetch(
  resolveHost: HostResolver,
  request?: typeof httpsRequest,
): HttpSourceFetch {
  const pinnedArchiveFetch = createPinnedFetch({
    lookup: createGuardedLookup(resolveHost),
    ...(request === undefined ? {} : { request }),
    maxBodyBytes: MAX_ARCHIVE_BYTES + 1,
  });
  return async (url, init) => {
    let response: Response;
    try {
      response = await pinnedArchiveFetch(url, {
        method: init.method,
        headers: init.headers,
        signal: init.signal,
      });
    } catch (error) {
      if (isAddressRefusal(error)) fail("SOURCE_ORIGIN_REJECTED");
      if (isIncompleteBody(error)) fail("SOURCE_UNAVAILABLE");
      throw error;
    }
    return {
      status: response.status,
      url,
      headers: response.headers,
      body: response.body,
    };
  };
}

const GIT_STOP_GRACE_MS = 2_000;

function signal(child: SpawnedChild, name: NodeJS.Signals): void {
  child.kill(name);
}

async function killAndReap(child: SpawnedChild): Promise<void> {
  signal(child, "SIGTERM");
  let grace: ReturnType<typeof setTimeout> | undefined;
  const stopped = await Promise.race([
    child.status.then(() => true, () => true),
    new Promise<false>((resolve) => {
      grace = setTimeout(() => resolve(false), GIT_STOP_GRACE_MS);
    }),
  ]);
  clearTimeout(grace);
  if (stopped) return;
  signal(child, "SIGKILL");
  await child.status.catch(() => undefined);
}

const productionGitRunner: GitCommandRunner = {
  async run(invocation) {
    let child: SpawnedChild;
    try {
      // Never /usr/bin/git itself: the fixed launcher re-validates the
      // invocation, chooses the allowed protocols from the URL and sets git's
      // clean environment (the invocation's env is what the launcher pins).
      child = fixedLauncherCommand(SERVER_GIT_LAUNCHER, {
        args: gitLauncherArgs(invocation.cwd, invocation.args),
        cwd: invocation.cwd,
        clearEnv: true,
        env: {},
        stdin: invocation.stdin,
        stdout: invocation.stdout,
        stderr: invocation.stderr,
      }).spawn();
    } catch {
      return fail("SOURCE_UNAVAILABLE");
    }
    const terminate = () => void killAndReap(child);
    invocation.signal.addEventListener("abort", terminate, { once: true });
    const errors = readBoundedText(child.stderr, MAX_GIT_ERROR_BYTES).catch(
      () => "",
    );
    try {
      const reader = child.stdout.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const result = await abortable(reader.read(), invocation.signal);
          if (result.done) break;
          total += result.value.byteLength;
          if (total > invocation.stdoutLimit) {
            await reader.cancel().catch(() => undefined);
            await killAndReap(child);
            fail("SOURCE_LIMIT_EXCEEDED");
          }
          chunks.push(result.value);
        }
      } finally {
        reader.releaseLock();
      }
      const status = await abortable(child.status, invocation.signal);
      if (!status.success) {
        const text = await abortable(errors, invocation.signal);
        fail(
          GIT_REF_NOT_FOUND.test(text)
            ? "SOURCE_REVISION_NOT_FOUND"
            : "SOURCE_UNAVAILABLE",
        );
      }
      return concatenate(chunks, total);
    } catch (error) {
      await killAndReap(child);
      throw error;
    } finally {
      invocation.signal.removeEventListener("abort", terminate);
    }
  },
};

async function runGit(
  dependencies: SkillSourceAdapterDependencies,
  cwd: string,
  args: readonly string[],
  stdoutLimit: number,
  parentSignal?: AbortSignal,
): Promise<Uint8Array> {
  const budget = createBudget(parentSignal, dependencies.timeoutMs);
  try {
    return await dependencies.gitRunner.run({
      executable: "/usr/bin/git",
      args,
      cwd,
      clearEnv: true,
      env: dependencies.allowInsecureLoopback
        ? SKILL_SOURCE_GIT_LOOPBACK_ENVIRONMENT
        : SKILL_SOURCE_GIT_ENVIRONMENT,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      stdoutLimit,
      signal: budget.signal,
    });
  } catch (error) {
    if (budget.signal.aborted || budget.timedOut()) {
      return fail("SOURCE_TIMEOUT");
    }
    if (error instanceof SkillSourceAdapterError) throw error;
    return fail("SOURCE_UNAVAILABLE");
  } finally {
    budget.dispose();
  }
}

function decodeGitText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return fail("SOURCE_INVALID");
  }
}

type GitTreeEntry = Readonly<{
  sourcePath: string;
  path: string;
  mode: "100644" | "100755";
  objectId: string;
}>;

function parseGitTree(
  output: Uint8Array,
  selectedPath: string,
): GitTreeEntry[] {
  const text = decodeGitText(output);
  if (text !== "" && !text.endsWith("\0")) fail("SOURCE_INVALID");
  const records = text === "" ? [] : text.slice(0, -1).split("\0");
  if (records.length > MAX_UPLOAD_FILES + 1) fail("SOURCE_LIMIT_EXCEEDED");
  const identities = new Set<string>();
  return records.map((record) => {
    const match = record.match(
      /^([0-7]{6}) (blob|tree|commit) ([0-9a-f]{40}(?:[0-9a-f]{24})?)\t(.+)$/,
    );
    if (!match || match[2] !== "blob") fail("SOURCE_INVALID");
    if (match[1] !== "100644" && match[1] !== "100755") {
      fail("SOURCE_INVALID");
    }
    const sourcePath = normalizeSourcePath(match[4]);
    const prefix = selectedPath === "" ? "" : `${selectedPath}/`;
    if (prefix !== "" && !sourcePath.startsWith(prefix)) fail("SOURCE_INVALID");
    const path = normalizeSourcePath(sourcePath.slice(prefix.length));
    const identity = unicodeDefaultCaseFold(path);
    if (identities.has(identity)) fail("SOURCE_INVALID");
    identities.add(identity);
    return Object.freeze({
      sourcePath,
      path,
      mode: match[1] as "100644" | "100755",
      objectId: match[3],
    });
  });
}

function parseGitObjectSize(output: Uint8Array, limit: number): number {
  const text = decodeGitText(output);
  if (!/^(?:0|[1-9][0-9]*)\n$/.test(text)) fail("SOURCE_INVALID");
  const value = Number(text.slice(0, -1));
  if (!Number.isSafeInteger(value) || value > limit) {
    fail("SOURCE_LIMIT_EXCEEDED");
  }
  return value;
}

async function loadGitInventory(
  dependencies: SkillSourceAdapterDependencies,
  directory: string,
  entries: readonly GitTreeEntry[],
  signal?: AbortSignal,
): Promise<SkillArchiveInventory> {
  let manifestBytes: Uint8Array | undefined;
  const files: SkillArchiveFile[] = [];
  let totalFileBytes = 0;
  for (const entry of entries) {
    const limit = entry.path === "manifest.json"
      ? MAX_MANIFEST_BYTES
      : MAX_DECODED_FILE_BYTES;
    const size = parseGitObjectSize(
      await runGit(
        dependencies,
        directory,
        ["cat-file", "-s", entry.objectId],
        32,
        signal,
      ),
      limit,
    );
    if (
      entry.path !== "manifest.json" &&
      totalFileBytes > MAX_DECODED_FILE_BYTES - size
    ) {
      fail("SOURCE_LIMIT_EXCEEDED");
    }
    const content = await runGit(
      dependencies,
      directory,
      ["cat-file", "blob", entry.objectId],
      size,
      signal,
    );
    if (content.byteLength !== size) fail("SOURCE_INVALID");
    if (entry.path === "manifest.json") {
      if (manifestBytes) fail("SOURCE_INVALID");
      manifestBytes = content;
    } else {
      totalFileBytes += size;
      files.push(Object.freeze({
        path: entry.path,
        content,
        isExecutable: entry.mode === "100755",
      }));
    }
  }
  if (files.length > MAX_UPLOAD_FILES) fail("SOURCE_INVALID");
  if (!manifestBytes) {
    return Object.freeze({
      manifest: Object.freeze({}),
      manifestBytes: new Uint8Array(),
      files: Object.freeze(files),
    });
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes),
    );
  } catch {
    return fail("SOURCE_INVALID");
  }
  if (
    manifest === null || typeof manifest !== "object" || Array.isArray(manifest)
  ) {
    fail("SOURCE_INVALID");
  }
  return Object.freeze({
    manifest: Object.freeze(manifest as Record<string, unknown>),
    manifestBytes,
    files: Object.freeze(files),
  });
}

async function isObjectPresent(
  dependencies: SkillSourceAdapterDependencies,
  directory: string,
  objectId: string,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    await runGit(
      dependencies,
      directory,
      ["cat-file", "-t", objectId],
      16,
      signal,
    );
    return true;
  } catch (error) {
    if (
      error instanceof SkillSourceAdapterError &&
      error.code === "SOURCE_UNAVAILABLE"
    ) {
      return false;
    }
    throw error;
  }
}

async function fetchMissingBlobs(
  dependencies: SkillSourceAdapterDependencies,
  directory: string,
  normalizedLocator: string,
  approved: ApprovedAddress,
  entries: readonly GitTreeEntry[],
  signal?: AbortSignal,
): Promise<void> {
  const missing: string[] = [];
  for (const objectId of new Set(entries.map((entry) => entry.objectId))) {
    if (!await isObjectPresent(dependencies, directory, objectId, signal)) {
      missing.push(objectId);
    }
  }
  if (missing.length === 0) return;
  if (missing.length > MAX_FETCH_BLOB_OBJECTS) fail("SOURCE_LIMIT_EXCEEDED");
  await runGit(
    dependencies,
    directory,
    [
      "-c",
      "credential.helper=",
      "-c",
      "core.askPass=",
      "-c",
      "http.followRedirects=false",
      "-c",
      "protocol.version=2",
      "-c",
      `http.curloptResolve=${approved.curlResolve}`,
      "-c",
      "fetch.negotiationAlgorithm=noop",
      "fetch",
      "--no-tags",
      "--no-write-fetch-head",
      "--filter=blob:none",
      "--",
      normalizedLocator,
      ...missing,
    ],
    64 * 1024,
    signal,
  );
}

function commitOrName(revision: string): string {
  const lower = revision.toLowerCase();
  return GIT_OBJECT_ID.test(lower) ? lower : revision;
}

async function requireAdvertisedRevision(
  dependencies: SkillSourceAdapterDependencies,
  directory: string,
  normalizedLocator: string,
  approved: ApprovedAddress,
  revision: string,
  signal?: AbortSignal,
): Promise<void> {
  const advertised = await runGit(
    dependencies,
    directory,
    [
      "-c",
      "credential.helper=",
      "-c",
      "core.askPass=",
      "-c",
      "http.followRedirects=false",
      "-c",
      "protocol.version=2",
      "-c",
      `http.curloptResolve=${approved.curlResolve}`,
      "ls-remote",
      "--",
      normalizedLocator,
      revision,
    ],
    MAX_GIT_TEXT_BYTES,
    signal,
  );
  if (advertised.byteLength === 0) fail("SOURCE_REVISION_NOT_FOUND");
}

async function fetchGitSource(
  dependencies: SkillSourceAdapterDependencies,
  request: SkillSourceFetchRequest,
): Promise<SkillSourceProof> {
  const normalizedLocator = normalizeLocator(
    request.locator,
    dependencies.allowInsecureLoopback,
  );
  const approved = await approveAddress(dependencies, normalizedLocator);
  const requestedRevision = requireGitRevision(request.requestedRevision);
  const expectedRevision = request.expectedSourceRevision;
  if (expectedRevision !== undefined && !GIT_OBJECT_ID.test(expectedRevision)) {
    fail("SOURCE_INVALID");
  }
  const fetchRevision = expectedRevision ?? commitOrName(requestedRevision);
  const normalizedPath = normalizeSourcePath(request.path);
  const directory = await dependencies.makeTempDirectory();
  try {
    await runGit(
      dependencies,
      directory,
      ["init", "--bare"],
      4_096,
      request.signal,
    );
    if (expectedRevision === undefined && !GIT_OBJECT_ID.test(fetchRevision)) {
      await requireAdvertisedRevision(
        dependencies,
        directory,
        normalizedLocator,
        approved,
        fetchRevision,
        request.signal,
      );
    }
    await runGit(
      dependencies,
      directory,
      [
        "-c",
        "credential.helper=",
        "-c",
        "core.askPass=",
        "-c",
        "http.followRedirects=false",
        "-c",
        "protocol.version=2",
        "-c",
        `http.curloptResolve=${approved.curlResolve}`,
        "fetch",
        "--no-tags",
        "--depth=1",
        "--filter=blob:none",
        "--",
        normalizedLocator,
        fetchRevision,
      ],
      64 * 1024,
      request.signal,
    );
    const sourceRevision = decodeGitText(
      await runGit(
        dependencies,
        directory,
        ["rev-parse", "--verify", "FETCH_HEAD^{commit}"],
        MAX_GIT_HASH_BYTES,
        request.signal,
      ),
    ).trim();
    if (!GIT_OBJECT_ID.test(sourceRevision)) fail("SOURCE_INVALID");
    if (expectedRevision !== undefined && sourceRevision !== expectedRevision) {
      fail("SOURCE_REVISION_MISMATCH");
    }
    const treeArgs = [
      "ls-tree",
      "-r",
      "-z",
      "--full-tree",
      "FETCH_HEAD",
      "--",
      ...(normalizedPath === "" ? [] : [normalizedPath]),
    ];
    const entries = parseGitTree(
      await runGit(
        dependencies,
        directory,
        treeArgs,
        MAX_GIT_TEXT_BYTES,
        request.signal,
      ),
      normalizedPath,
    );
    await fetchMissingBlobs(
      dependencies,
      directory,
      normalizedLocator,
      approved,
      entries,
      request.signal,
    );
    const inventory = await loadGitInventory(
      dependencies,
      directory,
      entries,
      request.signal,
    );
    const sourceProofDigest = await sha256(canonicalJson({
      sourceRevision,
      path: normalizedPath,
      entries: await Promise.all(entries.map(async (entry) => {
        const content = entry.path === "manifest.json"
          ? inventory.manifestBytes
          : inventory.files.find((file) => file.path === entry.path)?.content;
        if (!content) fail("SOURCE_INVALID");
        return {
          path: entry.path,
          mode: entry.mode,
          objectId: entry.objectId,
          sha256: await sha256(content),
        };
      })),
    }));
    return Object.freeze({
      sourceType: "git",
      normalizedLocator,
      requestedRevision,
      sourceRevision,
      sourceProofDigest,
      normalizedPath,
      inventory,
    });
  } finally {
    await dependencies.removeDirectory(directory).catch(() => undefined);
  }
}

async function fetchUrlSource(
  dependencies: SkillSourceAdapterDependencies,
  request: SkillSourceFetchRequest,
): Promise<SkillSourceProof> {
  const normalizedLocator = normalizeLocator(
    request.locator,
    dependencies.allowInsecureLoopback,
  );
  await approveAddress(dependencies, normalizedLocator);
  const unpinned = request.requestedRevision === "";
  const requestedRevision = unpinned
    ? ""
    : requireUrlRevision(request.requestedRevision);
  const byDigest = ARCHIVE_DIGEST_REVISION.test(requestedRevision);
  if (
    request.expectedSourceRevision !== undefined &&
    request.expectedSourceRevision !== requestedRevision
  ) {
    fail("SOURCE_REVISION_MISMATCH");
  }
  const normalizedPath = normalizeSourcePath(request.path);
  const budget = createBudget(request.signal, dependencies.timeoutMs);
  try {
    let response: HttpSourceResponse;
    try {
      response = await dependencies.httpFetch(normalizedLocator, {
        method: "GET",
        headers: new Headers(
          unpinned || byDigest ? {} : { "if-match": requestedRevision },
        ),
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        signal: budget.signal,
      });
    } catch (error) {
      if (budget.signal.aborted || budget.timedOut()) fail("SOURCE_TIMEOUT");
      if (error instanceof SkillSourceAdapterError) throw error;
      return fail("SOURCE_UNAVAILABLE");
    }
    if (response.url !== normalizedLocator) fail("SOURCE_ORIGIN_REJECTED");
    if (response.status === 412) fail("SOURCE_REVISION_MISMATCH");
    if (response.status !== 200 || response.body === null) {
      fail("SOURCE_UNAVAILABLE");
    }
    if (!unpinned && !byDigest) {
      const responseEtag = response.headers.get("etag");
      if (
        responseEtag === null ||
        requireStrongEtag(responseEtag) !== requestedRevision
      ) {
        fail("SOURCE_REVISION_MISMATCH");
      }
    }
    const compressed = await readBoundedBody(
      response.body,
      MAX_ARCHIVE_BYTES,
      budget.signal,
    );
    const sourceProofDigest = await sha256(compressed);
    const contentRevision = `sha256:${sourceProofDigest}`;
    if (byDigest && contentRevision !== requestedRevision) {
      fail("SOURCE_REVISION_MISMATCH");
    }
    let inventory: SkillArchiveInventory;
    try {
      inventory = await parseGzipUstarArchive(compressed, normalizedPath, {
        manifestRequired: false,
        stripSharedTopFolder: true,
      });
    } catch (error) {
      if (error instanceof TarArchiveError) fail("SOURCE_INVALID");
      throw error;
    }
    return Object.freeze({
      sourceType: "url",
      normalizedLocator,
      requestedRevision,
      sourceRevision: unpinned || byDigest
        ? contentRevision
        : requestedRevision,
      sourceProofDigest,
      normalizedPath,
      inventory,
    });
  } catch (error) {
    if (budget.signal.aborted || budget.timedOut()) fail("SOURCE_TIMEOUT");
    if (error instanceof SkillSourceAdapterError) throw error;
    return fail("SOURCE_UNAVAILABLE");
  } finally {
    budget.dispose();
  }
}

class DefaultSkillSourceAdapter implements SkillSourceAdapter {
  readonly #dependencies: SkillSourceAdapterDependencies;

  constructor(dependencies: SkillSourceAdapterDependencies) {
    this.#dependencies = dependencies;
  }

  async fetchPinnedSource(
    request: SkillSourceFetchRequest,
  ): Promise<SkillSourceProof> {
    if (request.sourceType === "git") {
      return await fetchGitSource(this.#dependencies, request);
    }
    if (request.sourceType === "url") {
      return await fetchUrlSource(this.#dependencies, request);
    }
    return fail("SOURCE_INVALID");
  }
}

const productionDependencies: SkillSourceAdapterDependencies = Object.freeze({
  httpFetch: createPinnedHttpSourceFetch(nodeResolver),
  gitRunner: productionGitRunner,
  makeTempDirectory: () => mkdtemp(join(tmpdir(), "bakery-skill-source-")),
  removeDirectory: (path) => rm(path, { recursive: true }),
  allowInsecureLoopback: false,
  resolveHost: nodeResolver,
  publicAddressesOnly: true,
  timeoutMs: SKILL_SOURCE_TIMEOUT_MS,
});

async function ensurePrivateScratchDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (
    stat.isSymbolicLink() || !stat.isDirectory() ||
    stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o700
  ) {
    fail("SOURCE_UNAVAILABLE");
  }
}

export async function prepareSkillSourceScratch(
  skillFileRoot: string,
): Promise<string> {
  const scratchRoot = `${skillFileRoot}/.bakery-source-scratch`;
  await ensurePrivateScratchDirectory(skillFileRoot);
  await ensurePrivateScratchDirectory(scratchRoot);
  return scratchRoot;
}

/** Creates the production HTTPS-only, credential-free source adapter. */
export function createSkillSourceAdapter(
  skillFileRoot?: string,
): SkillSourceAdapter {
  if (skillFileRoot === undefined) {
    return new DefaultSkillSourceAdapter(productionDependencies);
  }
  return new DefaultSkillSourceAdapter({
    ...productionDependencies,
    makeTempDirectory: async () => {
      const scratchRoot = await prepareSkillSourceScratch(skillFileRoot);
      return await mkdtemp(join(scratchRoot, "fetch-"));
    },
  });
}

/** Creates an adapter with explicit local-only dependencies for deterministic tests. */
export function createSkillSourceAdapterForTest(
  overrides: Partial<SkillSourceAdapterDependencies>,
): SkillSourceAdapter {
  const resolveHost = overrides.resolveHost ?? nodeResolver;
  return new DefaultSkillSourceAdapter({
    ...productionDependencies,
    ...(overrides.allowInsecureLoopback
      ? { publicAddressesOnly: false, httpFetch: loopbackHttpFetch }
      : { httpFetch: createPinnedHttpSourceFetch(resolveHost) }),
    ...overrides,
  });
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

async function sourceManifest(
  proof: SkillSourceProof,
  registeredLicense: string,
): Promise<Readonly<Record<string, unknown>>> {
  if (proof.inventory.manifestBytes.byteLength > 0) {
    return proof.inventory.manifest;
  }
  try {
    return await deriveSkillMdManifest(
      proof.inventory.files,
      registeredLicense,
    );
  } catch (error) {
    if (error instanceof SkillMdManifestInvalid) fail("SOURCE_INVALID");
    throw error;
  }
}

function wellFormedStrings(value: unknown): boolean {
  if (typeof value === "string") return value.isWellFormed();
  if (Array.isArray(value)) return value.every(wellFormedStrings);
  if (value !== null && typeof value === "object") {
    return Object.entries(value).every(([key, entry]) =>
      key.isWellFormed() && wellFormedStrings(entry)
    );
  }
  return true;
}

/** Reconciles a proved source inventory through the unchanged catalog validator. */
export async function validatePinnedSkillSource(
  options: Readonly<{
    proof: SkillSourceProof;
    skillId: string;
    revision: number;
    registeredLicense: string;
  }>,
): Promise<ValidatedPinnedSkillSource> {
  const { proof } = options;
  const manifest = await sourceManifest(proof, options.registeredLicense);
  if (
    typeof manifest.digest !== "string" || !DIGEST.test(manifest.digest) ||
    typeof manifest.entryPath !== "string" || !Array.isArray(manifest.files)
  ) {
    fail("SOURCE_INVALID");
  }
  const declared = new Map<
    string,
    { mediaType: string; isExecutable: boolean }
  >();
  for (const value of manifest.files) {
    if (
      value === null || typeof value !== "object" || Array.isArray(value) ||
      typeof value.path !== "string" || typeof value.mediaType !== "string" ||
      typeof value.isExecutable !== "boolean"
    ) {
      fail("SOURCE_INVALID");
    }
    declared.set(value.path, {
      mediaType: value.mediaType,
      isExecutable: value.isExecutable,
    });
  }
  let version: ValidatedSkillVersion;
  try {
    version = await validateLocalSkillVersion({
      id: options.skillId,
      revision: options.revision,
      digest: manifest.digest,
      entryPath: manifest.entryPath,
      manifest: { ...manifest } as JsonValue,
      files: proof.inventory.files.map((file) => {
        const declaration = declared.get(file.path);
        if (!declaration || declaration.isExecutable !== file.isExecutable) {
          fail("SOURCE_INVALID");
        }
        return {
          path: file.path,
          mediaType: declaration.mediaType,
          isExecutable: file.isExecutable,
          contentBase64: encodeBase64(file.content),
        };
      }),
    });
  } catch (error) {
    if (error instanceof SkillSourceAdapterError) throw error;
    return fail("SOURCE_INVALID");
  }
  if (version.manifest.license !== options.registeredLicense) {
    fail("SOURCE_INVALID");
  }
  if (!wellFormedStrings(version.manifest)) fail("SOURCE_INVALID");
  return Object.freeze({ proof, version });
}
