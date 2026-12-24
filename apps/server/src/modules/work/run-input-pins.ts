import type { PgTransactionClient } from "@bakery/persistence";
import { declaredArtifactVersionIds } from "./declared-input-versions.ts";
import type { ActionContext } from "@bakery/contracts/action-registry";
import { StandardError, unprocessable } from "@bakery/contracts/http";
import { readsByRange } from "@bakery/contracts/worker-input-read";
import { isOrganizationAdmin } from "../knowledge/folder-access-store.ts";
import { readableEntry } from "../knowledge/storage-reads.ts";
import { readStorageLimits } from "../knowledge/storage-working-areas.ts";
import {
  pinStoragePath,
  resolveStoragePath,
  StorageNameError,
  type StoragePin,
  storageQueryOf,
} from "../knowledge/storage-tree.ts";
import {
  type FolderRefusal,
  type FolderSnapshot,
  MAX_RUN_INPUT_WHOLE_BYTES,
  recordInputFolder,
  runExceedsInputBounds,
  snapshotInputFolder,
} from "./run-input-folders.ts";

export type ConnectionInputIngest = (path: string) => Promise<StoragePin>;

/**
 * Refuses a version that is not published as current (O29, #437).
 *
 * A version under a kind with a probe-backed rule is staged until the probe
 * answers and refused if the answer fails the kind; a run must never pin bytes
 * that are unvetted or were refused. The issue names the version and its status
 * so a caller can tell "wait for the probe" from "pick another version".
 */
export function assertPinnableVersion(
  path: readonly (string | number)[],
  version: { readonly id: string; readonly publication_status: string },
): void {
  if (version.publication_status === "current") return;
  throw new StandardError({
    code: "UNPROCESSABLE",
    params: {
      issues: [{
        path,
        code: "input_artifact_version_not_current",
        message:
          `artifact version ${version.id} is ${version.publication_status}, not current, so it cannot be a run input`,
      }],
    },
  });
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function readDirectInputVersionIds(
  transaction: PgTransactionClient,
  options: Readonly<{ organizationId: string; runId: string }>,
): Promise<ReadonlySet<string>> {
  const key = [options.organizationId, options.runId];
  const run = await transaction.query<{ inputs: unknown }>(
    `select snapshot -> 'inputs' as inputs from bakery.workflow_runs
      where organization_id = $1 and id = $2`,
    key,
  );
  const named = await transaction.query<{ id: string }>(
    `select artifact_version_id as id from bakery.run_input_paths
      where organization_id = $1 and run_id = $2`,
    key,
  );
  return new Set([
    ...declaredArtifactVersionIds(run.rows[0]?.inputs),
    ...named.rows.map((row) => row.id),
  ]);
}

/** Pins one version for a run: the row a worker's read is checked against. */
export async function insertRunInputPin(
  transaction: PgTransactionClient,
  pin: {
    organizationId: string;
    runId: string;
    artifactId: string;
    versionId: string;
    sha256: string;
    sizeBytes: number;
  },
): Promise<void> {
  await transaction.query(
    `insert into bakery.run_input_pins (
       organization_id, run_id, artifact_id, artifact_version_id,
       sha256, size_bytes
     ) values ($1, $2, $3, $4, $5, $6)
     on conflict (organization_id, run_id, artifact_version_id) do nothing`,
    [
      pin.organizationId,
      pin.runId,
      pin.artifactId,
      pin.versionId,
      pin.sha256,
      pin.sizeBytes,
    ],
  );
}

/**
 * Pins, at admission, the exact version each declared input resolved to.
 *
 * The pin carries the digest and size the bytes had at this moment, so a later
 * publication of the same path cannot change what the run reads. A declared
 * version that does not exist for this organization is refused here rather
 * than left to fail later as a hole in the context: a partial pin must not
 * produce a context with missing files.
 */
export async function pinDeclaredRunInputs(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    runId: string;
    inputs: unknown;
  },
): Promise<void> {
  for (const versionId of declaredArtifactVersionIds(options.inputs)) {
    if (!UUID_PATTERN.test(versionId)) {
      throw unprocessable(
        ["inputs"],
        "input_artifact_version_invalid",
      );
    }
    const version = await transaction.query<
      {
        id: string;
        artifact_id: string;
        sha256: string;
        size_bytes: number;
        publication_status: string;
      }
    >(
      `select id, artifact_id, sha256, size_bytes, publication_status
         from bakery.artifact_versions
        where organization_id = $1 and id = $2::uuid`,
      [options.organizationId, versionId],
    );
    const row = version.rows[0];
    if (!row) {
      throw unprocessable(["inputs"], "input_artifact_unavailable");
    }
    assertPinnableVersion(["inputs"], row);
    await insertRunInputPin(transaction, {
      organizationId: options.organizationId,
      runId: options.runId,
      artifactId: row.artifact_id,
      versionId: row.id,
      sha256: row.sha256,
      sizeBytes: row.size_bytes,
    });
  }
}

/** The most path inputs one run may name, so admission does a bounded number of lookups. */
export const MAX_INPUT_PATHS = 100;

export type ResolvedFilePath = Readonly<{
  inputName: string;
  storagePath: string;
  entryId: string;
  artifactId: string;
  versionId: string;
  sha256: string;
}>;

export type ResolvedFolderPath = Readonly<{
  inputName: string;
  storagePath: string;
  folder: FolderSnapshot;
}>;

export type ResolvedInputPath = ResolvedFilePath | ResolvedFolderPath;

export async function readableByCaller(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    principalId: string;
    context: Pick<ActionContext, "agentSession" | "sessionScopes">;
  },
  entryId: string,
): Promise<boolean> {
  try {
    await readableEntry(
      options.context,
      transaction,
      options.organizationId,
      options.principalId,
      {
        isAdmin: await isOrganizationAdmin(
          transaction,
          options.organizationId,
          options.principalId,
        ),
      },
      entryId,
    );
    return true;
  } catch (error) {
    if (error instanceof StandardError && error.code === "RESOURCE_NOT_FOUND") {
      return false;
    }
    throw error;
  }
}

async function snapshotFolderPath(
  transaction: PgTransactionClient,
  options: Parameters<typeof readableByCaller>[1],
  path: string,
): Promise<FolderSnapshot | FolderRefusal | undefined> {
  const folder = await resolveStoragePath(storageQueryOf(transaction), {
    organizationId: options.organizationId,
    path,
  });
  if (folder?.kind !== "folder") return undefined;
  const readable = (entryId: string) =>
    readableByCaller(transaction, options, entryId);
  if (!await readable(folder.id)) return "input_storage_path_unavailable";
  return await snapshotInputFolder(transaction, {
    organizationId: options.organizationId,
    folderId: folder.id,
    readable,
  });
}

export async function resolveInputPaths(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    principalId: string;
    context: Pick<ActionContext, "agentSession" | "sessionScopes">;
    inputs: unknown;
    inputPaths: unknown;
    connections?: ConnectionInputIngest;
  },
): Promise<{ inputs: unknown; resolved: ResolvedInputPath[] }> {
  if (options.inputPaths === undefined || options.inputPaths === null) {
    return { inputs: options.inputs, resolved: [] };
  }
  const paths = options.inputPaths;
  if (typeof paths !== "object" || Array.isArray(paths)) {
    throw unprocessable(["inputPaths"], "input_paths_not_object");
  }
  const named = Object.entries(paths as Record<string, unknown>);
  if (named.length > MAX_INPUT_PATHS) {
    throw unprocessable(["inputPaths"], "input_storage_paths_too_many");
  }
  const supplied = options.inputs;
  if (
    supplied !== null && supplied !== undefined &&
    (typeof supplied !== "object" || Array.isArray(supplied))
  ) {
    throw unprocessable(["inputs"], "inputs_not_object");
  }
  const merged: Record<string, unknown> = {
    ...((supplied ?? {}) as Record<string, unknown>),
  };
  const db = storageQueryOf(transaction);
  const resolved: ResolvedInputPath[] = [];
  for (const [inputName, path] of named) {
    if (inputName === "" || typeof path !== "string") {
      throw unprocessable(
        ["inputPaths", inputName],
        "input_storage_path_invalid",
      );
    }
    if (Object.hasOwn(merged, inputName)) {
      throw unprocessable(
        ["inputPaths", inputName],
        "input_storage_path_conflict",
      );
    }
    let pin;
    try {
      pin = isConnectionsPath(path)
        ? options.connections === undefined
          ? undefined
          : await options.connections(path)
        : await pinStoragePath(db, {
          organizationId: options.organizationId,
          path,
        });
    } catch (error) {
      if (error instanceof StorageNameError) {
        throw unprocessable(
          ["inputPaths", inputName],
          "input_storage_path_invalid",
        );
      }
      throw error;
    }
    if (!pin && !isConnectionsPath(path)) {
      const folder = await snapshotFolderPath(transaction, options, path);
      if (typeof folder === "string") {
        throw unprocessable(["inputPaths", inputName], folder);
      }
      if (folder) {
        merged[inputName] = folder.id;
        resolved.push({ inputName, storagePath: path, folder });
        continue;
      }
    }
    if (!pin || !(await readableByCaller(transaction, options, pin.entryId))) {
      throw unprocessable(
        ["inputPaths", inputName],
        "input_storage_path_unavailable",
      );
    }
    merged[inputName] = pin.versionId;
    resolved.push({
      inputName,
      storagePath: pin.label,
      entryId: pin.entryId,
      artifactId: pin.artifactId,
      versionId: pin.versionId,
      sha256: pin.sha256,
    });
  }
  return { inputs: merged, resolved };
}

async function recordFolderPath(
  transaction: PgTransactionClient,
  run: Readonly<{ organizationId: string; runId: string }>,
  item: ResolvedFolderPath,
): Promise<void> {
  for (const file of item.folder.files) {
    if (file.artifactId === null) continue;
    await insertRunInputPin(transaction, {
      organizationId: run.organizationId,
      runId: run.runId,
      artifactId: file.artifactId,
      versionId: file.versionId,
      sha256: file.sha256,
      sizeBytes: file.sizeBytes,
    });
  }
  await recordInputFolder(transaction, {
    organizationId: run.organizationId,
    runId: run.runId,
    inputName: item.inputName,
    storagePath: item.storagePath,
    snapshot: item.folder,
  });
}

/**
 * Pins what each path resolved to and records the path as a label, in the run's
 * admission transaction. The pin is the same row a declared version input gets,
 * keyed by the run and the version, so the worker reads exactly these bytes
 * whatever the path points at later.
 */
export async function recordInputPaths(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    runId: string;
    resolved: readonly ResolvedInputPath[];
  },
): Promise<void> {
  for (const item of options.resolved) {
    if ("folder" in item) {
      await recordFolderPath(transaction, options, item);
      continue;
    }
    const version = await transaction.query<
      { id: string; size_bytes: number; publication_status: string }
    >(
      `select id, size_bytes, publication_status from bakery.artifact_versions
        where organization_id = $1 and id = $2`,
      [options.organizationId, item.versionId],
    );
    if (!version.rows[0]) {
      throw unprocessable(
        ["inputPaths", item.inputName],
        "input_storage_path_unavailable",
      );
    }
    assertPinnableVersion(["inputPaths", item.inputName], version.rows[0]);
    await insertRunInputPin(transaction, {
      organizationId: options.organizationId,
      runId: options.runId,
      artifactId: item.artifactId,
      versionId: item.versionId,
      sha256: item.sha256,
      sizeBytes: version.rows[0].size_bytes,
    });
    await transaction.query(
      `insert into bakery.run_input_paths (
         organization_id, run_id, input_name, storage_path, entry_id,
         artifact_id, artifact_version_id, sha256
       ) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        options.organizationId,
        options.runId,
        item.inputName,
        item.storagePath,
        item.entryId,
        item.artifactId,
        item.versionId,
        item.sha256,
      ],
    );
  }
  await refuseOversizedFolders(transaction, options);
}

async function refuseOversizedFolders(
  transaction: PgTransactionClient,
  options: Parameters<typeof recordInputPaths>[1],
): Promise<void> {
  const folders = options.resolved.filter((item) => "folder" in item);
  const [first] = folders;
  if (first === undefined) return;
  const exceeds = await runExceedsInputBounds(transaction, {
    organizationId: options.organizationId,
    runId: options.runId,
    folders: folders.map((item) => item.folder),
  });
  if (exceeds) {
    throw unprocessable(
      ["inputPaths", first.inputName],
      "input_storage_folder_too_large",
    );
  }
}

export type RunAttachment = Readonly<{
  versionId: string;
  artifactId: string;
  sha256: string;
  sizeBytes: number;
}>;

export async function attachmentByteLimit(
  transaction: PgTransactionClient,
  organizationId: string,
): Promise<number> {
  return (await readStorageLimits(transaction, organizationId)).maxFileBytes;
}

export const MAX_DEFAULT_ATTACHMENTS = 10;

export async function readTaskAttachmentVersionIds(
  transaction: PgTransactionClient,
  options: Readonly<{ organizationId: string; taskId: string }>,
): Promise<string[]> {
  const found = await transaction.query<{ id: string }>(
    `select version.id
       from bakery.artifacts artifact
       join bakery.artifact_versions version
         on version.organization_id = artifact.organization_id
        and version.id = artifact.current_version_id
       join bakery.storage_entries entry
         on entry.organization_id = artifact.organization_id
        and entry.artifact_id = artifact.id
        and entry.trashed_at is null
      where artifact.organization_id = $1 and artifact.task_id = $2
        and artifact.artifact_type = 'attachment'
        and version.metadata -> 'reference' is null
        and version.metadata -> 'targetVersionId' is null
      order by artifact.created_at asc, artifact.id asc`,
    [options.organizationId, options.taskId],
  );
  return found.rows.map((row) => row.id);
}

export async function requestedAttachmentIds(
  transaction: PgTransactionClient,
  options: Readonly<{
    organizationId: string;
    taskId: string;
    named: readonly string[] | undefined;
  }>,
): Promise<readonly string[]> {
  return options.named ??
    await readTaskAttachmentVersionIds(transaction, options);
}

export function fitDefaultAttachments(
  taken: readonly RunAttachment[],
  defaults: readonly RunAttachment[],
): readonly RunAttachment[] {
  const present = new Set(taken.map((item) => item.versionId));
  const wholeBytes = (item: RunAttachment) =>
    readsByRange(item.sizeBytes) ? 0 : item.sizeBytes;
  let total = taken.reduce((sum, item) => sum + wholeBytes(item), 0);
  const fitted: RunAttachment[] = [];
  for (const item of defaults) {
    if (fitted.length === MAX_DEFAULT_ATTACHMENTS) break;
    if (present.has(item.versionId)) continue;
    const bytes = wholeBytes(item);
    if (bytes > 0 && total + bytes > MAX_RUN_INPUT_WHOLE_BYTES) continue;
    total += bytes;
    fitted.push(item);
  }
  return fitted;
}

async function attachableByCaller(
  transaction: PgTransactionClient,
  options: Parameters<typeof resolveRunAttachments>[1],
  entryId: string,
): Promise<boolean> {
  try {
    return await readableByCaller(transaction, options, entryId);
  } catch (error) {
    const forbidden = error instanceof StandardError &&
      error.code === "AUTH_FORBIDDEN";
    if (forbidden && options.skipUnusable) return false;
    throw error;
  }
}

export async function resolveRunAttachments(
  transaction: PgTransactionClient,
  options: Parameters<typeof readableByCaller>[1] & {
    taskId: string;
    versionIds: readonly string[];
    skipUnusable?: boolean;
  },
): Promise<readonly RunAttachment[]> {
  const attachments: RunAttachment[] = [];
  const maxFileBytes = await attachmentByteLimit(
    transaction,
    options.organizationId,
  );
  for (const [index, versionId] of new Set(options.versionIds).entries()) {
    const path = ["attachmentVersionIds", Number(index)];
    const found = await transaction.query<{
      artifact_id: string;
      entry_id: string;
      sha256: string;
      size_bytes: number | string;
      publication_status: string;
      id: string;
    }>(
      `select version.id, version.artifact_id, version.sha256,
              version.size_bytes, version.publication_status,
              entry.id as entry_id
         from bakery.artifact_versions version
         join bakery.artifacts artifact
           on artifact.organization_id = version.organization_id
          and artifact.id = version.artifact_id
         join bakery.storage_entries entry
           on entry.organization_id = artifact.organization_id
          and entry.artifact_id = artifact.id
        where version.organization_id = $1 and version.id = $2
          and artifact.task_id = $3 and artifact.artifact_type = 'attachment'`,
      [options.organizationId, versionId, options.taskId],
    );
    const version = found.rows[0];
    if (
      !version ||
      !await attachableByCaller(transaction, options, version.entry_id)
    ) {
      if (options.skipUnusable) continue;
      throw unprocessable(path, "attachment_unavailable");
    }
    const sizeBytes = Number(version.size_bytes);
    if (
      options.skipUnusable &&
      (version.publication_status !== "current" || sizeBytes > maxFileBytes)
    ) continue;
    assertPinnableVersion(path, version);
    if (sizeBytes > maxFileBytes) {
      throw unprocessable(path, "attachment_too_large");
    }
    attachments.push({
      versionId: version.id,
      artifactId: version.artifact_id,
      sha256: version.sha256,
      sizeBytes,
    });
  }
  return attachments;
}

export async function recordRunAttachments(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    runId: string;
    attachments: readonly RunAttachment[];
    resolved: readonly ResolvedInputPath[];
  },
): Promise<void> {
  if (options.attachments.length === 0) return;
  for (const attachment of options.attachments) {
    await insertRunInputPin(transaction, {
      organizationId: options.organizationId,
      runId: options.runId,
      ...attachment,
    });
  }
  const exceeds = await runExceedsInputBounds(transaction, {
    organizationId: options.organizationId,
    runId: options.runId,
    folders: options.resolved.flatMap((item) =>
      "folder" in item ? [item.folder] : []
    ),
  });
  if (exceeds) {
    throw unprocessable(["attachmentVersionIds"], "attachments_too_large");
  }
}

export type RunInputPin = {
  artifactVersionId: string;
  artifactId: string;
  sha256: string;
  sizeBytes: number;
};

/** The pins recorded for a run, ordered as they were created. */
export async function readRunInputPins(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<RunInputPin[]> {
  const result = await transaction.query<
    {
      artifact_version_id: string;
      artifact_id: string;
      sha256: string;
      size_bytes: number;
    }
  >(
    `select artifact_version_id, artifact_id, sha256, size_bytes
       from bakery.run_input_pins
      where organization_id = $1 and run_id = $2
      order by created_at asc, id asc`,
    [organizationId, runId],
  );
  return result.rows.map((row) => ({
    artifactVersionId: row.artifact_version_id,
    artifactId: row.artifact_id,
    sha256: row.sha256,
    sizeBytes: row.size_bytes,
  }));
}

function isConnectionsPath(path: string): boolean {
  const first = path.split("/")[1] ?? "";
  return path.startsWith("/") &&
    first.normalize("NFC").trim().toLowerCase() === "connections";
}
