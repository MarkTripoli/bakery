import { StandardError } from "@bakery/contracts/http";
import type { ActionContext } from "@bakery/contracts/action-registry";
import {
  parseStepKey,
  routeSeatIds,
  type WorkflowSemanticDocument,
  WorkflowStepKeyError,
} from "@bakery/contracts/workflow-compiler";
import type { PgTransactionClient } from "@bakery/persistence";
import {
  type CursorBinding,
  decodeCursor,
  encodeCursor,
} from "../../platform/cursor.ts";
import {
  organizationId as toOrganizationId,
  principalId as toPrincipalId,
} from "@bakery/contracts/contracts";
import { resolveOrganizationActor } from "../auth/adapters/authority-postgres.ts";
import { effectivePermissions } from "../auth/application/authorize.ts";
import { approvedByPersonSince } from "../work/task-targets.ts";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import {
  type MemorySource,
  readerMayReadArtifactVersions,
  resolveMemorySources,
} from "./memory-source-state.ts";

export const SEAT_MEMORY_BODY_MAX_BYTES = 4_096;
export const SEAT_MEMORY_SEAT_MAX_CURRENT = 100;
export const SEAT_MEMORY_CONTEXT_MAX = 12;
export const SEAT_MEMORY_CONTEXT_BYTE_BUDGET = 8_192;

const SEAT_PATTERN = /^[a-z][a-z0-9_]{1,63}(\.[a-z][a-z0-9_]{1,63})+$/;
const SEAT_MAX_LENGTH = 1_024;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEXT_MEDIA_TYPES = ["application/json"] as const;

export type SeatScope = Readonly<{
  organizationId: string;
  workflowId: string;
  seat: string;
}>;

export type SeatPromotionSource = Readonly<{
  artifactId: string;
  taskId: string;
  sha256: string;
  mediaType: string;
  publicationStatus: string;
  sizeBytes: number;
  content: Uint8Array | null;
  runId: string | null;
  stepKey: string | null;
  createdAtEpoch: number;
}>;

export type SeatPromotionReference = Readonly<{
  artifactId: string;
  versionId: string;
  sha256: string;
}>;

export type SeatPromotionRefusalCode =
  | "MEMORY_SEAT_REQUIRED"
  | "MEMORY_SEAT_UNKNOWN"
  | "MEMORY_SOURCE_UNKNOWN"
  | "MEMORY_SOURCE_MISMATCH"
  | "MEMORY_SOURCE_OTHER_WORK_ITEM"
  | "MEMORY_SOURCE_NOT_FROM_A_STEP"
  | "MEMORY_SOURCE_NOT_APPROVED_BY_PERSON"
  | "MEMORY_SOURCE_NOT_CURRENT"
  | "MEMORY_SOURCE_NOT_TEXT"
  | "MEMORY_SOURCE_EXPIRED"
  | "MEMORY_SOURCE_BLANK"
  | "MEMORY_SOURCE_TOO_LARGE";

export type SeatPromotionJudgement =
  | Readonly<{ kind: "accepted"; body: string }>
  | Readonly<{
    kind: "refused";
    code: SeatPromotionRefusalCode;
    message: string;
  }>;

export type SeatMemoryRow = Readonly<{
  entryId: string;
  sourceArtifactVersionId: string;
  wording: string;
  recordedAt: string;
}>;

export type SeatMemoryContext = Readonly<{
  seat: string;
  entries: readonly SeatMemoryRow[];
  omitted: number;
}>;

function refused(
  code: SeatPromotionRefusalCode,
  message: string,
): SeatPromotionJudgement {
  return { kind: "refused", code, message };
}

function documentOf(snapshot: unknown): WorkflowSemanticDocument | null {
  if (typeof snapshot !== "object" || snapshot === null) return null;
  const runtime = (snapshot as { runtime?: unknown }).runtime;
  if (typeof runtime !== "object" || runtime === null) return null;
  const document = (runtime as { document?: unknown }).document;
  if (typeof document !== "object" || document === null) return null;
  const steps = (document as { steps?: unknown }).steps;
  return Array.isArray(steps) ? document as WorkflowSemanticDocument : null;
}

export function seatsOfSnapshot(snapshot: unknown): ReadonlySet<string> {
  const document = documentOf(snapshot);
  return document === null ? new Set() : routeSeatIds(document);
}

export function seatOfStepKey(
  snapshot: unknown,
  stepKey: string,
): string | null {
  let qualifiedId: string;
  try {
    qualifiedId = parseStepKey(stepKey).qualifiedId;
  } catch (error) {
    if (error instanceof WorkflowStepKeyError) return null;
    throw error;
  }
  return seatsOfSnapshot(snapshot).has(qualifiedId) ? qualifiedId : null;
}

export function isSeatName(value: string): boolean {
  return value.length <= SEAT_MAX_LENGTH && SEAT_PATTERN.test(value);
}

function isTextMediaType(mediaType: string): boolean {
  const essence = mediaType.split(";", 1)[0]!.trim().toLowerCase();
  return essence.startsWith("text/") ||
    (TEXT_MEDIA_TYPES as readonly string[]).includes(essence);
}

function decodeText(content: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(content);
  } catch {
    return null;
  }
}

export function judgeSeatPromotion(
  input: Readonly<{
    taskId: string;
    seat: string | undefined;
    seats: ReadonlySet<string>;
    reference: SeatPromotionReference;
    source: SeatPromotionSource | undefined;
    personApproved: boolean;
  }>,
): SeatPromotionJudgement {
  if (input.seat === undefined) {
    return refused(
      "MEMORY_SEAT_REQUIRED",
      "The promotion names no seat, so there is no memory to write it into.",
    );
  }
  if (!input.seats.has(input.seat)) {
    return refused(
      "MEMORY_SEAT_UNKNOWN",
      "The named seat is not a seat of a route in this run's workflow.",
    );
  }
  const source = input.source;
  if (source === undefined) {
    return refused(
      "MEMORY_SOURCE_UNKNOWN",
      "No such artifact version exists in this organization.",
    );
  }
  if (
    source.artifactId !== input.reference.artifactId ||
    source.sha256 !== input.reference.sha256
  ) {
    return refused(
      "MEMORY_SOURCE_MISMATCH",
      "The reference does not match the stored version: its artifact or digest differs.",
    );
  }
  if (source.taskId !== input.taskId) {
    return refused(
      "MEMORY_SOURCE_OTHER_WORK_ITEM",
      "The version belongs to another work item, so this run cannot cite it.",
    );
  }
  if (source.runId === null || source.stepKey === null) {
    return refused(
      "MEMORY_SOURCE_NOT_FROM_A_STEP",
      "The version was not produced by a run step, so it cites no evidence a seat gathered.",
    );
  }
  if (!input.personApproved) {
    return refused(
      "MEMORY_SOURCE_NOT_APPROVED_BY_PERSON",
      "No active member of the organization approved the version's run after the version was written, so it cannot become seat memory.",
    );
  }
  if (source.publicationStatus !== "current") {
    return refused(
      "MEMORY_SOURCE_NOT_CURRENT",
      "The version is not current: its checks refused it or have not answered yet.",
    );
  }
  const notText = refused(
    "MEMORY_SOURCE_NOT_TEXT",
    "Only text can become seat memory, and this version is not UTF-8 text.",
  );
  if (!isTextMediaType(source.mediaType)) return notText;
  if (
    source.sizeBytes > SEAT_MEMORY_BODY_MAX_BYTES ||
    (source.content !== null &&
      source.content.byteLength > SEAT_MEMORY_BODY_MAX_BYTES)
  ) {
    return refused(
      "MEMORY_SOURCE_TOO_LARGE",
      `Seat memory holds at most ${SEAT_MEMORY_BODY_MAX_BYTES} bytes per entry; summarize the finding first.`,
    );
  }
  if (source.content === null) {
    return refused(
      "MEMORY_SOURCE_EXPIRED",
      "The version's bytes are no longer held, so there is nothing to cite.",
    );
  }
  const body = decodeText(source.content);
  if (body === null) return notText;
  if (body.trim() === "") {
    return refused("MEMORY_SOURCE_BLANK", "The version holds no text.");
  }
  return { kind: "accepted", body };
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function boundSeatMemory(
  seat: string,
  candidates: readonly SeatMemoryRow[],
): SeatMemoryContext {
  const entries: SeatMemoryRow[] = [];
  let used = 0;
  for (const candidate of candidates) {
    if (entries.length >= SEAT_MEMORY_CONTEXT_MAX) break;
    const cost = utf8Bytes(candidate.wording);
    if (used + cost > SEAT_MEMORY_CONTEXT_BYTE_BUDGET) break;
    used += cost;
    entries.push(candidate);
  }
  return { seat, entries, omitted: candidates.length - entries.length };
}

const CURRENT_ENTRY = `entry.retired_at is null and not exists (
         select 1 from bakery.seat_memory_entries newer
          where newer.organization_id = entry.organization_id
            and newer.supersedes_id = entry.id
       )`;

const RECORDED_AT = `to_char(entry.created_at at time zone 'UTC',
         'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export type SeatMemoryReader = Readonly<{ starterPrincipalId: string }>;

async function starterMayReadArtifactVersions(
  transaction: PgTransactionClient,
  organizationId: string,
  principalId: string,
): Promise<boolean> {
  try {
    const actor = await resolveOrganizationActor(
      transaction,
      toPrincipalId(principalId),
      toOrganizationId(organizationId),
      { lockMembership: false },
    );
    return effectivePermissions(actor).includes("artifactVersion:read");
  } catch (error) {
    if (error instanceof StandardError) return false;
    throw error;
  }
}

export async function chooseSeatMemory(
  transaction: PgTransactionClient,
  scope: SeatScope & SeatMemoryReader,
): Promise<SeatMemoryContext> {
  const rows = await transaction.query<SeatMemoryRow>(
    `select entry.id as "entryId",
            entry.source_artifact_version_id as "sourceArtifactVersionId",
            entry.body as "wording",
            ${RECORDED_AT} as "recordedAt"
       from bakery.seat_memory_entries entry
      where entry.organization_id = $1
        and entry.workflow_id = $2
        and entry.seat = $3
        and ${CURRENT_ENTRY}
      order by entry.created_at desc, entry.id desc
      limit $4`,
    [
      scope.organizationId,
      scope.workflowId,
      scope.seat,
      SEAT_MEMORY_SEAT_MAX_CURRENT,
    ],
  );
  const sources = await resolveMemorySources(transaction, {
    organizationId: scope.organizationId,
    context: { agentSession: undefined },
    principalId: scope.starterPrincipalId,
    readerMayRead: await starterMayReadArtifactVersions(
      transaction,
      scope.organizationId,
      scope.starterPrincipalId,
    ),
    versionIds: rows.rows.map((row) => row.sourceArtifactVersionId),
  });
  return boundSeatMemory(
    scope.seat,
    rows.rows.filter((row) =>
      sources.get(row.sourceArtifactVersionId)?.state === "available"
    ),
  );
}

type LatestRevision = Readonly<{
  id: string;
  revision: number;
  source_artifact_version_id: string;
}>;

export type SeatMemoryWrite =
  & SeatScope
  & Readonly<{
    reference: SeatPromotionReference;
    sourceRevision: string;
    taskId: string;
    seats: ReadonlySet<string>;
    promotedByRunId: string;
    promotedByStepKey: string;
    readBlob?: SeatSourceBlobReader;
  }>;

export type SeatMemoryWriteResult =
  | Readonly<{ kind: "written"; entryId: string }>
  | Readonly<{
    kind: "refused";
    code: SeatPromotionRefusalCode;
    message: string;
  }>;

export type SeatSourceBlobReader = (
  organizationId: string,
  blob: Readonly<{ sha256: string; size_bytes: number }>,
) => Promise<Uint8Array>;

async function loadSource(
  transaction: PgTransactionClient,
  organizationId: string,
  versionId: string,
  readBlob: SeatSourceBlobReader | undefined,
): Promise<SeatPromotionSource | undefined> {
  const found = await transaction.query<{
    artifact_id: string;
    task_id: string;
    sha256: string;
    size_bytes: number;
    media_type: string;
    publication_status: string;
    content: Uint8Array | null;
    blob_id: string | null;
    run_id: string | null;
    step_key: string | null;
    created_at_epoch: number | string;
  }>(
    `select version.artifact_id, version.task_id, version.sha256,
            version.size_bytes, version.media_type, version.publication_status,
            version.blob_id,
            coalesce(version.run_id, step.run_id) as run_id,
            coalesce(version.step_key, step.step_key) as step_key,
            extract(epoch from version.created_at)::float8 as created_at_epoch,
            case when version.size_bytes > $3 then null else version.content end
              as content
       from bakery.artifact_versions version
       left join bakery.run_steps step
         on step.organization_id = version.organization_id
        and step.id = version.run_step_id
      where version.organization_id = $1 and version.id = $2`,
    [organizationId, versionId, SEAT_MEMORY_BODY_MAX_BYTES],
  );
  const row = found.rows[0];
  if (row === undefined) return undefined;
  const sizeBytes = Number(row.size_bytes);
  const held = row.content !== null
    ? new Uint8Array(row.content)
    : row.blob_id !== null && readBlob !== undefined &&
        sizeBytes <= SEAT_MEMORY_BODY_MAX_BYTES
    ? await readBlob(organizationId, {
      sha256: row.sha256,
      size_bytes: sizeBytes,
    })
    : null;
  return {
    artifactId: row.artifact_id,
    taskId: row.task_id,
    sha256: row.sha256,
    sizeBytes,
    mediaType: row.media_type,
    publicationStatus: row.publication_status,
    content: held,
    runId: row.run_id,
    stepKey: row.step_key,
    createdAtEpoch: Number(row.created_at_epoch),
  };
}

export async function writeSeatMemory(
  transaction: PgTransactionClient,
  input: SeatMemoryWrite,
): Promise<SeatMemoryWriteResult> {
  const source = await loadSource(
    transaction,
    input.organizationId,
    input.reference.versionId,
    input.readBlob,
  );
  await transaction.query(
    "select pg_advisory_xact_lock(hashtextextended($1::text, 0))",
    [`seat-memory:${input.organizationId}:${input.workflowId}:${input.seat}`],
  );
  const latest = source === undefined ? undefined : (await transaction.query<
    LatestRevision
  >(
    `select id, revision, source_artifact_version_id
       from bakery.seat_memory_entries
      where organization_id = $1 and workflow_id = $2 and seat = $3
        and source_artifact_id = $4
      order by revision desc
      limit 1`,
    [
      input.organizationId,
      input.workflowId,
      input.seat,
      input.reference.artifactId,
    ],
  )).rows[0];
  if (latest?.source_artifact_version_id === input.reference.versionId) {
    return { kind: "written", entryId: latest.id };
  }
  const judged = judgeSeatPromotion({
    taskId: input.taskId,
    seat: input.seat,
    seats: input.seats,
    reference: input.reference,
    source,
    personApproved: source?.runId
      ? await approvedByPersonSince(
        transaction,
        input.organizationId,
        source.runId,
        source.createdAtEpoch,
      )
      : false,
  });
  if (judged.kind === "refused") return judged;
  const inserted = await transaction.query<{ id: string }>(
    `insert into bakery.seat_memory_entries (
       organization_id, workflow_id, seat, source_artifact_id,
       source_artifact_version_id, source_revision, revision, supersedes_id,
       body, promoted_by_run_id, promoted_by_step_key
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     returning id`,
    [
      input.organizationId,
      input.workflowId,
      input.seat,
      input.reference.artifactId,
      input.reference.versionId,
      input.sourceRevision,
      (latest?.revision ?? 0) + 1,
      latest?.id ?? null,
      judged.body,
      input.promotedByRunId,
      input.promotedByStepKey,
    ],
  );
  const entryId = inserted.rows[0]!.id;
  await transaction.query(
    `update bakery.seat_memory_entries
        set retired_at = now(), retired_by_entry_id = $4
      where organization_id = $1 and id in (
        select entry.id from bakery.seat_memory_entries entry
         where entry.organization_id = $1 and entry.workflow_id = $2
           and entry.seat = $3 and ${CURRENT_ENTRY}
         order by entry.created_at desc, entry.id desc
         offset $5
      )`,
    [
      input.organizationId,
      input.workflowId,
      input.seat,
      entryId,
      SEAT_MEMORY_SEAT_MAX_CURRENT,
    ],
  );
  return { kind: "written", entryId };
}

export type SeatMemorySourceView = Readonly<{
  state: MemorySource["state"];
  taskId: string | null;
  artifactName: string | null;
  versionNumber: number | null;
}>;

export type SeatMemoryRunView = Readonly<{
  number: number;
  stepName: string;
  stepId: string | null;
}>;

export type SeatMemoryEntry = Readonly<{
  id: string;
  seat: string;
  revision: number;
  body: string | null;
  sourceArtifactId: string | null;
  sourceArtifactVersionId: string | null;
  sourceRevision: string;
  sourceRunId: string | null;
  sourceStepKey: string | null;
  promotedByRunId: string | null;
  supersedesId: string | null;
  createdAt: string;
  source: SeatMemorySourceView;
  run: SeatMemoryRunView | null;
}>;

export type SeatMemoryPage = Readonly<{
  items: SeatMemoryEntry[];
  nextCursor: string | null;
  totalCurrent: number;
  totalRetired: number;
  maxCurrent: number;
}>;

export type SeatMemoryEntryRow =
  & Omit<SeatMemoryEntry, "source" | "run" | "revision">
  & Readonly<{
    body: string;
    sourceArtifactId: string;
    sourceArtifactVersionId: string;
    revision: number | string;
    sourceTaskId: string;
    runNumber: number | string | null;
    sourceRunStepId: string | null;
  }>;

const UNKNOWN_SOURCE: MemorySource = {
  state: "unknown",
  name: null,
  revision: null,
};

export function toSeatMemoryEntry(
  row: SeatMemoryEntryRow,
  source: MemorySource = UNKNOWN_SOURCE,
): SeatMemoryEntry {
  const { sourceTaskId, runNumber, sourceRunStepId, ...entry } = row;
  const named = source.state === "available" || source.state === "deleted";
  const hidden = source.state === "no_access";
  return {
    ...entry,
    sourceArtifactId: hidden ? null : entry.sourceArtifactId,
    sourceArtifactVersionId: hidden ? null : entry.sourceArtifactVersionId,
    sourceRunId: hidden ? null : entry.sourceRunId,
    sourceStepKey: hidden ? null : entry.sourceStepKey,
    revision: Number(row.revision),
    body: source.state === "available" ? row.body : null,
    source: {
      state: source.state,
      taskId: named ? sourceTaskId : null,
      artifactName: named ? source.name : null,
      versionNumber: named ? source.revision : null,
    },
    run: !named || runNumber === null || row.sourceStepKey === null ? null : {
      number: Number(runNumber),
      stepName: row.sourceStepKey,
      stepId: sourceRunStepId,
    },
  };
}

const SEAT_MEMORY_ORDERING = "createdAt:desc,id:desc";

async function requireSeatScope(
  context: ActionContext,
): Promise<
  Readonly<{
    transaction: PgTransactionClient;
    organizationId: string;
    principalId: string;
    workflowId: string;
    seat: string;
  }>
> {
  const { transaction, organizationId, principalId } = requireWorkTransaction(
    context,
  );
  const workflowId = context.params.id;
  const seat = context.params.seat;
  if (!workflowId || !seat || !isSeatName(seat)) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  const workflow = await transaction.query(
    `select 1 from bakery.workflow_definitions
      where organization_id = $1 and id = $2`,
    [organizationId, workflowId],
  );
  if (workflow.rows.length !== 1) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  return { transaction, organizationId, principalId, workflowId, seat };
}

export function createSeatMemoryListHandler(secret: string) {
  return async (
    context: ActionContext,
    input: Readonly<{ cursor?: string; limit?: number }>,
  ): Promise<SeatMemoryPage> => {
    const { transaction, organizationId, principalId, workflowId, seat } =
      await requireSeatScope(context);
    const binding: CursorBinding = {
      action: "seatMemory.list",
      principalId,
      organizationId,
      ordering: SEAT_MEMORY_ORDERING,
      filters: JSON.stringify({ workflowId, seat }),
      schemaVersion: 1,
    };
    const position = await decodeCursor(secret, input.cursor, binding);
    const limit = input.limit ?? 25;
    const rows = await transaction.query<SeatMemoryEntryRow>(
      `select entry.id, entry.seat, entry.revision, entry.body,
              entry.source_artifact_id as "sourceArtifactId",
              entry.source_artifact_version_id as "sourceArtifactVersionId",
              entry.source_revision as "sourceRevision",
              coalesce(version.run_id, made.run_id) as "sourceRunId",
              coalesce(version.step_key, made.step_key) as "sourceStepKey",
              entry.promoted_by_run_id as "promotedByRunId",
              entry.supersedes_id as "supersedesId",
              ${RECORDED_AT} as "createdAt",
              version.task_id as "sourceTaskId",
              (select count(*)::int from bakery.workflow_runs earlier
                where earlier.organization_id = run.organization_id
                  and earlier.task_id = run.task_id
                  and (earlier.created_at, earlier.id) <= (run.created_at, run.id))
                as "runNumber",
              coalesce(version.run_step_id, (
                select step.id from bakery.run_steps step
                 where step.organization_id = version.organization_id
                   and step.run_id = version.run_id
                   and step.step_key = version.step_key
                 order by step.iteration desc, step.id desc
                 limit 1
              )) as "sourceRunStepId"
         from bakery.seat_memory_entries entry
         join bakery.artifact_versions version
           on version.organization_id = entry.organization_id
          and version.id = entry.source_artifact_version_id
         left join bakery.run_steps made
           on made.organization_id = version.organization_id
          and made.id = version.run_step_id
         left join bakery.workflow_runs run
           on run.organization_id = version.organization_id
          and run.id = coalesce(version.run_id, made.run_id)
        where entry.organization_id = $1
          and entry.workflow_id = $2
          and entry.seat = $3
          and ${CURRENT_ENTRY}
          and ($4::timestamptz is null
               or (entry.created_at, entry.id) < ($4::timestamptz, $5::uuid))
        order by entry.created_at desc, entry.id desc
        limit $6`,
      [
        organizationId,
        workflowId,
        seat,
        position?.createdAt ?? null,
        position?.id ?? null,
        limit + 1,
      ],
    );
    const totals = await transaction.query<
      { current: number | string; retired: number | string }
    >(
      `select count(*) filter (where ${CURRENT_ENTRY})::int as current,
              count(*) filter (where entry.retired_at is not null)::int
                as retired
         from bakery.seat_memory_entries entry
        where entry.organization_id = $1
          and entry.workflow_id = $2
          and entry.seat = $3`,
      [organizationId, workflowId, seat],
    );
    const page = rows.rows.slice(0, limit);
    const sources = await resolveMemorySources(transaction, {
      organizationId,
      context,
      principalId,
      readerMayRead: readerMayReadArtifactVersions(context),
      versionIds: page.map((row) => row.sourceArtifactVersionId),
    });
    const items = page.map((row) =>
      toSeatMemoryEntry(row, sources.get(row.sourceArtifactVersionId))
    );
    const last = items.at(-1);
    return {
      items,
      totalCurrent: Number(totals.rows[0]?.current ?? 0),
      totalRetired: Number(totals.rows[0]?.retired ?? 0),
      maxCurrent: SEAT_MEMORY_SEAT_MAX_CURRENT,
      nextCursor: rows.rows.length > limit && last
        ? await encodeCursor(secret, binding, {
          createdAt: last.createdAt,
          id: last.id,
        })
        : null,
    };
  };
}

export type SeatMemoryRetired = Readonly<{
  id: string;
  seat: string;
  retiredAt: string;
}>;

export async function retireSeatMemoryEntry(
  context: ActionContext,
): Promise<SeatMemoryRetired> {
  const { transaction, organizationId, principalId, workflowId, seat } =
    await requireSeatScope(context);
  const entryId = context.params.entryId;
  if (!entryId || !UUID_PATTERN.test(entryId)) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  const retired = await transaction.query<SeatMemoryRetired>(
    `update bakery.seat_memory_entries entry
        set retired_at = coalesce(entry.retired_at, now()),
            retired_by_principal_id = case when entry.retired_at is null
              then $5::uuid else entry.retired_by_principal_id end
      where entry.organization_id = $1 and entry.workflow_id = $2
        and entry.seat = $3 and entry.id = $4
      returning entry.id, entry.seat,
        to_char(entry.retired_at at time zone 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "retiredAt"`,
    [organizationId, workflowId, seat, entryId, principalId],
  );
  const row = retired.rows[0];
  if (row === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  return row;
}
