import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import type { PgTransactionClient } from "@bakery/persistence";
import { readsByRange } from "@bakery/contracts/worker-input-read";
import {
  FAILED_CHECK_EVIDENCE_SLOT_PREFIX,
  REVIEWED_CHECK_EVIDENCE_SLOT_PREFIX,
} from "@bakery/contracts/check-evidence";
import { anyWriterOnlyArtifact } from "../knowledge/reviewer-isolation.ts";
import {
  folderInputDigest,
  folderInputRevision,
} from "../knowledge/storage-folder-input.ts";
import {
  readRunInputFolder,
  type RunInputFolder,
} from "../work/run-input-folders.ts";
import { insertRunInputPin } from "../work/run-input-pins.ts";

export type StepContextFile = Readonly<{
  path: string;
  digest: string;
  sizeBytes: number;
  mediaType: string;
  versionId: string;
  kind?: string;
  lazy?: true;
}>;

export type PinnedStepInput = Readonly<
  & {
    slot: string;
    path: string;
    digest: string;
    sizeBytes: number;
    mediaType: string;
    kind: string | null;
  }
  & (
    | { entryKind: "file"; versionId?: string; lazy?: true }
    | { entryKind: "folder"; files: readonly StepContextFile[] }
  )
>;

export const FOLDER_MEDIA_TYPE = "inode/directory";

const MAX_PATH_SEGMENT_BYTES = 255;
const MAX_KEPT_EXTENSION_BYTES = 32;

export function contextFileName(name: string): string {
  if (Buffer.byteLength(name) <= MAX_PATH_SEGMENT_BYTES) return name;
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 &&
      Buffer.byteLength(name.slice(dot)) <= MAX_KEPT_EXTENSION_BYTES
    ? name.slice(dot)
    : "";
  const tag = `~${createHash("sha256").update(name).digest("hex").slice(0, 8)}`;
  const room = MAX_PATH_SEGMENT_BYTES - Buffer.byteLength(tag + extension);
  let stem = "";
  for (const character of name.slice(0, name.length - extension.length)) {
    if (Buffer.byteLength(stem + character) > room) break;
    stem += character;
  }
  return stem + tag + extension;
}

function contextFolderPath(path: string): string {
  return path.split("/").map(contextFileName).join("/");
}

async function artifactKinds(
  transaction: PgTransactionClient,
  organizationId: string,
  artifactIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const found = await transaction.query<
    { id: string; artifact_type: string }
  >(
    `select id, artifact_type from bakery.artifacts
      where organization_id = $1 and id = any($2::uuid[])`,
    [organizationId, artifactIds],
  );
  return new Map(found.rows.map((row) => [row.id, row.artifact_type]));
}

async function folderStepInput(
  transaction: PgTransactionClient,
  organizationId: string,
  slot: string,
  folder: RunInputFolder,
): Promise<PinnedStepInput> {
  const kinds = await artifactKinds(
    transaction,
    organizationId,
    folder.files.flatMap((file) => file.artifactId ?? []),
  );
  const files = folder.files.map((file) => ({
    ...file,
    path: contextFolderPath(file.path),
  }));
  const renamed = files.some((file, index) =>
    file.path !== folder.files[index]!.path
  );
  return {
    entryKind: "folder",
    slot,
    path: slot,
    digest: renamed
      ? folderInputDigest(await folderInputRevision(files))
      : folder.digest,
    sizeBytes: files.reduce((sum, file) => sum + file.sizeBytes, 0),
    mediaType: FOLDER_MEDIA_TYPE,
    kind: null,
    files: files.map((file) => ({
      path: `${slot}/${file.path}`,
      digest: file.sha256,
      sizeBytes: file.sizeBytes,
      mediaType: file.mediaType,
      versionId: file.versionId,
      ...(file.artifactId === null
        ? {}
        : { kind: kinds.get(file.artifactId)! }),
      ...(readsByRange(file.sizeBytes) ? { lazy: true as const } : {}),
    })),
  };
}

/** The most slots one step may pin (the compiler caps them at the same number). */
export const MAX_STEP_CONTEXT_INPUTS = 32;

export type StepInputPinning =
  | Readonly<{ ok: true; inputs: readonly PinnedStepInput[] }>
  | Readonly<{ ok: false; code: string; message: string }>;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const SLOT_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** File extension a slot's bytes get, so a step can tell how to read them. */
const EXTENSION_BY_MEDIA_TYPE: Readonly<Record<string, string>> = Object.freeze(
  {
    "text/markdown": "md",
    "text/plain": "txt",
    "application/json": "json",
    "text/csv": "csv",
    "application/yaml": "yaml",
    "text/yaml": "yaml",
  },
);

/** The path a slot's bytes are written to, relative to the context directory. */
export function stepInputPath(slot: string, mediaType: string): string {
  const bare = mediaType.split(";")[0]!.trim().toLowerCase();
  return `${slot}.${EXTENSION_BY_MEDIA_TYPE[bare] ?? "bin"}`;
}

function refuse(
  slot: string,
  reason: string,
  code = "STEP_INPUT_UNAVAILABLE",
): StepInputPinning {
  return {
    ok: false,
    code,
    message: `Input slot ${slot} cannot be pinned: ${reason}.`,
  };
}

function refuseWriterOnly(slot: string): StepInputPinning {
  return refuse(
    slot,
    "a reviewer step is never given a writers-only document",
    "REVIEW_INPUT_FORBIDDEN",
  );
}

/**
 * What a slot's value names. A slot is normally bound to an artifact version id
 * (`$step.brief.artifact.versionId`); a full artifact reference is accepted
 * too, and then its artifact id and digest are checked against the stored
 * version rather than trusted.
 */
function artifactReference(
  value: unknown,
): { versionId: string; artifactId?: string; sha256?: string } | null {
  if (typeof value === "string") {
    return UUID_PATTERN.test(value) ? { versionId: value } : null;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const { artifactId, versionId, sha256 } = value as Record<string, unknown>;
  if (typeof versionId !== "string" || !UUID_PATTERN.test(versionId)) {
    return null;
  }
  if (
    artifactId !== undefined &&
    (typeof artifactId !== "string" || !UUID_PATTERN.test(artifactId))
  ) return null;
  if (
    sha256 !== undefined &&
    (typeof sha256 !== "string" || !SHA256_PATTERN.test(sha256))
  ) return null;
  return {
    versionId,
    ...(artifactId === undefined ? {} : { artifactId }),
    ...(sha256 === undefined ? {} : { sha256 }),
  };
}

export type StepSlot = Readonly<
  { slot: string; value: unknown; fileName?: string }
>;

export async function withFailedCheckEvidenceSlots(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    runId: string;
    action: string;
    input: Readonly<Record<string, unknown>>;
    declared: readonly StepSlot[];
  },
): Promise<readonly StepSlot[]> {
  const failedChecks = options.input.failedChecks;
  if (options.action !== "harness.repair" || !Array.isArray(failedChecks)) {
    return options.declared;
  }
  return await withCheckEvidenceSlots(transaction, {
    ...options,
    slotPrefix: FAILED_CHECK_EVIDENCE_SLOT_PREFIX,
    checkRunIds: failedChecks.map((check) =>
      (check as { checkRunId?: unknown } | null)?.checkRunId
    ),
  });
}

export async function withReviewedCheckEvidenceSlots(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    runId: string;
    action: string;
    input: Readonly<Record<string, unknown>>;
    declared: readonly StepSlot[];
  },
): Promise<readonly StepSlot[]> {
  const evidence = options.input.evidence;
  if (options.action !== "review.independent" || !Array.isArray(evidence)) {
    return options.declared;
  }
  return await withCheckEvidenceSlots(transaction, {
    ...options,
    slotPrefix: REVIEWED_CHECK_EVIDENCE_SLOT_PREFIX,
    checkRunIds: evidence,
  });
}

async function withCheckEvidenceSlots(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    runId: string;
    slotPrefix: string;
    checkRunIds: readonly unknown[];
    declared: readonly StepSlot[];
  },
): Promise<readonly StepSlot[]> {
  const checkRunIds = options.checkRunIds.flatMap((id) =>
    typeof id === "string" && UUID_PATTERN.test(id) ? [id] : []
  );
  if (
    checkRunIds.length === 0 ||
    options.declared.length >= MAX_STEP_CONTEXT_INPUTS
  ) return options.declared;
  const evidence = await transaction.query<
    { id: string; check_id: string; evidence_version_id: string }
  >(
    `select run.id, run.check_id, run.evidence_version_id
       from bakery.check_runs run
       join bakery.artifact_versions version
         on version.organization_id = run.organization_id
        and version.id = run.evidence_version_id
      where run.organization_id = $1 and run.run_id = $2
        and run.id = any($3::uuid[])
        and version.publication_status = 'current'`,
    [options.organizationId, options.runId, checkRunIds],
  );
  const versionOf = new Map(
    evidence.rows.map((row) => [row.id, row] as const),
  );
  const taken = new Set(options.declared.map((item) => item.slot));
  const slots = [...options.declared];
  for (const [index, checkRunId] of checkRunIds.entries()) {
    const row = versionOf.get(checkRunId);
    const slot = `${options.slotPrefix}${index + 1}`;
    if (row === undefined || taken.has(slot)) continue;
    if (slots.length >= MAX_STEP_CONTEXT_INPUTS) break;
    slots.push({
      slot,
      value: row.evidence_version_id,
      fileName: `${row.check_id}.json`,
    });
  }
  return slots;
}

export async function withRunAttachmentSlots(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    runId: string;
    runStepId: string;
    modelStep: boolean;
    versionIds: unknown;
    declared: readonly StepSlot[];
  },
): Promise<readonly StepSlot[]> {
  if (!Array.isArray(options.versionIds) || options.versionIds.length === 0) {
    return options.declared;
  }
  const earlierStepHadAJob = await transaction.query(
    `select 1
       from bakery.jobs job
       join bakery.run_steps step
         on step.organization_id = job.organization_id
        and step.id = job.run_step_id
      where step.organization_id = $1 and step.run_id = $2 and step.id <> $3
      limit 1`,
    [options.organizationId, options.runId, options.runStepId],
  );
  const firstJob = earlierStepHadAJob.rows.length === 0;
  if (!firstJob && !options.modelStep) return options.declared;
  const versionIds = firstJob ? options.versionIds : options.versionIds.slice(
    0,
    Math.max(0, MAX_STEP_CONTEXT_INPUTS - options.declared.length),
  );
  const names = await transaction.query<{ id: string; name: string }>(
    `select version.id, entry.name
       from bakery.artifact_versions version
       join bakery.storage_entries entry
         on entry.organization_id = version.organization_id
        and entry.artifact_id = version.artifact_id
      where version.organization_id = $1 and version.id = any($2::uuid[])`,
    [options.organizationId, options.versionIds],
  );
  const nameOf = new Map(names.rows.map((row) => [row.id, row.name]));
  const taken = new Set(options.declared.map((item) => item.slot));
  const slots = [...options.declared];
  let number = 0;
  for (const versionId of versionIds) {
    do number++; while (taken.has(`attachment-${number}`));
    slots.push({
      slot: `attachment-${number}`,
      value: versionId,
      fileName: nameOf.get(versionId),
    });
  }
  return slots;
}

/**
 * Pins what each declared input slot of a step resolved to.
 *
 * The slot's value must name an artifact version, by id or by full reference.
 * The version is read for the organization; a reference that also names an
 * artifact or a digest must match the stored version, so a reference whose bytes
 * moved is refused, never followed. Each version is pinned for the run, so the route that
 * serves an attempt's inputs checks the same digest, and the returned list is
 * what the job carries to the worker. A step with no slots pins nothing.
 */
export async function pinStepContextInputs(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    runId: string;
    slots: readonly StepSlot[];
    reviewer?: boolean;
  },
): Promise<StepInputPinning> {
  if (options.slots.length > MAX_STEP_CONTEXT_INPUTS) {
    return refuse("*", "the step declares more slots than a step may pin");
  }
  const pinned: PinnedStepInput[] = [];
  const seen = new Set<string>();
  for (const { slot, value, fileName } of options.slots) {
    if (!SLOT_PATTERN.test(slot) || seen.has(slot)) {
      return refuse(slot, "the slot name is not a unique file stem");
    }
    seen.add(slot);
    const reference = artifactReference(value);
    if (reference === null) {
      return refuse(slot, "its value does not name an artifact version");
    }
    if (typeof value === "string") {
      const folder = await readRunInputFolder(transaction, {
        organizationId: options.organizationId,
        runId: options.runId,
        id: value,
      });
      if (folder) {
        if (
          options.reviewer === true && await anyWriterOnlyArtifact(
            transaction,
            options.organizationId,
            folder.files.flatMap((file) => file.artifactId ?? []),
          )
        ) return refuseWriterOnly(slot);
        pinned.push(
          await folderStepInput(
            transaction,
            options.organizationId,
            slot,
            folder,
          ),
        );
        continue;
      }
    }
    const found = await transaction.query<{
      id: string;
      artifact_id: string;
      sha256: string;
      size_bytes: number | string;
      media_type: string;
      publication_status: string;
      artifact_type: string;
    }>(
      `select version.id, version.artifact_id, version.sha256, version.size_bytes,
              version.media_type, version.publication_status, artifact.artifact_type
         from bakery.artifact_versions version
         join bakery.artifacts artifact
           on artifact.organization_id = version.organization_id
          and artifact.id = version.artifact_id
        where version.organization_id = $1 and version.id = $2::uuid`,
      [options.organizationId, reference.versionId],
    );
    const version = found.rows[0];
    if (!version) return refuse(slot, "the artifact version does not exist");
    // A staged version is unvetted and a refused one failed its kind (O29): a
    // step never pins either.
    if (version.publication_status !== "current") {
      return refuse(
        slot,
        `artifact version ${version.id} is ${version.publication_status}, not current`,
      );
    }
    if (
      reference.artifactId !== undefined &&
      version.artifact_id !== reference.artifactId
    ) {
      return refuse(slot, "the version belongs to another artifact");
    }
    if (reference.sha256 !== undefined && version.sha256 !== reference.sha256) {
      return refuse(slot, "the version no longer has the referenced digest");
    }
    if (
      options.reviewer === true && await anyWriterOnlyArtifact(
        transaction,
        options.organizationId,
        [version.artifact_id],
      )
    ) return refuseWriterOnly(slot);
    const sizeBytes = Number(version.size_bytes);
    await insertRunInputPin(transaction, {
      organizationId: options.organizationId,
      runId: options.runId,
      artifactId: version.artifact_id,
      versionId: version.id,
      sha256: version.sha256,
      sizeBytes,
    });
    pinned.push({
      entryKind: "file",
      slot,
      path: fileName === undefined
        ? stepInputPath(slot, version.media_type)
        : `${slot}/${contextFileName(fileName.replaceAll("\\", "-"))}`,
      digest: version.sha256,
      sizeBytes,
      mediaType: version.media_type,
      kind: version.artifact_type,
      ...(readsByRange(sizeBytes)
        ? { lazy: true as const, versionId: version.id }
        : {}),
    });
  }
  return { ok: true, inputs: Object.freeze(pinned) };
}
