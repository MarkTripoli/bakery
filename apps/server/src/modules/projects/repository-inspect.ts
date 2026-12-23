import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import process from "node:process";
import { isNotFound, type SpawnedChild } from "@bakery/config/process";
import {
  brokerSocketPath,
  fixedLauncherCommand,
  gitLauncherArgs,
  repositoryAncestorsCommand,
  SERVER_GIT_LAUNCHER,
} from "../../platform/server-exec.ts";
import {
  type AncestorOwners,
  ancestorOwners,
  HOST_ROOT_ONLY,
  isRootOwnedAncestor,
} from "../../platform/user-namespace.ts";
import { createHash } from "node:crypto";
import { REPOSITORY_INSPECTION_LIMITS as LIMITS } from "@bakery/config";
import {
  type RepositoryInspectionCheck,
  type RepositoryInspectionJobInput,
  RepositoryInspectionPathSchema,
  type RepositoryInspectionSourceEnvelope,
  RepositoryInspectionSourceEnvelopeSchema,
  type RepositoryObservedProfileConfig,
  RepositoryObservedProfileConfigSchema,
  type RepositoryVersionedProfileConfig,
  RepositoryVersionedProfileConfigSchema,
} from "@bakery/contracts/repository-inspection";
import type { TrustedRepositorySource } from "../knowledge/trusted-repositories.ts";
import { canonicalJson, sha256Hex } from "../../platform/canonical-json.ts";
import { isPackageFilePath, type PackageFile } from "./check-host-rules.ts";
import { detectCiLaneCommands } from "./ci-check-lanes.ts";
import { PREVIEW_LOCKFILE_NAME } from "./preview-command-rules.ts";
import {
  encodedByteLength,
  INSPECTION_GROUP_PATH_BYTES_MAX,
} from "./inspection-budget.ts";

export class RepositoryInspectionError extends Error {
  readonly code:
    | "source_unavailable"
    | "source_authority"
    | "source_invalid"
    | "source_limit"
    | "deadline"
    | "unsupported_manifest";
  constructor(
    code:
      | "source_unavailable"
      | "source_authority"
      | "source_invalid"
      | "source_limit"
      | "deadline"
      | "unsupported_manifest",
  ) {
    super(code);
    this.code = code;

    this.name = "RepositoryInspectionError";
  }
}
function fail(code: RepositoryInspectionError["code"]): never {
  throw new RepositoryInspectionError(code);
}
const decoder = new TextDecoder("utf-8", { fatal: true });
// The git launcher (infra/server-exec/git.sh) sets RLIMIT_AS (256 MiB), which
// bounds decompression and pack allocations before any stdout, and git's clean
// environment.

async function readBounded(
  stream: ReadableStream<Uint8Array>,
  max: number,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > max) fail("source_limit");
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
async function git(
  cwd: string,
  args: string[],
  max: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  signal.throwIfAborted();
  let child: SpawnedChild;
  try {
    // The fixed git launcher applies the address-space limit, hooks and
    // fsmonitor off, protocol.allow=never and the clean environment itself.
    child = fixedLauncherCommand(SERVER_GIT_LAUNCHER, {
      args: gitLauncherArgs(cwd, args),
      cwd,
      clearEnv: true,
      env: {},
      stdin: "null",
      stdout: "piped",
      stderr: "null",
    }).spawn();
  } catch {
    return fail("source_unavailable");
  }
  const kill = () => child.kill("SIGKILL");
  const timer = setTimeout(kill, LIMITS.commandMs);
  signal.addEventListener("abort", kill, { once: true });
  try {
    const [bytes, status] = await Promise.all([
      readBounded(child.stdout, max),
      child.status,
    ]);
    signal.throwIfAborted();
    if (!status.success) fail("source_unavailable");
    return bytes;
  } catch (error) {
    kill();
    await child.status;
    if (signal.aborted) fail("deadline");
    if (error instanceof RepositoryInspectionError) throw error;
    return fail("source_invalid");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", kill);
  }
}
async function objectSize(
  cwd: string,
  objectId: string,
  type: "commit" | "tree" | "blob",
  maximum: number,
  signal: AbortSignal,
): Promise<number> {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(objectId)) {
    fail("source_invalid");
  }
  const actualType = decoder.decode(
    await git(cwd, ["cat-file", "-t", objectId], 16, signal),
  );
  if (actualType !== `${type}\n`) fail("source_invalid");
  const output = decoder.decode(
    await git(cwd, ["cat-file", "-s", objectId], 32, signal),
  );
  if (!/^(?:0|[1-9][0-9]*)\n$/.test(output)) fail("source_invalid");
  const size = Number(output);
  if (!Number.isSafeInteger(size) || size > maximum) fail("source_limit");
  return size;
}

async function readObject(
  cwd: string,
  objectId: string,
  type: "commit" | "tree" | "blob",
  maximum: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const size = await objectSize(cwd, objectId, type, maximum, signal);
  const bytes = await git(cwd, ["cat-file", type, objectId], size, signal);
  if (bytes.length !== size) fail("source_invalid");
  await verifyGitObject(objectId, type, bytes);
  return bytes;
}
async function proveRepositoryAncestors(
  path: string,
  uid: number | null,
  rootOwners: AncestorOwners,
  signal: AbortSignal,
): Promise<void> {
  const components = path.split("/");
  const ancestors = components.slice(1).map((_, index) =>
    components.slice(0, index + 1).join("/") || "/"
  );
  signal.throwIfAborted();
  let child: SpawnedChild;
  try {
    child = repositoryAncestorsCommand(path, ancestors, {
      cwd: "/",
      clearEnv: true,
      stdin: "null",
      stdout: "piped",
      stderr: "null",
    }).spawn();
  } catch {
    return fail("source_unavailable");
  }
  const kill = () => child.kill("SIGKILL");
  const timer = setTimeout(kill, LIMITS.commandMs);
  signal.addEventListener("abort", kill, { once: true });
  try {
    const [bytes, status] = await Promise.all([
      readBounded(child.stdout, ancestors.length * 32),
      child.status,
    ]);
    signal.throwIfAborted();
    if (!status.success) fail("source_authority");
    const output = decoder.decode(bytes);
    if (!output.endsWith("\n")) fail("source_authority");
    const records = output.slice(0, -1).split("\n");
    if (records.length !== ancestors.length) fail("source_authority");
    for (const [index, record] of records.entries()) {
      const match = /^([0-9a-f]{1,4}):([0-9]{1,10})$/.exec(record);
      if (!match) fail("source_authority");
      const mode = parseInt(match[1], 16);
      const owner = Number(match[2]);
      const ownedByRoot = isRootOwnedAncestor(
        rootOwners,
        ancestors[index],
        owner,
      );
      const trustedStickyRoot = ownedByRoot && (mode & 0o1000) !== 0;
      if (
        (mode & 0o170000) !== 0o040000 || (owner !== uid && !ownedByRoot) ||
        ((mode & 0o022) !== 0 && !trustedStickyRoot)
      ) fail("source_authority");
    }
  } catch (error) {
    kill();
    await child.status;
    if (signal.aborted) fail("deadline");
    if (error instanceof RepositoryInspectionError) throw error;
    return fail("source_authority");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", kill);
  }
}
async function validateRepository(
  path: string,
  signal: AbortSignal,
): Promise<void> {
  if (
    !path.startsWith("/") || path === "/" ||
    path.split("/").some((part, i) =>
      i > 0 && (!part || part === "." || part === "..")
    )
  ) fail("source_authority");
  if (await realpath(path) !== path) fail("source_authority");
  const uid = process.getuid?.() ?? null;
  const ancestorRootOwners = brokerSocketPath() === undefined
    ? await ancestorOwners()
    : HOST_ROOT_ONLY;
  await proveRepositoryAncestors(path, uid, ancestorRootOwners, signal);
  let count = 0;
  const scan = async (candidate: string, depth: number): Promise<void> => {
    signal.throwIfAborted();
    if (++count > 16384 || depth > 32) fail("source_limit");
    const info = await lstat(candidate);
    if (
      info.isSymbolicLink() || (!info.isFile() && !info.isDirectory()) ||
      (info.uid !== uid && info.uid !== 0) || (info.mode & 0o022) !== 0
    ) fail("source_authority");
    if (info.isDirectory()) {
      for (const entry of await readdir(candidate)) {
        await scan(`${candidate}/${entry}`, depth + 1);
      }
    }
  };
  await scan(path, 0);
  for (
    const suffix of ["objects/info/alternates", "objects/info/http-alternates"]
  ) {
    try {
      if ((await stat(`${path}/${suffix}`)).size > 0) {
        fail("source_authority");
      }
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }
  if ((await stat(`${path}/config`)).size > 65536) fail("source_limit");
  const config = await readFile(`${path}/config`, "utf8");
  if (config.length > 65536 || /\[\s*(?:include|includeIf)\b/i.test(config)) {
    fail("source_authority");
  }
  let extensions = false;
  for (const rawLine of config.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[")) {
      extensions = /^\[\s*extensions\s*\]$/i.test(line);
    } else if (extensions && !/^objectformat\s*=\s*sha256$/i.test(line)) {
      fail("source_authority");
    }
  }
}
const base64 = (bytes: Uint8Array): string => {
  let value = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    value += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(value);
};

async function verifyGitObject(
  objectId: string,
  type: "commit" | "tree" | "blob",
  bytes: Uint8Array,
): Promise<void> {
  const header = new TextEncoder().encode(`${type} ${bytes.length}\0`);
  const material = new Uint8Array(header.length + bytes.length);
  material.set(header);
  material.set(bytes, header.length);
  const actual = [
    ...new Uint8Array(
      await crypto.subtle.digest(
        objectId.length === 40 ? "SHA-1" : "SHA-256",
        material,
      ),
    ),
  ].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  if (actual !== objectId) fail("source_invalid");
}

async function bytesSha256Hex(bytes: Uint8Array): Promise<string> {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>),
    ),
  ].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const INSPECTION_CHECK_LIMIT = 64;
const GROUP_PATH_LIMIT = 64;

function listedGroupPaths(paths: readonly string[]): string[] {
  const listed: string[] = [];
  let bytes = 0;
  for (const path of paths.slice(0, GROUP_PATH_LIMIT)) {
    bytes += encodedByteLength(JSON.stringify(path)) + 1;
    if (bytes > INSPECTION_GROUP_PATH_BYTES_MAX) break;
    listed.push(path);
  }
  return listed;
}

type TreeFile = {
  path: string;
  mode: "100644" | "100755";
  blobSha: string;
};

type SkipReason = "symlink" | "submodule" | "too_large" | "over_limit";

const NAMED_SKIP_LIMIT = 8;

class SkippedEntries {
  #count = 0;
  #named: { path: string; reason: SkipReason }[] = [];

  add(path: string, reason: SkipReason) {
    this.#count++;
    if (
      this.#named.length < NAMED_SKIP_LIMIT &&
      RepositoryInspectionPathSchema.safeParse(path).success
    ) this.#named.push({ path, reason });
  }

  addManifest(path: string, reason: SkipReason) {
    if (!RepositoryInspectionPathSchema.safeParse(path).success) {
      fail("source_limit");
    }
    this.#count++;
    if (this.#named.length >= NAMED_SKIP_LIMIT) {
      const displaced = this.#named.findLastIndex((entry) =>
        !isManifestPath(entry.path)
      );
      if (displaced < 0) fail("source_limit");
      this.#named.splice(displaced, 1);
    }
    this.#named.push({ path, reason });
  }

  #unread = 0;

  countUnread(unread: number) {
    this.#unread = unread;
  }

  summary() {
    return { count: this.#count + this.#unread, entries: this.#named };
  }
}

const REGISTRY_FILE_LIMIT = 32;
const REGISTRY_FILE_BYTES = 64 * 1024;

const INSPECTION_TOOLS = ["git", "node"] as const;

const MANIFEST_PATH = /(?:^|\/)(?:package\.json|deno\.json|deno\.jsonc)$/;

function isManifestPath(path: string): boolean {
  return MANIFEST_PATH.test(path);
}

const CHECK_COMMAND = /^node --check ([A-Za-z0-9_.@+\/-]+)$/;

function manifestCommandPaths(
  manifestPath: string,
  bytes: Uint8Array,
): string[] {
  let value: unknown;
  try {
    value = JSON.parse(decoder.decode(bytes));
  } catch {
    return [];
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return [];
  }
  const commands = (value as Record<string, unknown>)[
    manifestPath.endsWith("package.json") ? "scripts" : "tasks"
  ];
  if (commands === null || typeof commands !== "object") return [];
  const prefix = manifestPath.includes("/")
    ? manifestPath.slice(0, manifestPath.lastIndexOf("/") + 1)
    : "";
  return Object.values(commands as Record<string, unknown>).flatMap(
    (command) => {
      const match = typeof command === "string"
        ? CHECK_COMMAND.exec(command)
        : null;
      return match ? [`${prefix}${match[1]}`] : [];
    },
  );
}

export async function inspectTrustedRepositorySource(
  scope: {
    organizationId: string;
    applicationId: string;
    repositoryId: string;
  },
  mapping: TrustedRepositorySource,
  signal?: AbortSignal,
  history: "full" | "snapshot" = "full",
  registryFiles?: PackageFile[],
): Promise<RepositoryInspectionSourceEnvelope> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, LIMITS.durationMs);
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  try {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(mapping.snapshotSha)) {
      fail("source_invalid");
    }
    const path = mapping.bareRepositoryPath;
    await validateRepository(path, controller.signal);
    const text = async (args: string[]) =>
      decoder.decode(await git(path, args, 256, controller.signal)).trim();
    if (
      await text(["rev-parse", "--is-bare-repository"]) !== "true" ||
      await text(["rev-parse", "--is-shallow-repository"]) !==
        (history === "snapshot" ? "true" : "false")
    ) fail("source_invalid");
    const commit = await readObject(
      path,
      mapping.snapshotSha,
      "commit",
      LIMITS.fileBytes,
      controller.signal,
    );
    const firstLineEnd = commit.indexOf(10);
    if (firstLineEnd < 0 || firstLineEnd > 80) fail("source_invalid");
    const treeLine = /^tree ([0-9a-f]+)$/.exec(
      decoder.decode(commit.subarray(0, firstLineEnd)),
    );
    if (!treeLine || treeLine[1].length !== mapping.snapshotSha.length) {
      fail("source_invalid");
    }
    const records: TreeFile[] = [];
    const skipped = new SkippedEntries();
    let treeCount = 0;
    let treeBytes = 0;
    const treeReads = new Map<string, Promise<Uint8Array>>();
    const visitTree = async (
      treeId: string,
      prefix: string,
      depth: number,
    ): Promise<void> => {
      controller.signal.throwIfAborted();
      if (++treeCount > LIMITS.trees) fail("source_limit");
      let treeRead = treeReads.get(treeId);
      if (!treeRead) {
        treeRead = readObject(
          path,
          treeId,
          "tree",
          LIMITS.treeBytes,
          controller.signal,
        );
        treeReads.set(treeId, treeRead);
      }
      const bytes = await treeRead;
      if (treeBytes + bytes.length > LIMITS.treeBytes) fail("source_limit");
      treeBytes += bytes.length;
      let offset = 0;
      const names = new Set<string>();
      while (offset < bytes.length) {
        const space = bytes.indexOf(32, offset);
        const nul = bytes.indexOf(0, space + 1);
        const hashBytes = mapping.snapshotSha.length / 2;
        if (
          space < offset || nul <= space || nul + 1 + hashBytes > bytes.length
        ) fail("source_invalid");
        const mode = decoder.decode(bytes.subarray(offset, space));
        const name = decoder.decode(bytes.subarray(space + 1, nul));
        const filePath = `${prefix}${name}`;
        if (name.includes("/") || names.has(name)) fail("source_invalid");
        names.add(name);
        const objectId = [...bytes.subarray(nul + 1, nul + 1 + hashBytes)].map((
          byte,
        ) => byte.toString(16).padStart(2, "0")).join("");
        offset = nul + 1 + hashBytes;
        const representable =
          RepositoryInspectionPathSchema.safeParse(filePath).success &&
          depth <= LIMITS.pathSegments;
        if (mode === "40000") {
          if (representable) {
            await visitTree(objectId, `${filePath}/`, depth + 1);
          } else skipped.add(filePath, "over_limit");
        } else if (mode === "120000") {
          skipped.add(filePath, "symlink");
        } else if (mode === "160000") {
          skipped.add(filePath, "submodule");
        } else if (mode === "100644" || mode === "100755") {
          if (!representable) skipped.add(filePath, "over_limit");
          else {
            records.push({ path: filePath, mode, blobSha: objectId });
            if (records.length > LIMITS.treeEntries) fail("source_limit");
          }
        } else fail("source_invalid");
      }
    };
    await visitTree(treeLine[1], "", 1);
    const entries: RepositoryInspectionSourceEnvelope["entries"] = [];
    let total = 0;
    let unreadable = 0;
    const measuredSizes = new Map<string, Promise<number | null>>();
    const blobSize = (blobSha: string): Promise<number | null> => {
      const known = measuredSizes.get(blobSha);
      if (known) return known;
      const measured = measureBlob(blobSha);
      measuredSizes.set(blobSha, measured);
      return measured;
    };
    const measureBlob = async (blobSha: string): Promise<number | null> => {
      try {
        return await objectSize(
          path,
          blobSha,
          "blob",
          Number.MAX_SAFE_INTEGER,
          controller.signal,
        );
      } catch (error) {
        const leftOutBySnapshotFetch = history === "snapshot" &&
          !controller.signal.aborted &&
          error instanceof RepositoryInspectionError &&
          error.code === "source_unavailable";
        if (leftOutBySnapshotFetch) return null;
        throw error;
      }
    };
    const readEntry = async (record: TreeFile): Promise<Uint8Array | null> => {
      const size = await blobSize(record.blobSha);
      const skip = isManifestPath(record.path)
        ? (reason: SkipReason) => skipped.addManifest(record.path, reason)
        : (reason: SkipReason) => skipped.add(record.path, reason);
      if (size === null || size > LIMITS.fileBytes) {
        skip("too_large");
        unreadable++;
        return null;
      }
      if (
        entries.length >= LIMITS.entries || total + size > LIMITS.decodedBytes
      ) {
        skip("over_limit");
        unreadable++;
        return null;
      }
      const bytes = await readObject(
        path,
        record.blobSha,
        "blob",
        size,
        controller.signal,
      );
      total += bytes.length;
      entries.push({
        path: record.path,
        mode: record.mode,
        sha256: await bytesSha256Hex(bytes),
        contentBase64: base64(bytes),
      });
      return bytes;
    };
    const byPath = new Map(records.map((record) => [record.path, record]));
    const referenced = new Set<string>();
    for (
      const record of records.filter((record) => isManifestPath(record.path))
    ) {
      const bytes = await readEntry(record);
      if (bytes) {
        for (const candidate of manifestCommandPaths(record.path, bytes)) {
          referenced.add(candidate);
        }
      }
    }
    for (const candidate of [...referenced].sort()) {
      const record = byPath.get(candidate);
      if (record && !isManifestPath(candidate)) await readEntry(record);
    }
    if (registryFiles !== undefined) {
      for (const record of records) {
        if (PREVIEW_LOCKFILE_NAME.test(record.path)) {
          registryFiles.push({ path: record.path, text: null });
        }
      }
      const packageRecords = records.filter((record) =>
        isPackageFilePath(record.path) && !isManifestPath(record.path)
      );
      for (const record of packageRecords.slice(REGISTRY_FILE_LIMIT)) {
        registryFiles.push({ path: record.path, text: null });
      }
      const registryReads = new Map<string, Promise<Uint8Array>>();
      for (const record of packageRecords.slice(0, REGISTRY_FILE_LIMIT)) {
        const size = await blobSize(record.blobSha);
        if (size === null || size > REGISTRY_FILE_BYTES) {
          registryFiles.push({ path: record.path, text: null });
          continue;
        }
        let read = registryReads.get(record.blobSha);
        if (!read) {
          read = readObject(
            path,
            record.blobSha,
            "blob",
            size,
            controller.signal,
          );
          registryReads.set(record.blobSha, read);
        }
        const bytes = await read;
        let text: string | null;
        try {
          text = decoder.decode(bytes);
        } catch {
          text = null;
        }
        registryFiles.push({ path: record.path, text });
      }
    }
    skipped.countUnread(records.length - entries.length - unreadable);
    entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    const manifestDigest = await sha256Hex(
      canonicalJson(
        entries.map((entry) => ({
          path: entry.path,
          mode: entry.mode,
          sha256: entry.sha256,
          size: atob(entry.contentBase64).length,
        })),
      ),
    );
    const envelope = RepositoryInspectionSourceEnvelopeSchema.parse({
      ...scope,
      source: {
        mappingRevision: mapping.mappingRevision,
        mappingDigest: mapping.mappingDigest,
        baseSha: mapping.snapshotSha,
        manifestDigest,
        skipped: skipped.summary(),
      },
      entries,
    });
    if (
      new TextEncoder().encode(canonicalJson(envelope)).length >
        LIMITS.envelopeBytes
    ) fail("source_limit");
    controller.signal.throwIfAborted();
    return envelope;
  } catch (error) {
    if (error instanceof RepositoryInspectionError) throw error;
    return fail(controller.signal.aborted ? "deadline" : "source_unavailable");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export async function repositoryInspectionSourceMetadata(
  envelope: RepositoryInspectionSourceEnvelope,
): Promise<RepositoryInspectionJobInput["source"]> {
  const canonical = canonicalJson(
    RepositoryInspectionSourceEnvelopeSchema.parse(envelope),
  );
  const envelopeBytes = new TextEncoder().encode(canonical).length;
  const decodedBytes = envelope.entries.reduce(
    (sum, entry) => sum + atob(entry.contentBase64).length,
    0,
  );
  if (
    envelopeBytes > LIMITS.envelopeBytes || decodedBytes > LIMITS.decodedBytes
  ) fail("source_limit");
  return {
    ...envelope.source,
    envelopeDigest: await sha256Hex(canonical),
    envelopeBytes,
    decodedBytes,
    entryCount: envelope.entries.length,
  };
}

export const DETECTED_UNIT_CHECK_ID = "unit";

export const DETECTED_UNIT_SCRIPT = "test:unit";

export function detectUnitTestCommand(
  commands: ReadonlyArray<{
    readonly id: string;
    readonly argv: readonly string[];
  }>,
  manifest: Record<string, unknown> | null | undefined,
): { id: string; argv: string[] } | undefined {
  const scripts = manifest?.scripts;
  if (
    scripts === null || typeof scripts !== "object" || Array.isArray(scripts) ||
    typeof (scripts as Record<string, unknown>)[DETECTED_UNIT_SCRIPT] !==
      "string"
  ) return undefined;
  const covered = commands.some((command) =>
    command.id === DETECTED_UNIT_CHECK_ID ||
    command.argv.includes(DETECTED_UNIT_SCRIPT)
  );
  if (covered || commands.length >= 32) return undefined;
  return { id: DETECTED_UNIT_CHECK_ID, argv: ["pnpm", DETECTED_UNIT_SCRIPT] };
}

export function deriveRepositoryInspectionConfig(
  baseline: RepositoryVersionedProfileConfig,
  envelope: RepositoryInspectionSourceEnvelope,
): RepositoryObservedProfileConfig {
  const config = RepositoryVersionedProfileConfigSchema.parse(baseline);
  const checks: RepositoryInspectionCheck[] = [
    {
      id: "source.integrity",
      template: "source.integrity.v1",
      tool: null,
      paths: [],
      required: true,
    },
    ...INSPECTION_TOOLS.map((tool) => ({
      id: `tool.${tool}`,
      template: "tool.version.v1" as const,
      tool,
      paths: [],
      required: tool === "git",
    })),
  ];
  const requiredTools = new Set(["git"]);
  const manifests = envelope.entries.filter((entry) =>
    /(?:^|\/)(?:package\.json|deno\.json|deno\.jsonc)$/.test(entry.path)
  );
  const objects = new Map<string, Record<string, unknown> | null>();
  for (const manifest of manifests) {
    let value: unknown;
    try {
      value = JSON.parse(
        decoder.decode(
          Uint8Array.from(
            atob(manifest.contentBase64),
            (character) => character.charCodeAt(0),
          ),
        ),
      );
    } catch {
      value = null;
    }
    objects.set(
      manifest.path,
      value !== null && typeof value === "object" && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null,
    );
  }
  const unreadablePaths: string[] = [];
  const unsupportedPaths: string[] = [];
  const skippedScriptPaths = new Set<string>();
  const skippedPaths = new Set(
    envelope.source.skipped.entries.map((entry) => entry.path),
  );
  const supportedChecks: RepositoryInspectionCheck[] = [];
  for (let index = 0; index < manifests.length; index++) {
    const manifest = manifests[index];
    const object = objects.get(manifest.path);
    const scripts = object
      ?.[manifest.path.endsWith("package.json") ? "scripts" : "tasks"];
    if (
      !object ||
      (scripts !== undefined &&
        (scripts === null || typeof scripts !== "object" ||
          Array.isArray(scripts)))
    ) {
      unreadablePaths.push(manifest.path);
      continue;
    }
    const commands = Object.entries((scripts ?? {}) as Record<string, unknown>)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    let unsupportedRecorded = false;
    for (let ordinal = 0; ordinal < commands.length; ordinal++) {
      const [, command] = commands[ordinal];
      const match = typeof command === "string"
        ? CHECK_COMMAND.exec(command)
        : null;
      const prefix = manifest.path.includes("/")
        ? manifest.path.slice(0, manifest.path.lastIndexOf("/") + 1)
        : "";
      const paths = match ? [`${prefix}${match[1]}`] : [];
      const tool = match ? "node" as const : null;
      const valid = tool !== null &&
        paths.every((path) =>
          envelope.entries.some((candidate) => candidate.path === path) &&
          RepositoryInspectionPathSchema.safeParse(path).success &&
          /\.(?:js|cjs|mjs)$/.test(path)
        );
      const skippedTargets = paths.filter((path) => skippedPaths.has(path));
      if (tool && skippedTargets.length > 0) {
        for (const path of skippedTargets) skippedScriptPaths.add(path);
        continue;
      }
      if (!valid) {
        if (!unsupportedRecorded) unsupportedPaths.push(manifest.path);
        unsupportedRecorded = true;
        continue;
      }
      supportedChecks.push({
        id: `manifest.${index}.check.${ordinal}`,
        template: "node.syntax.v1",
        tool,
        paths,
        required: true,
      });
    }
  }
  for (const entry of envelope.source.skipped.entries) {
    if (
      isManifestPath(entry.path) &&
      (entry.reason === "too_large" || entry.reason === "over_limit")
    ) unreadablePaths.push(entry.path);
  }
  unreadablePaths.sort();
  const skippedScripts = [...skippedScriptPaths].sort();
  const groupChecks: RepositoryInspectionCheck[] = [
    ...(unreadablePaths.length === 0 ? [] : [{
      id: "manifest.unreadable",
      template: "unsupported.v1" as const,
      tool: null,
      paths: listedGroupPaths(unreadablePaths),
      required: true,
      count: unreadablePaths.length,
    }]),
    ...(unsupportedPaths.length === 0 ? [] : [{
      id: "manifest.unsupported",
      template: "unsupported.v1" as const,
      tool: null,
      paths: listedGroupPaths(unsupportedPaths),
      required: false,
      count: unsupportedPaths.length,
    }]),
    ...(skippedScripts.length === 0 ? [] : [{
      id: "manifest.skipped",
      template: "unsupported.v1" as const,
      tool: null,
      paths: listedGroupPaths(skippedScripts),
      required: false,
      count: skippedScripts.length,
    }]),
  ];
  const room = INSPECTION_CHECK_LIMIT - checks.length - groupChecks.length;
  const boundedChecks = [
    ...checks,
    ...(supportedChecks.length > room
      ? [...supportedChecks.slice(0, room - 1), {
        id: "manifest.overflow",
        template: "unsupported.v1" as const,
        tool: null,
        paths: [],
        required: true,
      }]
      : supportedChecks),
    ...groupChecks,
  ];
  for (const check of boundedChecks) {
    if (
      check.tool !== null && check.template === "node.syntax.v1"
    ) requiredTools.add(check.tool);
  }
  for (const check of boundedChecks) {
    if (check.template === "tool.version.v1" && check.tool) {
      check.required = requiredTools.has(check.tool);
    }
  }
  const checkPolicy = {
    schemaVersion: 1 as const,
    platform: "linux" as const,
    tools: INSPECTION_TOOLS.map((tool) => ({
      tool,
      required: requiredTools.has(tool),
    })),
    checks: boundedChecks,
  };
  const basePolicy = config.fixedPolicy ?? {
    schemaVersion: 1 as const,
    commands: [],
    allowedEffects: ["evidence_only" as const],
    lockedConfiguration: {
      branches: true as const,
      worktree: true as const,
      checker: true as const,
    },
    decisions: [],
  };
  const detectedUnit = detectUnitTestCommand(
    basePolicy.commands,
    objects.get("package.json"),
  );
  const detectedCommands = [
    ...(detectedUnit === undefined ? [] : [detectedUnit]),
  ];
  detectedCommands.push(
    ...detectCiLaneCommands(
      [...basePolicy.commands, ...detectedCommands],
      objects.get("package.json"),
    ),
  );
  const fixedPolicy = config.fixedPolicy === undefined &&
      detectedCommands.length === 0
    ? undefined
    : {
      ...basePolicy,
      ...(detectedCommands.length === 0 ? {} : {
        commands: [...basePolicy.commands, ...detectedCommands],
        decisions: [
          ...basePolicy.decisions,
          ...detectedCommands.map((command) => ({
            commandId: command.id,
            mode: "require" as const,
          })),
        ],
      }),
      trustedChecker: {
        kind: "repository-inspection" as const,
        configDigest: createHash("sha256").update(canonicalJson(checkPolicy))
          .digest("hex"),
      },
    };
  return RepositoryObservedProfileConfigSchema.parse({
    schemaVersion: 2,
    workflow: config.workflow,
    branches: config.branches,
    worktree: config.worktree,
    checkPolicy,
    ...(fixedPolicy === undefined ? {} : { fixedPolicy }),
    // Agent bindings and overrides are repository intent, not observation:
    // carry them forward so the activated observed profile resolves the same
    // step agents and the same effective rules. Without the bindings a run on
    // an observed profile could never admit a model step (`model_agent_required`).
    ...(config.agentBindings === undefined
      ? {}
      : { agentBindings: config.agentBindings }),
    ...(config.repositoryRules === undefined
      ? {}
      : { repositoryRules: config.repositoryRules }),
    ...(config.toolRequirements === undefined
      ? {}
      : { toolRequirements: config.toolRequirements }),
  });
}
