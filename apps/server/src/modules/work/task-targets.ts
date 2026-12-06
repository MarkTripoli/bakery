import type { ActionContext } from "@bakery/contracts/action-registry";
import {
  contractSchemas,
  organizationId as toOrganizationId,
  principalId as toPrincipalId,
} from "@bakery/contracts/contracts";
import { StandardError, unprocessable } from "@bakery/contracts/http";
import { takesTextChange } from "@bakery/contracts/task-target-types";
import type {
  WorkflowNode,
  WorkflowSemanticDocument,
  WorkflowValueNode,
} from "@bakery/contracts/workflow-compiler";
import { appendAudit } from "@bakery/persistence/event-audit";
import type { z } from "zod";
import { resolveOrganizationActor } from "../auth/adapters/authority-postgres.ts";
import type { OrganizationActor } from "../auth/application/authority.ts";
import { authorize } from "../auth/application/authorize.ts";
import type { PgTransactionClient } from "../../platform/database.ts";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import { createTaskArtifact } from "../knowledge/artifact-uploads.ts";
import {
  isOrganizationAdmin,
  mayEditAt,
} from "../knowledge/folder-access-store.ts";
import { commitArtifactVersion } from "../knowledge/persistence.ts";
import { readBlobBytes } from "../knowledge/reads.ts";
import { assertStoredBytes } from "../knowledge/stored-bytes.ts";
import { readableEntry } from "../knowledge/storage-reads.ts";
import {
  type FileBytes,
  writableParent,
  writeWorkingFile,
} from "../knowledge/storage-working-areas.ts";
import { withWholeFileSlot } from "../knowledge/whole-file-slot.ts";
import { internalContext } from "../workflows/automations/start.ts";
import { HUMAN_APPROVAL_STEP_KEY } from "./human-approval.ts";
import { readableTaskClause } from "./run-activity.ts";
import {
  assertPinnableVersion,
  attachmentByteLimit,
  type RunAttachment,
} from "./run-input-pins.ts";
import { requireWorkTransaction } from "./work-transaction.ts";

const ARTIFACT_PUBLISH_ACTION = "artifact.publish";
const ARTIFACT_NAME_LIMIT = 200;
const ENTRY_NAME_BYTES = 255;
const EXTENSION_LIMIT = 32;
const TITLE_LABEL_LIMIT = 80;
const TITLE_LABEL_BYTES = 120;
const NAME_ATTEMPTS = 20;
const characters = new Intl.Segmenter();
const utf8 = new TextEncoder();

export const TargetState = {
  AwaitingResult: "awaiting_result",
  NeedsChoice: "needs_choice",
  Saved: "saved",
} as const;

type TargetRow = Readonly<{
  task_id: string;
  file_id: string;
  base_version_id: string;
  state: (typeof TargetState)[keyof typeof TargetState];
  result_version_id: string | null;
  saved_file_id: string | null;
  saved_version_id: string | null;
}>;

type Caller = Readonly<{
  context: ActionContext;
  transaction: PgTransactionClient;
  organizationId: string;
  principalId: string;
  actor: OrganizationActor;
}>;

type RecordOwner = Readonly<{
  artifactId: string;
  taskId: string;
  applicationId: string | null;
  repositoryId: string | null;
  conversationId: string | null;
  artifactType: z.infer<typeof contractSchemas.ArtifactCreate>["artifactType"];
  revision: number;
  version: number;
}>;

type TargetFile = Readonly<{
  fileId: string;
  name: string;
  path: string;
  trashed: boolean;
  entryVersion: number;
  currentVersionId: string | null;
  record: RecordOwner | null;
}>;

type FileVersion = Readonly<{
  id: string;
  revision: number;
  sha256: string;
  sizeBytes: number;
  mediaType: string;
  blobId: string | null;
  content: Uint8Array | null;
}>;

function callerOf(context: ActionContext): Caller {
  const { transaction, organizationId, principalId, actor } =
    requireWorkTransaction(context);
  return { context, transaction, organizationId, principalId, actor };
}

function isPerson(caller: Caller): boolean {
  return caller.actor.subject.principalType === "human" &&
    caller.context.agentSession === undefined;
}

async function orNothing<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof StandardError) return null;
    throw error;
  }
}

async function recordOwner(
  caller: Caller,
  artifactId: string,
  access: "view" | "edit",
): Promise<(RecordOwner & { currentVersionId: string | null }) | null> {
  const reach = readableTaskClause(caller.actor, 3);
  const found = await caller.transaction.query<{
    task_id: string;
    application_id: string | null;
    repository_id: string | null;
    conversation_id: string | null;
    artifact_type: RecordOwner["artifactType"];
    revision: number;
    version: number;
    current_version_id: string | null;
  }>(
    `select artifact.task_id, task.application_id, task.repository_id,
            task.conversation_id, artifact.artifact_type, artifact.revision,
            artifact.version, artifact.current_version_id
       from bakery.artifacts artifact
       join bakery.tasks task
         on task.organization_id = artifact.organization_id
        and task.id = artifact.task_id
      where artifact.organization_id = $1 and artifact.id = $2
        and artifact.artifact_type <> 'log'
        and task.archived_at is null and ${reach.sql}
        and not exists (
          select 1 from bakery.applications application
           where application.organization_id = task.organization_id
             and application.id = task.application_id
             and application.archived_at is not null
        )
      ${access === "edit" ? "for update of artifact" : ""}`,
    [caller.organizationId, artifactId, ...reach.values],
  );
  const row = found.rows[0];
  if (!row) return null;
  return {
    artifactId,
    taskId: row.task_id,
    applicationId: row.application_id,
    repositoryId: row.repository_id,
    conversationId: row.conversation_id,
    artifactType: row.artifact_type,
    revision: Number(row.revision),
    version: Number(row.version),
    currentVersionId: row.current_version_id,
  };
}

async function targetFile(
  caller: Caller,
  fileId: string,
  access: "view" | "edit",
): Promise<TargetFile | null> {
  const found = await fileEvenTrashed(caller, fileId, access);
  return found && !found.trashed ? found : null;
}

async function fileEvenTrashed(
  caller: Caller,
  fileId: string,
  access: "view" | "edit",
): Promise<TargetFile | null> {
  const { transaction, organizationId, principalId } = caller;
  const isAdmin = await isOrganizationAdmin(
    transaction,
    organizationId,
    principalId,
  );
  const entry = await orNothing(() =>
    readableEntry(
      caller.context,
      transaction,
      organizationId,
      principalId,
      { isAdmin },
      fileId,
    )
  );
  if (!entry || entry.kind !== "file" || entry.purged_at !== null) return null;
  if (
    access === "edit" &&
    !await mayEditAt(transaction, organizationId, principalId, entry.id)
  ) return null;
  const stored = await transaction.query<{ version: string | number }>(
    `select version from bakery.storage_entries
      where organization_id = $1 and id = $2`,
    [organizationId, entry.id],
  );
  const shared = {
    fileId: entry.id,
    name: entry.name,
    path: entry.path,
    trashed: entry.path.startsWith("/trash/"),
    entryVersion: Number(stored.rows[0]!.version),
  };
  if (entry.artifact_id === null) {
    if (
      access === "edit" &&
      !await orNothing(() =>
        writableParent(transaction, organizationId, principalId, entry.path)
      )
    ) return null;
    return {
      ...shared,
      currentVersionId: entry.current_version_id,
      record: null,
    };
  }
  const owner = await recordOwner(caller, entry.artifact_id, access);
  if (!owner) return null;
  const { currentVersionId, ...record } = owner;
  return { ...shared, currentVersionId, record };
}

const VERSION_COLUMNS =
  "id, revision, sha256, size_bytes, media_type, blob_id, content";

const WORKING_VERSION = `select ${VERSION_COLUMNS}
  from bakery.storage_file_versions
 where organization_id = $1 and id = $2 and entry_id = $3`;

const RECORD_VERSION = `select ${VERSION_COLUMNS}
  from bakery.artifact_versions
 where organization_id = $1 and id = $2 and artifact_id = $3
   and publication_status = 'current' and purged_at is null`;

const PUBLISHED_VERSION = `select ${VERSION_COLUMNS}
  from bakery.artifact_versions
 where organization_id = $1 and id = $2 and task_id = $3
   and publication_status = 'current' and purged_at is null`;

async function queryVersion(
  transaction: PgTransactionClient,
  sql: string,
  values: readonly string[],
): Promise<FileVersion | null> {
  const found = await transaction.query<{
    id: string;
    revision: number;
    sha256: string;
    size_bytes: string | number;
    media_type: string;
    blob_id: string | null;
    content: Uint8Array | null;
  }>(sql, [...values]);
  const row = found.rows[0];
  return row
    ? {
      id: row.id,
      revision: Number(row.revision),
      sha256: row.sha256,
      sizeBytes: Number(row.size_bytes),
      mediaType: row.media_type,
      blobId: row.blob_id,
      content: row.content,
    }
    : null;
}

function fileVersion(
  caller: Pick<Caller, "transaction" | "organizationId">,
  file: TargetFile,
  versionId: string,
): Promise<FileVersion | null> {
  return queryVersion(
    caller.transaction,
    file.record === null ? WORKING_VERSION : RECORD_VERSION,
    [caller.organizationId, versionId, file.record?.artifactId ?? file.fileId],
  );
}

function resultVersion(
  caller: Pick<Caller, "transaction" | "organizationId">,
  taskId: string,
  versionId: string,
): Promise<FileVersion | null> {
  return queryVersion(caller.transaction, PUBLISHED_VERSION, [
    caller.organizationId,
    versionId,
    taskId,
  ]);
}

async function bytesOf(
  organizationId: string,
  version: FileVersion,
  blobStore: OrganizationBlobStore | undefined,
): Promise<Uint8Array> {
  const stored = { sha256: version.sha256, size_bytes: version.sizeBytes };
  if (version.content === null) {
    return await withWholeFileSlot(() =>
      readBlobBytes(blobStore, organizationId, stored)
    );
  }
  const content = new Uint8Array(version.content);
  if (content.byteLength !== version.sizeBytes) {
    throw new StandardError({ code: "ARTIFACT_CONTENT_MISMATCH" });
  }
  await assertStoredBytes(stored, content, { mismatch: "content-mismatch" });
  return content;
}

async function takesChanges(
  caller: Caller,
  file: TargetFile,
  base: FileVersion,
): Promise<boolean> {
  const current = file.currentVersionId === null
    ? null
    : await fileVersion(caller, file, file.currentVersionId);
  return takesTextChange(base.mediaType) &&
    (current === null || takesTextChange(current.mediaType));
}

function wholeCharacters(text: string, units: number, bytes: number): string {
  let kept = "";
  let size = 0;
  for (const { segment } of characters.segment(text)) {
    size += utf8.encode(segment).byteLength;
    if (kept.length + segment.length > units || size > bytes) break;
    kept += segment;
  }
  return kept;
}

function numberedName(name: string, suffix: string): string {
  const dot = name.lastIndexOf(".");
  const split = dot > 0 && name.length - dot <= EXTENSION_LIMIT;
  const stem = split ? name.slice(0, dot) : name;
  const extension = split ? name.slice(dot) : "";
  const tail = `${suffix}${extension}`;
  const kept = wholeCharacters(
    stem,
    ARTIFACT_NAME_LIMIT - tail.length,
    ENTRY_NAME_BYTES - utf8.encode(tail).byteLength,
  );
  return `${kept}${tail}`;
}

function flatTitle(title: string): string {
  return title.normalize("NFC")
    .replaceAll("/", "-")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
}

function fromTitle(title: string): string {
  const flat = flatTitle(title);
  return `from ${wholeCharacters(flat, TITLE_LABEL_LIMIT, TITLE_LABEL_BYTES)}`
    .trim();
}

function candidateNames(name: string, label: string): readonly string[] {
  const first = label === "" ? name : numberedName(name, ` (${label})`);
  return Array.from(
    { length: NAME_ATTEMPTS },
    (_, index) => index === 0 ? first : numberedName(first, ` ${index + 1}`),
  );
}

async function createNamedArtifact(
  caller: Caller,
  input: Readonly<{
    taskId: string;
    artifactType: RecordOwner["artifactType"];
    names: readonly string[];
  }>,
) {
  for (const name of input.names) {
    try {
      return await createTaskArtifact({
        transaction: caller.transaction,
        organizationId: caller.organizationId,
        principalId: caller.principalId,
        actor: caller.actor,
        requestId: caller.context.requestId,
        traceId: caller.context.traceId,
      }, {
        taskId: input.taskId,
        artifactType: input.artifactType,
        name,
      });
    } catch (error) {
      if (
        !(error instanceof StandardError) ||
        error.params?.reason !== "artifact_name_taken"
      ) throw error;
    }
  }
  throw new StandardError({
    code: "STATE_CONFLICT",
    params: { reason: "artifact_name_taken" },
  });
}

async function createOwnedArtifact(
  caller: Caller,
  input: Parameters<typeof createNamedArtifact>[1],
): Promise<RecordOwner> {
  const { id } = await createNamedArtifact(caller, input);
  const { currentVersionId: _, ...owner } =
    (await recordOwner(caller, id, "edit"))!;
  return owner;
}

async function commitOntoArtifact(
  caller: Caller,
  input: Readonly<{
    record: RecordOwner;
    currentVersionId: string | null;
    source: FileVersion;
    metadata: Record<string, unknown>;
    blobStore: OrganizationBlobStore | undefined;
  }>,
): Promise<string> {
  const { record, source } = input;
  const content = await bytesOf(
    caller.organizationId,
    source,
    input.blobStore,
  );
  const committed = await commitArtifactVersion(caller.transaction, {
    scope: {
      organizationId: caller.organizationId,
      taskId: record.taskId,
      applicationId: record.applicationId,
      repositoryId: record.repositoryId,
      conversationId: record.conversationId,
    },
    parent: {
      id: record.artifactId,
      revision: record.revision,
      version: record.version,
      currentVersionId: input.currentVersionId,
    },
    version: {
      parentVersionId: input.currentVersionId === null
        ? null
        : `"${input.currentVersionId}"`,
      runStepId: null,
      authorId: caller.principalId,
      subjectHeadSha: null,
      subjectBaseSha: null,
      stepKey: null,
      metadata: input.metadata,
      content,
      sha256: source.sha256,
      mediaType: source.mediaType,
    },
    promotion: { kind: "human" },
    ...(source.blobId === null || input.blobStore === undefined
      ? {}
      : { blobStore: input.blobStore }),
    traceId: caller.context.traceId,
  });
  return String(committed.id);
}

export async function recordTaskTarget(
  context: ActionContext,
  taskId: string,
  target: Readonly<{ fileId: string; baseVersionId: string }>,
): Promise<void> {
  const caller = callerOf(context);
  const file = isPerson(caller)
    ? await targetFile(caller, target.fileId, "edit")
    : null;
  const base = file
    ? await fileVersion(caller, file, target.baseVersionId)
    : null;
  if (!file || !base) throw unprocessable(["target"], "target_unavailable");
  if (!await takesChanges(caller, file, base)) {
    throw unprocessable(["target"], "target_type_unsupported");
  }
  await caller.transaction.query(
    `insert into bakery.task_targets
       (organization_id, task_id, file_id, base_version_id)
     values ($1, $2, $3, $4)`,
    [caller.organizationId, taskId, file.fileId, target.baseVersionId],
  );
}

function publishesOneOf(
  input: WorkflowValueNode,
  completed: ReadonlySet<string>,
): boolean {
  const artifact = input.kind === "object" ? input.fields.artifact : undefined;
  if (artifact?.kind !== "ref" || artifact.root !== "step") return false;
  return artifact.path.some((_, index) =>
    completed.has(artifact.path.slice(0, index + 1).join("."))
  );
}

export function publishesAfterApproval(
  document: WorkflowSemanticDocument,
): boolean {
  const completed = new Set<string>();
  let reviewed: ReadonlySet<string> = new Set();
  let publishes = 0;
  let publishesReviewed = false;
  const visit = (
    nodes: readonly WorkflowNode[],
    within: readonly string[],
    always: boolean,
  ) => {
    const skippable = new Set<string>();
    for (const node of nodes) {
      const path = [...within, node.id];
      const certain = always && node.if === undefined &&
        !node.needs.some((id) => skippable.has(id));
      if (!certain) skippable.add(node.id);
      switch (node.kind) {
        case "action":
          if (node.action === HUMAN_APPROVAL_STEP_KEY && certain) {
            reviewed = new Set(completed);
          }
          if (node.action === ARTIFACT_PUBLISH_ACTION) {
            publishes += 1;
            publishesReviewed = certain && publishesOneOf(node.with, reviewed);
          }
          break;
        case "sequence":
          visit(node.steps, path, certain);
          break;
        case "forEach":
          visit(node.steps, path, false);
          break;
        case "branch":
          visit(node.then, path, false);
          visit(node.else, path, false);
          break;
        case "repeat":
          if (node.seed.form === "sequence") {
            visit(node.seed.steps, path, false);
          }
          visit(node.steps, path, false);
          break;
        case "parallel":
          for (const lane of node.lanes) {
            visit(lane.steps, [...path, lane.id], false);
          }
          break;
        case "route":
          visit(node.seats.map((seat) => seat.step), path, false);
          break;
        default:
          break;
      }
      if (certain) completed.add(path.join("."));
    }
  };
  visit(document.steps, [], true);
  return publishes === 1 && publishesReviewed;
}

async function lockTarget(
  transaction: PgTransactionClient,
  organizationId: string,
  taskId: string,
): Promise<TargetRow | undefined> {
  const found = await transaction.query<TargetRow>(
    `select task_id, file_id, base_version_id, state, result_version_id,
            saved_file_id, saved_version_id
       from bakery.task_targets
      where organization_id = $1 and task_id = $2
      for update`,
    [organizationId, taskId],
  );
  return found.rows[0];
}

async function baseAsAttachment(
  caller: Caller,
  taskId: string,
  file: TargetFile,
  base: FileVersion,
  blobStore: OrganizationBlobStore | undefined,
): Promise<RunAttachment> {
  const existing = await caller.transaction.query<
    { artifact_id: string; id: string }
  >(
    `select version.artifact_id, version.id
       from bakery.artifacts artifact
       join bakery.artifact_versions version
         on version.organization_id = artifact.organization_id
        and version.id = artifact.current_version_id
      where artifact.organization_id = $1 and artifact.task_id = $2
        and artifact.artifact_type = 'attachment'
        and version.metadata ->> 'targetVersionId' = $3`,
    [caller.organizationId, taskId, base.id],
  );
  const found = existing.rows[0];
  const shared = { sha256: base.sha256, sizeBytes: base.sizeBytes };
  if (found) {
    return { ...shared, artifactId: found.artifact_id, versionId: found.id };
  }
  const record = await createOwnedArtifact(caller, {
    taskId,
    artifactType: "attachment",
    names: candidateNames(file.name, ""),
  });
  const versionId = await commitOntoArtifact(caller, {
    record,
    currentVersionId: null,
    source: base,
    metadata: { targetVersionId: base.id },
    blobStore,
  });
  return { ...shared, artifactId: record.artifactId, versionId };
}

export function withTargetFirst(
  target: readonly RunAttachment[],
  others: readonly RunAttachment[],
): readonly RunAttachment[] {
  const first = new Set(target.map((item) => item.versionId));
  return [...target, ...others.filter((item) => !first.has(item.versionId))];
}

export async function resolveRunTarget(
  context: ActionContext,
  input: Readonly<{
    taskId: string;
    document: WorkflowSemanticDocument;
    blobStore: OrganizationBlobStore | undefined;
  }>,
): Promise<readonly RunAttachment[]> {
  const caller = callerOf(context);
  const target = await lockTarget(
    caller.transaction,
    caller.organizationId,
    input.taskId,
  );
  if (!target) return [];
  if (!publishesAfterApproval(input.document)) {
    throw unprocessable(["target"], "target_needs_approved_publish");
  }
  const file = isPerson(caller)
    ? await targetFile(caller, target.file_id, "view")
    : null;
  const base = file
    ? await fileVersion(caller, file, target.base_version_id)
    : null;
  if (!file || !base) throw unprocessable(["target"], "target_unavailable");
  if (!await takesChanges(caller, file, base)) {
    throw unprocessable(["target"], "target_type_unsupported");
  }
  const limit = await attachmentByteLimit(
    caller.transaction,
    caller.organizationId,
  );
  if (base.sizeBytes > limit) {
    throw unprocessable(["target"], "attachment_too_large");
  }
  if (file.record === null) {
    return [
      await baseAsAttachment(
        caller,
        input.taskId,
        file,
        base,
        input.blobStore,
      ),
    ];
  }
  const pinned = await caller.transaction.query<
    { id: string; publication_status: string }
  >(
    `select id, publication_status from bakery.artifact_versions
      where organization_id = $1 and id = $2`,
    [caller.organizationId, base.id],
  );
  assertPinnableVersion(["target"], pinned.rows[0]!);
  await bytesOf(caller.organizationId, base, input.blobStore);
  return [{
    versionId: base.id,
    artifactId: file.record.artifactId,
    sha256: base.sha256,
    sizeBytes: base.sizeBytes,
  }];
}

async function saveAsNextVersion(
  caller: Caller,
  input: Readonly<{
    taskId: string;
    file: TargetFile;
    result: FileVersion;
    blobStore: OrganizationBlobStore | undefined;
  }>,
): Promise<Readonly<{ fileId: string; versionId: string }>> {
  const { file } = input;
  const result = await keepingType(caller, file, input.result);
  if (file.record !== null) {
    const versionId = await commitOntoArtifact(caller, {
      record: file.record,
      currentVersionId: file.currentVersionId,
      source: result,
      metadata: { sourceTaskId: input.taskId },
      blobStore: input.blobStore,
    });
    return { fileId: file.fileId, versionId };
  }
  return await saveWorkingFile(caller, {
    path: file.path,
    expectedVersion: file.entryVersion,
    result,
  });
}

async function keepingType(
  caller: Caller,
  file: TargetFile,
  result: FileVersion,
): Promise<FileVersion> {
  const current = file.currentVersionId === null
    ? null
    : await fileVersion(caller, file, file.currentVersionId);
  const mediaType = current?.mediaType ?? result.mediaType;
  if (!takesTextChange(mediaType) || !takesTextChange(result.mediaType)) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "target_type_unsupported" },
    });
  }
  return { ...result, mediaType };
}

async function saveWorkingFile(
  caller: Caller,
  input: Readonly<{
    path: string;
    expectedVersion: number | undefined;
    result: FileVersion;
  }>,
): Promise<Readonly<{ fileId: string; versionId: string }>> {
  const bytes: FileBytes = {
    blobId: input.result.blobId,
    content: input.result.blobId === null ? input.result.content : null,
    sha256: input.result.sha256,
    sizeBytes: input.result.sizeBytes,
    mediaType: input.result.mediaType,
  };
  const saved = await writeWorkingFile(
    {
      ...caller.context,
      commandMetadata: {
        operation: "taskTargets.save",
        idempotencyKey: `task-target:${caller.context.requestId}`,
        target: input.path,
        ...(input.expectedVersion === undefined
          ? {}
          : { expectedVersion: input.expectedVersion }),
      },
    } as ActionContext,
    input.path,
    () => Promise.resolve(bytes),
  );
  return { fileId: saved.id, versionId: saved.currentVersionId! };
}

async function typedAsCopy(
  caller: Caller,
  file: TargetFile,
  baseVersionId: string,
  result: FileVersion,
): Promise<FileVersion> {
  if (!takesTextChange(result.mediaType)) return result;
  for (const versionId of [file.currentVersionId, baseVersionId]) {
    if (versionId === null) continue;
    const mediaType = (await fileVersion(caller, file, versionId))?.mediaType;
    if (mediaType !== undefined && takesTextChange(mediaType)) {
      return { ...result, mediaType };
    }
  }
  return result;
}

async function saveAsNewFile(
  caller: Caller,
  input: Readonly<{
    taskId: string;
    taskTitle: string;
    file: TargetFile;
    baseVersionId: string;
    result: FileVersion;
    blobStore: OrganizationBlobStore | undefined;
  }>,
): Promise<Readonly<{ fileId: string; versionId: string }>> {
  const names = candidateNames(input.file.name, fromTitle(input.taskTitle));
  const result = await typedAsCopy(
    caller,
    input.file,
    input.baseVersionId,
    input.result,
  );
  const { record } = input.file;
  if (record !== null) {
    const created = await createOwnedArtifact(caller, {
      taskId: record.taskId,
      artifactType: record.artifactType,
      names,
    });
    const versionId = await commitOntoArtifact(caller, {
      record: created,
      currentVersionId: null,
      source: result,
      metadata: { sourceTaskId: input.taskId },
      blobStore: input.blobStore,
    });
    const entry = await caller.transaction.query<{ id: string }>(
      `select id from bakery.storage_entries
        where organization_id = $1 and artifact_id = $2`,
      [caller.organizationId, created.artifactId],
    );
    return { fileId: entry.rows[0]!.id, versionId };
  }
  const folder = input.file.path.slice(0, input.file.path.lastIndexOf("/"));
  for (const name of names) {
    const taken = await caller.transaction.query(
      `select 1
         from bakery.storage_entries sibling
         join bakery.storage_entries original
           on original.organization_id = sibling.organization_id
          and original.parent_id = sibling.parent_id
        where original.organization_id = $1 and original.id = $2
          and lower(sibling.name) = lower($3)`,
      [caller.organizationId, input.file.fileId, name],
    );
    if (taken.rows.length > 0) continue;
    return await saveWorkingFile(caller, {
      path: `${folder}/${name}`,
      expectedVersion: undefined,
      result,
    });
  }
  throw new StandardError({
    code: "STATE_CONFLICT",
    params: { reason: "artifact_name_taken" },
  });
}

async function markSaved(
  caller: Caller,
  taskId: string,
  resultVersionId: string,
  saved: Readonly<{ fileId: string; versionId: string }>,
): Promise<void> {
  await caller.transaction.query(
    `update bakery.task_targets
        set state = $3, result_version_id = $4, saved_file_id = $5,
            saved_version_id = $6, updated_at = now()
      where organization_id = $1 and task_id = $2`,
    [
      caller.organizationId,
      taskId,
      TargetState.Saved,
      resultVersionId,
      saved.fileId,
      saved.versionId,
    ],
  );
  await appendAudit(caller.transaction, {
    organizationId: caller.organizationId,
    principalId: caller.principalId,
    operation: "taskTargets.save",
    resourceType: "task",
    resourceId: taskId,
    requestId: caller.context.requestId,
    traceId: caller.context.traceId,
    details: { fileId: saved.fileId, versionId: saved.versionId },
  });
}

export type ApproverStanding = "active" | "inactive";

export type RefusalReason =
  | "not_approved_by_person"
  | "approver_inactive"
  | "approver_cannot_see_task"
  | "approver_cannot_save";

export function approverStanding(
  member: Readonly<{ enabled: boolean; status: string | null }>,
): ApproverStanding {
  return member.enabled && member.status === "active" ? "active" : "inactive";
}

type Approval = Readonly<{
  name: string | null;
  standing: ApproverStanding;
  actor: OrganizationActor | null;
  decidedAtEpoch: number;
}>;

async function approvalOf(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<Approval | null> {
  const latest = await transaction.query<
    {
      decided_by: string;
      kind: string;
      actor_kind: string | null;
      display_name: string | null;
      enabled: boolean;
      membership_status: string | null;
      decided_at_epoch: number | string;
    }
  >(
    `select decision.decided_by, decision.kind,
            extract(epoch from decision.decided_at)::float8 as decided_at_epoch,
            decision.detail ->> 'actorKind' as actor_kind,
            principal.display_name,
            coalesce(principal.disabled_at is null, false) as enabled,
            membership.status as membership_status
       from bakery.decisions_ledger decision
       left join bakery.principals principal
         on principal.id = decision.decided_by
       left join bakery.organization_memberships membership
         on membership.organization_id = decision.organization_id
        and membership.principal_id = decision.decided_by
      where decision.organization_id = $1 and decision.run_id = $2
        and decision.subject_kind = 'approval'
      order by decision.decided_at desc, decision.id desc
      limit 1`,
    [organizationId, runId],
  );
  const decision = latest.rows[0];
  if (decision?.kind !== "approval" || decision.actor_kind !== "person") {
    return null;
  }
  const standing = approverStanding({
    enabled: decision.enabled,
    status: decision.membership_status,
  });
  const name = decision.display_name?.trim() || null;
  const decidedAtEpoch = Number(decision.decided_at_epoch);
  if (standing === "inactive") {
    return { name, standing, actor: null, decidedAtEpoch };
  }
  const actor = await orNothing(async () => {
    const actor = await resolveOrganizationActor(
      transaction,
      toPrincipalId(decision.decided_by),
      toOrganizationId(organizationId),
    );
    authorize(actor, "artifactVersion:write");
    return actor;
  });
  return { name, standing, actor, decidedAtEpoch };
}

export async function approvedByPersonSince(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
  sinceEpoch: number,
): Promise<boolean> {
  const approval = await approvalOf(transaction, organizationId, runId);
  return approval?.standing === "active" &&
    approval.decidedAtEpoch >= sinceEpoch;
}

async function approverOf(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<OrganizationActor | null> {
  return (await approvalOf(transaction, organizationId, runId))?.actor ?? null;
}

export type PublishedDocument = Readonly<{
  artifactId: string;
  versionId: string;
  sha256: string;
}>;

export type Publication =
  | Readonly<{ kind: "published"; document: PublishedDocument }>
  | Readonly<
    { kind: "refused"; reason: RefusalReason; approver: string | null }
  >
  | Readonly<{ kind: "not_current" }>
  | Readonly<{ kind: "settled" }>;

type Settlement = Readonly<{
  organizationId: string;
  taskId: string;
  runId: string;
  traceId: string;
  resultVersionId: string;
  blobStore: OrganizationBlobStore | undefined;
}>;

const EXTENSION_BY_MEDIA_TYPE: Readonly<Record<string, string>> = {
  "text/markdown": ".md",
  "application/json": ".json",
  "text/plain": ".txt",
};

export function documentName(title: string, mediaType: string): string {
  const bare = mediaType.split(";")[0]!.trim().toLowerCase();
  const extension = EXTENSION_BY_MEDIA_TYPE[bare] ?? "";
  return numberedName(`${flatTitle(title)}${extension}`, "");
}

async function documentPublishedFrom(
  transaction: PgTransactionClient,
  input: Settlement,
): Promise<PublishedDocument | null> {
  const found = await transaction.query<
    { artifact_id: string; id: string; sha256: string }
  >(
    `select artifact_id, id, sha256
       from bakery.artifact_versions
      where organization_id = $1 and task_id = $2
        and metadata ->> 'publishedFromVersionId' = $3
      order by created_at, id
      limit 1`,
    [input.organizationId, input.taskId, input.resultVersionId],
  );
  const row = found.rows[0];
  return row
    ? { artifactId: row.artifact_id, versionId: row.id, sha256: row.sha256 }
    : null;
}

async function publishDocument(
  transaction: PgTransactionClient,
  input: Settlement,
): Promise<Publication> {
  const earlier = await documentPublishedFrom(transaction, input);
  if (earlier) return { kind: "published", document: earlier };
  const result = await resultVersion(
    { transaction, organizationId: input.organizationId },
    input.taskId,
    input.resultVersionId,
  );
  if (!result) return { kind: "not_current" };
  const approval = await approvalOf(
    transaction,
    input.organizationId,
    input.runId,
  );
  if (!approval) {
    return {
      kind: "refused",
      reason: "not_approved_by_person",
      approver: null,
    };
  }
  const refusal = (reason: RefusalReason): Publication => ({
    kind: "refused",
    reason,
    approver: approval.name,
  });
  if (approval.standing === "inactive") return refusal("approver_inactive");
  const refused = refusal("approver_cannot_save");
  if (!approval.actor) return refused;
  const caller = callerOf(internalContext(
    transaction,
    approval.actor,
    { requestId: input.runId, traceId: input.traceId },
    { id: input.taskId },
  ));
  const task = await orNothing(() => readableTask(caller, input.taskId));
  if (!task) return refusal("approver_cannot_see_task");
  await transaction.query("savepoint task_document_save");
  try {
    const record = await createOwnedArtifact(caller, {
      taskId: task.id,
      artifactType: "other",
      names: candidateNames(documentName(task.title, result.mediaType), ""),
    });
    const versionId = await commitOntoArtifact(caller, {
      record,
      currentVersionId: null,
      source: result,
      metadata: {
        sourceTaskId: task.id,
        publishedFromVersionId: input.resultVersionId,
      },
      blobStore: input.blobStore,
    });
    return {
      kind: "published",
      document: {
        artifactId: record.artifactId,
        versionId,
        sha256: result.sha256,
      },
    };
  } catch (error) {
    if (!(error instanceof StandardError) || error.code !== "AUTH_FORBIDDEN") {
      throw error;
    }
    await transaction.query("rollback to savepoint task_document_save");
    return refused;
  }
}

export async function settleTaskTarget(
  transaction: PgTransactionClient,
  input: Settlement,
): Promise<Publication> {
  const { organizationId, taskId } = input;
  const target = await lockTarget(transaction, organizationId, taskId);
  if (!target) return await publishDocument(transaction, input);
  if (target.state === TargetState.Saved) return { kind: "settled" };
  const actor = await approverOf(transaction, organizationId, input.runId);
  if (actor) {
    const context = internalContext(
      transaction,
      actor,
      { requestId: input.runId, traceId: input.traceId },
      { id: taskId },
    );
    const caller = callerOf(context);
    await transaction.query("savepoint task_target_save");
    try {
      const file = await targetFile(caller, target.file_id, "edit");
      const result = await resultVersion(caller, taskId, input.resultVersionId);
      if (file && result && file.currentVersionId === target.base_version_id) {
        const saved = await saveAsNextVersion(caller, {
          taskId,
          file,
          result,
          blobStore: input.blobStore,
        });
        await markSaved(caller, taskId, input.resultVersionId, saved);
        return { kind: "settled" };
      }
    } catch (error) {
      if (!(error instanceof StandardError)) throw error;
      await transaction.query("rollback to savepoint task_target_save");
    }
  }
  await transaction.query(
    `update bakery.task_targets
        set state = $3, result_version_id = $4, updated_at = now()
      where organization_id = $1 and task_id = $2`,
    [organizationId, taskId, TargetState.NeedsChoice, input.resultVersionId],
  );
  return { kind: "settled" };
}

export async function refuseDecisionWithoutTargetAccess(
  context: ActionContext,
  taskId: string,
): Promise<void> {
  const caller = callerOf(context);
  const found = await caller.transaction.query<{ file_id: string }>(
    `select file_id from bakery.task_targets
      where organization_id = $1 and task_id = $2`,
    [caller.organizationId, taskId],
  );
  const target = found.rows[0];
  if (!target) return;
  const seen = await seenTarget(caller, target.file_id);
  if (typeof seen !== "string") return;
  if (
    seen === "removed" && await isOrganizationAdmin(
      caller.transaction,
      caller.organizationId,
      caller.principalId,
    )
  ) return;
  throw new StandardError({
    code: "AUTH_FORBIDDEN",
    params: {
      reason: seen === "removed" ? "target_deleted" : "target_hidden",
    },
  });
}

async function readableTask(
  caller: Caller,
  taskId: string | undefined,
): Promise<Readonly<{ id: string; title: string }>> {
  const reach = readableTaskClause(caller.actor, 3);
  const found = await caller.transaction.query<{ id: string; title: string }>(
    `select task.id, task.title from bakery.tasks task
      where task.organization_id = $1 and task.id = $2 and ${reach.sql}`,
    [caller.organizationId, taskId, ...reach.values],
  );
  const task = found.rows[0];
  if (!task) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return task;
}

async function wasRemoved(caller: Caller, fileId: string): Promise<boolean> {
  const kept = await caller.transaction.query(
    `select 1 from bakery.storage_entries
      where organization_id = $1 and id = $2 and purged_at is null`,
    [caller.organizationId, fileId],
  );
  return kept.rows.length === 0;
}

type TaskTargetFileState = z.infer<
  typeof contractSchemas.TaskTarget
>["fileState"];

type SeenTarget = TargetFile | "removed" | "hidden";

async function seenTarget(caller: Caller, fileId: string): Promise<SeenTarget> {
  const file = await fileEvenTrashed(caller, fileId, "view");
  if (file) return file;
  return await wasRemoved(caller, fileId) ? "removed" : "hidden";
}

function fileState(seen: SeenTarget): TaskTargetFileState {
  if (typeof seen === "string") return seen;
  return seen.trashed ? "trashed" : "present";
}

async function targetView(
  caller: Caller,
  target: TargetRow,
): Promise<z.infer<typeof contractSchemas.TaskTarget>> {
  const seen = await seenTarget(caller, target.file_id);
  const file = typeof seen === "string" ? null : seen;
  const base = file
    ? await fileVersion(caller, file, target.base_version_id)
    : null;
  const currentVersionId = file?.currentVersionId ?? null;
  const current = file && currentVersionId !== null
    ? await fileVersion(caller, file, currentVersionId)
    : null;
  const savedFile = target.saved_file_id === null
    ? null
    : await targetFile(caller, target.saved_file_id, "view");
  const savedVersion = savedFile && target.saved_version_id !== null
    ? await fileVersion(caller, savedFile, target.saved_version_id)
    : null;
  return contractSchemas.TaskTarget.parse({
    fileId: target.file_id,
    fileName: file?.name ?? null,
    fileState: fileState(seen),
    baseVersionId: target.base_version_id,
    baseRevision: base?.revision ?? null,
    currentVersionId,
    currentRevision: current?.revision ?? null,
    state: target.state,
    resultVersionId: target.result_version_id,
    savedFileId: savedFile?.fileId ?? null,
    savedFileName: savedFile?.name ?? null,
    savedVersionId: savedVersion?.id ?? null,
    savedRevision: savedVersion?.revision ?? null,
    maySave: file !== null &&
      await targetFile(caller, target.file_id, "edit") !== null,
  });
}

export async function readTaskTarget(context: ActionContext) {
  const caller = callerOf(context);
  const task = await readableTask(caller, context.params.id);
  const found = await caller.transaction.query<TargetRow>(
    `select task_id, file_id, base_version_id, state, result_version_id,
            saved_file_id, saved_version_id
       from bakery.task_targets
      where organization_id = $1 and task_id = $2`,
    [caller.organizationId, task.id],
  );
  const target = found.rows[0];
  if (!target) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return await targetView(caller, target);
}

export async function saveTaskTarget(
  context: ActionContext,
  input: z.infer<typeof contractSchemas.TaskTargetSave>,
  blobStore: OrganizationBlobStore | undefined,
) {
  const caller = callerOf(context);
  if (!isPerson(caller)) {
    throw new StandardError({ code: "AUTH_FORBIDDEN" });
  }
  const task = await readableTask(caller, context.params.id);
  const target = await lockTarget(
    caller.transaction,
    caller.organizationId,
    task.id,
  );
  if (!target) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  if (
    target.state !== TargetState.NeedsChoice ||
    target.result_version_id === null
  ) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "target_not_waiting" },
    });
  }
  const seen = await seenTarget(caller, target.file_id);
  if (seen === "hidden") {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  if (seen === "removed" || seen.trashed) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: {
        reason: seen === "removed" ? "target_removed" : "target_trashed",
      },
    });
  }
  const file = await targetFile(caller, target.file_id, "edit");
  if (!file) throw new StandardError({ code: "AUTH_FORBIDDEN" });
  if (file.currentVersionId !== input.currentVersionId) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: {
        reason: "target_version_moved",
        currentVersion: file.currentVersionId,
      },
    });
  }
  const result = await resultVersion(
    caller,
    task.id,
    target.result_version_id,
  );
  if (!result) {
    throw new StandardError({ code: "ARTIFACT_CONTENT_EXPIRED" });
  }
  const request = { taskId: task.id, file, result, blobStore };
  const saved = input.saveAs === "new_file"
    ? await saveAsNewFile(caller, {
      ...request,
      taskTitle: task.title,
      baseVersionId: target.base_version_id,
    })
    : await saveAsNextVersion(caller, request);
  await markSaved(caller, task.id, target.result_version_id, saved);
  return await targetView(
    caller,
    (await lockTarget(caller.transaction, caller.organizationId, task.id))!,
  );
}
