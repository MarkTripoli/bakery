import { Buffer } from "node:buffer";
import type { Context } from "hono";
import { z } from "zod";
import { StandardError } from "@bakery/contracts/http";
import { jsonResponse } from "./http.ts";
import {
  LAZY_CONTEXT_INPUT_BYTES,
  parseWorkerInputRange,
  type WorkerInputRange,
} from "@bakery/contracts/worker-input-read";
import type { PgTransactionClient } from "@bakery/persistence";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import { recordStepRead } from "../knowledge/step-read-set.ts";
import {
  hiddenFromReviewer,
  hiddenVersionIds,
  reviewerIsolationOfAttempt,
} from "../knowledge/reviewer-isolation.ts";
import { readRunFolderFiles } from "../work/run-input-folders.ts";
import { readBlobBytes } from "../knowledge/reads.ts";
import { claimAttempt, reassertAttempt } from "./attempt-claim.ts";
import {
  type ExecutionRouteOptions,
  readAttemptId,
  workerTransaction,
} from "./shared.ts";

/**
 * The lease proof a worker presents on a read, taken from headers rather than
 * a body: a GET carries no payload, and the proof must describe the attempt
 * that is asking, not something the caller can fold into a document.
 */
const WorkerReadProof = z.object({
  leaseToken: z.string().min(1).describe(
    "Lease token the worker was issued when it claimed this attempt; the route hashes it and compares to the stored hash.",
  ),
  fence: z.string().min(1).describe(
    "Attempt fence the worker holds; it must equal the job's current fence or the read is refused as superseded.",
  ),
  workerSessionId: z.string().min(1).describe(
    "Worker session that claimed the attempt; a different session is refused as fenced.",
  ),
  workerSessionGeneration: z.string().min(1).describe(
    "Generation of that worker session; a recycled session carrying an older generation is refused as fenced.",
  ),
}).describe(
  "Lease proof a worker presents as headers on the read of its attempt's pinned input context.",
);

function readProof(headers: Headers): z.infer<typeof WorkerReadProof> {
  const parsed = WorkerReadProof.safeParse({
    leaseToken: headers.get("X-Worker-Lease-Token") ?? undefined,
    fence: headers.get("X-Worker-Fence") ?? undefined,
    workerSessionId: headers.get("X-Worker-Session-Id") ?? undefined,
    workerSessionGeneration: headers.get("X-Worker-Session-Generation") ??
      undefined,
  });
  if (!parsed.success) {
    throw new StandardError({ code: "MALFORMED_REQUEST", cause: parsed.error });
  }
  return parsed.data;
}

async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    bytes as unknown as BufferSource,
  );
  return [...new Uint8Array(digest)].map((byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

type PinnedInputRow = {
  artifact_version_id: string;
  artifact_id: string;
  pinned_sha256: string;
  pinned_size_bytes: number;
  content: Uint8Array | null;
  lazy: boolean;
  blob_id: string | null;
  sha256: string;
  size_bytes: number;
  media_type: string;
};

type InputReadOptions = ExecutionRouteOptions & {
  storageBlobStore?: OrganizationBlobStore;
};

async function pinnedBytes(
  row: Pick<PinnedInputRow, "content" | "blob_id" | "sha256" | "size_bytes">,
  organizationId: string,
  store: OrganizationBlobStore | undefined,
): Promise<Uint8Array> {
  if (row.content !== null) {
    return row.content instanceof Uint8Array
      ? row.content
      : new Uint8Array(row.content);
  }
  if (row.blob_id === null) {
    throw new StandardError({ code: "ARTIFACT_CONTENT_EXPIRED" });
  }
  return await readBlobBytes(store, organizationId, {
    sha256: row.sha256,
    size_bytes: Number(row.size_bytes),
  });
}

function rangeQuery(context: Context): WorkerInputRange | null | undefined {
  const query = context.req.query();
  const asked = ["versionId", "offset", "length"].some((key) =>
    query[key] !== undefined
  );
  if (!asked) return undefined;
  return parseWorkerInputRange(query);
}

type AttemptScope = Readonly<
  { organizationId: string; attemptId: string }
>;

type RangeScope = AttemptScope & Readonly<{ runId: string }>;

async function withheldFromAttempt(
  transaction: PgTransactionClient,
  scope: AttemptScope,
  artifactVersionIds: readonly string[],
): Promise<ReadonlySet<string>> {
  return await hiddenVersionIds(
    transaction,
    await reviewerIsolationOfAttempt(
      transaction,
      scope.organizationId,
      scope.attemptId,
    ),
    scope.organizationId,
    artifactVersionIds,
  );
}

type RangeSlice = Readonly<{
  digest: string;
  sizeBytes: number;
  bytes: Uint8Array;
  read:
    | Readonly<
      {
        entryId: string;
        versionId: string | null;
        artifactVersionId: string | null;
      }
    >
    | null;
}>;

type PinnedRangeRow = {
  entry_id: string | null;
  pinned_sha256: string;
  pinned_size_bytes: number | string;
  sha256: string;
  size_bytes: number | string;
  blob_id: string | null;
  slice: Uint8Array | null;
};

function assertWithin(range: WorkerInputRange, sizeBytes: number): void {
  if (range.offset + range.length > sizeBytes) {
    throw new StandardError({ code: "RANGE_NOT_SATISFIABLE" });
  }
}

const LARGEST_INLINE_SLICE_OFFSET = 2 ** 31 - 2;

function inlineSliceOffset(range: WorkerInputRange): number {
  return Math.min(range.offset, LARGEST_INLINE_SLICE_OFFSET);
}

function heldSlice(slice: Uint8Array | null): Uint8Array {
  if (slice === null) {
    throw new StandardError({ code: "ARTIFACT_CONTENT_EXPIRED" });
  }
  return new Uint8Array(slice);
}

async function artifactRange(
  transaction: PgTransactionClient,
  options: InputReadOptions,
  scope: RangeScope,
  range: WorkerInputRange,
): Promise<RangeSlice | undefined> {
  const found = await transaction.query<PinnedRangeRow>(
    `select e.id as entry_id, p.sha256 as pinned_sha256,
            p.size_bytes as pinned_size_bytes, v.sha256, v.size_bytes,
            v.blob_id,
            case when v.blob_id is null
              then substring(v.content from $4::int + 1 for $5::int)
            end as slice
       from bakery.run_input_pins p
       join bakery.artifact_versions v
         on v.organization_id = p.organization_id
        and v.id = p.artifact_version_id
       left join bakery.storage_entries e
         on e.organization_id = p.organization_id
        and e.artifact_id = p.artifact_id
      where p.organization_id = $1 and p.run_id = $2
        and p.artifact_version_id = $3
      order by p.created_at asc, p.id asc
      limit 1`,
    [
      scope.organizationId,
      scope.runId,
      range.versionId,
      inlineSliceOffset(range),
      range.length,
    ],
  );
  const row = found.rows[0];
  if (!row) return undefined;
  if (
    (await withheldFromAttempt(transaction, scope, [range.versionId])).size > 0
  ) hiddenFromReviewer();
  const sizeBytes = Number(row.pinned_size_bytes);
  assertWithin(range, sizeBytes);
  if (
    row.sha256 !== row.pinned_sha256 || Number(row.size_bytes) !== sizeBytes
  ) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  let bytes: Uint8Array;
  if (row.blob_id === null) {
    bytes = heldSlice(row.slice);
  } else {
    bytes = await blobRange(
      options.storageBlobStore,
      scope.organizationId,
      { sha256: row.pinned_sha256, sizeBytes },
      range,
    );
  }
  return {
    digest: row.pinned_sha256,
    sizeBytes,
    bytes,
    read: row.entry_id === null ? null : {
      entryId: row.entry_id,
      versionId: null,
      artifactVersionId: range.versionId,
    },
  };
}

function blobRange(
  store: OrganizationBlobStore | undefined,
  organizationId: string,
  stored: Readonly<{ sha256: string; sizeBytes: number }>,
  range: WorkerInputRange,
): Promise<Uint8Array> {
  if (!store) throw new StandardError({ code: "INTERNAL" });
  return store.readRange(
    organizationId,
    stored.sha256,
    stored.sizeBytes,
    range.offset,
    range.length,
  );
}

async function workingFileRange(
  transaction: PgTransactionClient,
  options: InputReadOptions,
  scope: RangeScope,
  range: WorkerInputRange,
): Promise<RangeSlice | undefined> {
  const file = (await readRunFolderFiles(transaction, scope)).find((item) =>
    item.artifactId === null && item.versionId === range.versionId
  );
  if (!file) return undefined;
  assertWithin(range, file.sizeBytes);
  const found = await transaction.query<
    { blob_id: string | null; slice: Uint8Array | null }
  >(
    `select blob_id, substring(content from $3::int + 1 for $4::int) as slice
       from bakery.storage_file_versions
      where organization_id = $1 and id = $2`,
    [
      scope.organizationId,
      file.versionId,
      inlineSliceOffset(range),
      range.length,
    ],
  );
  const row = found.rows[0];
  const bytes = row?.blob_id && row.slice === null
    ? await blobRange(
      options.storageBlobStore,
      scope.organizationId,
      file,
      range,
    )
    : heldSlice(row?.slice ?? null);
  return {
    digest: file.sha256,
    sizeBytes: file.sizeBytes,
    bytes,
    read: {
      entryId: file.entryId,
      versionId: file.versionId,
      artifactVersionId: null,
    },
  };
}

async function readPinnedRange(
  transaction: PgTransactionClient,
  options: InputReadOptions,
  scope: RangeScope,
  range: WorkerInputRange,
) {
  const slice = await artifactRange(transaction, options, scope, range) ??
    await workingFileRange(transaction, options, scope, range);
  if (!slice) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  if (slice.bytes.byteLength !== range.length) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  if (slice.read !== null) {
    await recordStepRead(transaction, {
      organizationId: scope.organizationId,
      attemptId: scope.attemptId,
      agentSessionId: null,
      ...slice.read,
      sha256: slice.digest,
      pinned: true,
    });
  }
  return {
    attemptId: scope.attemptId,
    runId: scope.runId,
    versionId: range.versionId,
    digest: slice.digest,
    sizeBytes: slice.sizeBytes,
    offset: range.offset,
    length: range.length,
    contentBase64: toBase64(slice.bytes),
  };
}

/**
 * Serves the exact bytes each declared input was pinned to at admission.
 *
 * The read is fenced by the same proof the write paths use, re-asserted after
 * the bytes are gathered: a read has no write to roll back, so the only safe
 * moment to decide the caller still holds the lease is the one just before the
 * answer is produced. A snapshot taken before the fence moved is not returned.
 */
let afterGatherForTest: (() => Promise<void> | void) | null = null;

/**
 * One-shot fixture seam between gathering the bytes and the re-assert.
 *
 * The window a read can go stale in exists only inside one transaction, and
 * that transaction holds the attempt and job rows, so no other connection can
 * move the fence underneath it. What a test CAN move is time: `lease_expired`
 * is compared against clock_timestamp() whenever the row is read, so a test can
 * shorten the lease, park the route here, and wait past the deadline. The first
 * assert then passes and only a re-assert after gathering can catch the lapse.
 * Deleting the re-assert turns that test red.
 */
export function setInputReadAfterGatherForTest(
  observe: (() => Promise<void> | void) | null,
): void {
  afterGatherForTest = observe;
}

export async function inputReadRoute(
  context: Context,
  options: InputReadOptions,
): Promise<Response> {
  const attemptId = readAttemptId(context);
  const proof = readProof(context.req.raw.headers);
  const range = rangeQuery(context);
  if (range === null) throw new StandardError({ code: "MALFORMED_REQUEST" });
  const result = await workerTransaction(
    options.database,
    context.req.raw.headers,
    async (transaction, identity) => {
      const claimed = await claimAttempt({
        transaction,
        identity,
        attemptId,
        proof,
      });

      const run = await transaction.query<{
        run_id: string;
        facts: unknown;
        seat_memory: unknown;
      }>(
        `select step.run_id,
                step.dispatch -> 'facts' as facts,
                step.dispatch -> 'seatMemory' as seat_memory
           from bakery.jobs job
           join bakery.run_steps step
             on step.organization_id = job.organization_id
            and step.id = job.run_step_id
          where job.organization_id = $1 and job.id = $2`,
        [identity.host.organization_id, claimed.jobId],
      );
      const runId = run.rows[0]?.run_id;
      if (!runId) throw new StandardError({ code: "INTERNAL" });

      if (range !== undefined) {
        const ranged = await readPinnedRange(
          transaction,
          options,
          {
            organizationId: identity.host.organization_id,
            runId,
            attemptId,
          },
          range,
        );
        await reassertAttempt(claimed);
        return ranged;
      }

      // Scoped by this attempt's run, not by "the version exists": another
      // run's pins are not this run's context even in the same organization.
      const rows = await transaction.query<PinnedInputRow>(
        `select p.artifact_version_id, p.artifact_id,
                p.sha256 as pinned_sha256, p.size_bytes as pinned_size_bytes,
                case when p.size_bytes > $3 then null else v.content end
                  as content,
                p.size_bytes > $3 as lazy,
                v.blob_id, v.sha256, v.size_bytes, v.media_type
           from bakery.run_input_pins p
           join bakery.artifact_versions v
             on v.organization_id = p.organization_id
            and v.id = p.artifact_version_id
          where p.organization_id = $1 and p.run_id = $2
          order by p.created_at asc, p.id asc`,
        [identity.host.organization_id, runId, LAZY_CONTEXT_INPUT_BYTES],
      );

      const withheld = await withheldFromAttempt(
        transaction,
        { organizationId: identity.host.organization_id, attemptId },
        rows.rows.map((row) => row.artifact_version_id),
      );
      const items = [];
      for (const row of rows.rows) {
        if (withheld.has(row.artifact_version_id)) continue;
        if (row.lazy) {
          if (
            row.sha256 !== row.pinned_sha256 ||
            digits(row.size_bytes) !== digits(row.pinned_size_bytes)
          ) {
            throw new StandardError({ code: "PRECONDITION_FAILED" });
          }
          items.push({
            artifactVersionId: row.artifact_version_id,
            artifactId: row.artifact_id,
            digest: row.pinned_sha256,
            sizeBytes: Number(row.pinned_size_bytes),
            mediaType: row.media_type,
            lazy: true,
          });
          continue;
        }
        const bytes = await pinnedBytes(
          row,
          identity.host.organization_id,
          options.storageBlobStore,
        );
        const digest = await sha256Bytes(bytes);
        // Fail closed: the bytes must be the version that was pinned, at the
        // digest it had then. A mismatch is corruption, never a warning.
        if (
          digest !== row.pinned_sha256 || digits(row.size_bytes) !==
            digits(row.pinned_size_bytes)
        ) {
          throw new StandardError({ code: "PRECONDITION_FAILED" });
        }
        items.push({
          artifactVersionId: row.artifact_version_id,
          artifactId: row.artifact_id,
          digest,
          sizeBytes: row.size_bytes,
          mediaType: row.media_type,
          contentBase64: toBase64(bytes),
        });
      }

      const files = await readWorkingFolderFiles(
        transaction,
        options.storageBlobStore,
        { organizationId: identity.host.organization_id, runId },
      );

      const afterGather = afterGatherForTest;
      if (afterGather) {
        afterGatherForTest = null;
        await afterGather();
      }

      // Re-assert under the same lock, after gathering: the read only answers
      // while the lease it was asked under still holds.
      await reassertAttempt(claimed);

      const facts = readRecordedFacts(run.rows[0]?.facts);
      const seatMemory = readRecordedSeatMemory(run.rows[0]?.seat_memory);
      return { attemptId, runId, inputs: items, files, facts, seatMemory };
    },
  );
  return jsonResponse(result, 200);
}

async function readWorkingFolderFiles(
  transaction: PgTransactionClient,
  store: OrganizationBlobStore | undefined,
  scope: Readonly<{ organizationId: string; runId: string }>,
) {
  const pinned = new Map(
    (await readRunFolderFiles(transaction, scope))
      .filter((file) => file.artifactId === null)
      .map((file) => [file.versionId, file]),
  );
  if (pinned.size === 0) return [];
  const rows = await transaction.query<
    {
      id: string;
      content: Uint8Array | null;
      blob_id: string | null;
      lazy: boolean;
    }
  >(
    `select id, blob_id,
            case when size_bytes > $3 then null else content end as content,
            size_bytes > $3 and (content is not null or blob_id is not null)
              as lazy
       from bakery.storage_file_versions
      where organization_id = $1 and id = any($2::uuid[])`,
    [scope.organizationId, [...pinned.keys()], LAZY_CONTEXT_INPUT_BYTES],
  );
  const held = new Map(rows.rows.map((row) => [row.id, row]));
  const files = [];
  for (const [versionId, file] of pinned) {
    const row = held.get(versionId);
    const shared = {
      fileVersionId: versionId,
      digest: file.sha256,
      mediaType: file.mediaType,
    };
    if (row?.lazy) {
      files.push({ ...shared, sizeBytes: file.sizeBytes, lazy: true });
      continue;
    }
    if (!row) throw new StandardError({ code: "ARTIFACT_CONTENT_EXPIRED" });
    const bytes = await pinnedBytes(
      { ...row, sha256: file.sha256, size_bytes: file.sizeBytes },
      scope.organizationId,
      store,
    );
    if (await sha256Bytes(bytes) !== file.sha256) {
      throw new StandardError({ code: "PRECONDITION_FAILED" });
    }
    files.push({
      ...shared,
      sizeBytes: bytes.length,
      contentBase64: toBase64(bytes),
    });
  }
  return files;
}

function readRecordedFacts(
  recorded: unknown,
):
  | { facts: Array<{ wording: string; recordedAt: string }>; omitted: number }
  | null {
  if (recorded === null || typeof recorded !== "object") return null;
  const entries = (recorded as { facts?: unknown }).facts;
  const omitted = (recorded as { omitted?: unknown }).omitted;
  if (!Array.isArray(entries) || typeof omitted !== "number") return null;
  const facts: Array<{ wording: string; recordedAt: string }> = [];
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object") continue;
    const wording = (entry as { wording?: unknown }).wording;
    const recordedAt = (entry as { recordedAt?: unknown }).recordedAt;
    if (typeof wording !== "string" || typeof recordedAt !== "string") {
      continue;
    }
    facts.push({ wording, recordedAt });
  }
  return { facts, omitted };
}

type RecordedSeatMemoryEntry = {
  entryId: string;
  sourceArtifactVersionId: string;
  wording: string;
  recordedAt: string;
};

function readRecordedSeatMemoryEntry(
  entry: unknown,
): RecordedSeatMemoryEntry | null {
  if (entry === null || typeof entry !== "object") return null;
  const { entryId, sourceArtifactVersionId, wording, recordedAt } =
    entry as Record<string, unknown>;
  return typeof entryId === "string" &&
      typeof sourceArtifactVersionId === "string" &&
      typeof wording === "string" && typeof recordedAt === "string"
    ? { entryId, sourceArtifactVersionId, wording, recordedAt }
    : null;
}

function readRecordedSeatMemory(
  recorded: unknown,
): {
  seat: string;
  entries: RecordedSeatMemoryEntry[];
  omitted: number;
} | null {
  if (recorded === null || typeof recorded !== "object") return null;
  const { seat, entries, omitted } = recorded as Record<string, unknown>;
  if (
    typeof seat !== "string" || !Array.isArray(entries) ||
    typeof omitted !== "number"
  ) {
    return null;
  }
  return {
    seat,
    entries: entries.map(readRecordedSeatMemoryEntry).filter((
      entry,
    ): entry is RecordedSeatMemoryEntry => entry !== null),
    omitted,
  };
}

function digits(value: number | string): string {
  return String(Number(value));
}
