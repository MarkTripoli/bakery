import type { ActionContext } from "@bakery/contracts/action-registry";
import {
  type ContractInput,
  type ContractOutput,
  MAX_ARTIFACT_BYTES,
} from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import { classifyArtifactMedia } from "./media.ts";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import { readBlobBytes } from "./reads.ts";
import {
  cachedExtractWindow,
  CONTEXT_EXTRACTOR_VERSION,
} from "./context-projection.ts";
import { ContextCitationSchema } from "./context-projection.ts";
import {
  evictExtractCacheBeyondCap,
  extractScope,
  findCachedExtract,
  reusableCachedExtract,
  storeCachedExtract,
} from "./extract-cache.ts";

const MAX_EXTRACTION_BYTES = 65_536;
const MAX_START_BYTE = 10_485_760;
const MAX_UTF8_CODE_POINT_BYTES = 4;
const MEDIA_PROBE_BYTES = 4_096;

export type ArtifactExtractQuery = ContractInput<"ArtifactExtractQuery">;
export type ArtifactExtraction = ContractOutput<"ArtifactExtraction">;

/** Authorized metadata of one version, read before any content is touched. */
export type ArtifactVersionIdentity = {
  id: string;
  purged_at: Date | null;
  artifact_id: string;
  media_type: string;
  size_bytes: number | string;
  sha256: string;
  blob_id: string | null;
};

type ArtifactExtractionRow = {
  id: string;
  purged_at: Date | null;
  media_type: string;
  size_bytes: number | string;
  content_size_bytes: number | string;
  validated_text_size: number | string;
  content_sha256: string;
  sha256: string;
  media_probe: Uint8Array | null;
  window: Uint8Array | null;
};

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function rejectExtraction(): never {
  throw new StandardError({ code: "UNPROCESSABLE" });
}

function internalFailure(): never {
  throw new StandardError({ code: "INTERNAL" });
}

function bytes(value: Uint8Array | null): Uint8Array {
  if (!(value instanceof Uint8Array)) internalFailure();
  return value;
}

function decode(value: Uint8Array): string {
  try {
    return decoder.decode(value);
  } catch {
    rejectExtraction();
  }
}

function isTextMediaType(value: string): boolean {
  const baseType = value.split(";", 1)[0].trim().toLowerCase();
  return baseType.startsWith("text/") ||
    baseType === "application/json" ||
    baseType === "application/xml";
}

function codePointLength(value: number): number | null {
  if (value >= 0xc2 && value <= 0xdf) return 2;
  if (value >= 0xe0 && value <= 0xef) return 3;
  if (value >= 0xf0 && value <= 0xf4) return 4;
  return null;
}

function assertCanonicalOffset(
  window: Uint8Array,
  prefixLength: number,
  startByte: number,
): void {
  if (prefixLength === 0) return;
  const previous = window[prefixLength - 1];
  if (previous === undefined) internalFailure();
  if (startByte === prefixLength) {
    decode(window.subarray(0, prefixLength));
    return;
  }
  if (previous < 0x80) return;
  if (previous >= 0x80 && previous <= 0xbf) {
    let leadIndex = prefixLength - 1;
    while (
      leadIndex >= 0 && window[leadIndex]! >= 0x80 &&
      window[leadIndex]! <= 0xbf
    ) {
      leadIndex -= 1;
    }
    if (leadIndex < 0) rejectExtraction();
    const length = codePointLength(window[leadIndex]!);
    if (length === null || prefixLength - leadIndex !== length) {
      rejectExtraction();
    }
    decode(window.subarray(leadIndex, prefixLength));
    return;
  }
  rejectExtraction();
}

function incompleteCodePoint(
  candidate: Uint8Array,
): { leadIndex: number; missing: number } | null {
  let leadIndex = candidate.byteLength - 1;
  while (
    leadIndex >= 0 && candidate[leadIndex]! >= 0x80 &&
    candidate[leadIndex]! <= 0xbf
  ) {
    leadIndex -= 1;
  }
  if (leadIndex < 0) return null;
  const length = codePointLength(candidate[leadIndex]!);
  if (length === null) return null;
  const present = candidate.byteLength - leadIndex;
  if (present >= length) return null;
  return { leadIndex, missing: length - present };
}
function extractWindow(
  window: Uint8Array,
  prefixLength: number,
  maxBytes: number,
  size: number,
  startByte: number,
): Pick<ArtifactExtraction, "endByteExclusive" | "text" | "hasMore"> {
  if (prefixLength > window.byteLength) internalFailure();
  assertCanonicalOffset(window, prefixLength, startByte);
  const available = window.subarray(prefixLength);
  const candidate = available.subarray(
    0,
    Math.min(maxBytes, available.byteLength),
  );

  let outputLength = candidate.byteLength;
  try {
    decode(candidate);
  } catch {
    const incomplete = incompleteCodePoint(candidate);
    if (!incomplete) rejectExtraction();
    const validationLength = Math.min(
      available.byteLength,
      candidate.byteLength + incomplete.missing,
    );
    decode(available.subarray(0, validationLength));
    outputLength = incomplete.leadIndex;
  }
  if (outputLength === 0 && startByte < size) rejectExtraction();

  const outputBytes = available.subarray(0, outputLength);
  const text = decode(outputBytes);

  const endByteExclusive = startByte + outputBytes.byteLength;
  return {
    endByteExclusive,
    text,
    hasMore: endByteExclusive < size,
  };
}

/**
 * Proves the caller may read the version and returns its metadata, without
 * reading the content column. The joins are the same ones the content read uses,
 * so a caller that gets metadata from it has been authorized by exactly the
 * query that would have refused the content read.
 */
export async function readArtifactVersionIdentity(
  transaction: PgTransactionClient,
  organizationId: string,
  versionId: string,
): Promise<ArtifactVersionIdentity> {
  const result = await transaction.query<ArtifactVersionIdentity>(
    `select v.id,v.purged_at,v.artifact_id,v.media_type,v.size_bytes,v.sha256,
            v.blob_id
       from bakery.artifact_versions v
       join bakery.artifacts a
         on a.organization_id=v.organization_id
        and a.id=v.artifact_id
        and a.task_id=v.task_id
       join bakery.tasks t
         on t.organization_id=v.organization_id and t.id=v.task_id
      where v.organization_id=$1
        and v.id=$2
        -- Only a published version is extracted; staged and refused (O29) are missing.
        and v.publication_status='current'
        and (
          v.run_step_id is null or exists (
            select 1
              from bakery.run_steps rs
              join bakery.workflow_runs wr
                on wr.organization_id=rs.organization_id and wr.id=rs.run_id
             where rs.organization_id=v.organization_id
               and rs.id=v.run_step_id
               and wr.task_id=v.task_id
          )
        )`,
    [organizationId, versionId],
  );
  const row = result.rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  if (row.purged_at !== null) {
    throw new StandardError({ code: "ARTIFACT_CONTENT_EXPIRED" });
  }
  return row;
}

function windowRange(startByte: number, maxBytes: number) {
  const offset = Math.max(0, startByte - MAX_UTF8_CODE_POINT_BYTES);
  const prefixLength = startByte - offset;
  return {
    offset,
    prefixLength,
    length: prefixLength + maxBytes + MAX_UTF8_CODE_POINT_BYTES,
  };
}

async function loadBlobExtractionRow(
  blobStore: OrganizationBlobStore | undefined,
  organizationId: string,
  identity: ArtifactVersionIdentity,
  startByte: number,
  maxBytes: number,
): Promise<ArtifactExtractionRow> {
  const content = await readBlobBytes(blobStore, organizationId, {
    sha256: identity.sha256,
    size_bytes: Number(identity.size_bytes),
  });
  if (content.includes(0)) rejectExtraction();
  decode(content);
  const range = windowRange(startByte, maxBytes);
  return {
    id: identity.id,
    purged_at: identity.purged_at,
    media_type: identity.media_type,
    size_bytes: identity.size_bytes,
    content_size_bytes: content.byteLength,
    validated_text_size: content.byteLength,
    content_sha256: identity.sha256,
    sha256: identity.sha256,
    media_probe: content.subarray(0, MEDIA_PROBE_BYTES),
    window: content.subarray(range.offset, range.offset + range.length),
  };
}

async function loadInlineExtractionRow(
  transaction: PgTransactionClient,
  organizationId: string,
  versionId: string,
  startByte: number,
  maxBytes: number,
): Promise<ArtifactExtractionRow> {
  const range = windowRange(startByte, maxBytes);
  const result = await transaction.query<ArtifactExtractionRow>(
    `select v.id,v.purged_at,
            v.media_type,
            v.size_bytes,
            octet_length(v.content) as content_size_bytes,
            v.sha256,
            octet_length(convert_from(v.content, 'UTF8')) as validated_text_size,
            encode(sha256(v.content), 'hex') as content_sha256,
            substring(v.content from 1 for $3::integer) as media_probe,
            substring(v.content from $4::integer for $5::integer) as window
       from bakery.artifact_versions v
       join bakery.artifacts a
         on a.organization_id=v.organization_id
        and a.id=v.artifact_id
        and a.task_id=v.task_id
       join bakery.tasks t
         on t.organization_id=v.organization_id and t.id=v.task_id
      where v.organization_id=$1
        and v.id=$2
        -- Only a published version is extracted; staged and refused (O29) are missing.
        and v.publication_status='current'
        and (
          v.run_step_id is null or exists (
            select 1
              from bakery.run_steps rs
              join bakery.workflow_runs wr
                on wr.organization_id=rs.organization_id and wr.id=rs.run_id
             where rs.organization_id=v.organization_id
               and rs.id=v.run_step_id
               and wr.task_id=v.task_id
          )
        )`,
    [
      organizationId,
      versionId,
      MEDIA_PROBE_BYTES,
      range.offset + 1,
      range.length,
    ],
  );
  const row = result.rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  if (row.purged_at !== null) {
    throw new StandardError({ code: "ARTIFACT_CONTENT_EXPIRED" });
  }
  return row;
}

export async function extractArtifactVersion(
  context: ActionContext,
  input: ArtifactExtractQuery,
  blobStore?: OrganizationBlobStore,
): Promise<ArtifactExtraction> {
  const work = requireWorkTransaction(context);
  const { transaction, organizationId } = work;
  const versionId = context.params.id;
  if (!versionId) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });

  const startByte = input.startByte ?? 0;
  const maxBytes = input.maxBytes ?? MAX_EXTRACTION_BYTES;
  if (
    !Number.isSafeInteger(startByte) ||
    startByte < 0 ||
    startByte > MAX_START_BYTE ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > MAX_EXTRACTION_BYTES
  ) rejectExtraction();

  let mediaProbe: Uint8Array | undefined;
  let window: Uint8Array | undefined;
  try {
    // Authorize and read the metadata first: this is the query that decides the
    // caller may see the version, and it is all a cache hit needs.
    const identity = await readArtifactVersionIdentity(
      transaction,
      organizationId,
      versionId,
    );
    const identitySize = Number(identity.size_bytes);
    if (
      !Number.isSafeInteger(identitySize) ||
      identitySize < 0 ||
      !/^[0-9a-f]{64}$/.test(identity.sha256)
    ) internalFailure();
    if (identitySize > MAX_ARTIFACT_BYTES) {
      if (identity.blob_id) rejectExtraction();
      internalFailure();
    }
    if (startByte > identitySize) rejectExtraction();

    // A bounded extract is a pure function of version, digest, range and
    // extractor, so it can be served without re-reading content - but only to
    // the scope that produced it, and only while the citation still verifies.
    const scope = extractScope(work);
    // The cache stores one row per 64 KiB chunk, so a request is looked up under
    // its chunk rather than under the exact offset it named. Without this the
    // row count would be a function of how many offsets a reader asks for.
    // Only a request that names the chunk itself can be answered from it: any
    // other window starts inside the row's text, and returning the row would
    // label chunk text with the window the caller asked for.
    const storage = cachedExtractWindow(startByte);
    const servesChunk = startByte === storage.startByte &&
      maxBytes === storage.maxBytes;
    const cached = !servesChunk ? null : await findCachedExtract(transaction, {
      organizationId,
      versionId,
      sha256: identity.sha256,
      startByte: storage.startByte,
      maxBytes: storage.maxBytes,
      scope,
    });
    if (
      cached !== null &&
      cached.citation.location !== null &&
      reusableCachedExtract(cached, {
        authorized: true,
        currentSha256: identity.sha256,
      })
    ) {
      return {
        versionId,
        sha256: identity.sha256,
        mediaType: cached.citation.mediaType,
        startByte,
        endByteExclusive: cached.citation.location.endByteExclusive,
        text: cached.text,
        hasMore: cached.hasMore,
      };
    }

    let row: ArtifactExtractionRow;
    try {
      row = identity.blob_id
        ? await loadBlobExtractionRow(
          blobStore,
          organizationId,
          identity,
          startByte,
          maxBytes,
        )
        : await loadInlineExtractionRow(
          transaction,
          organizationId,
          versionId,
          startByte,
          maxBytes,
        );
    } catch (error) {
      if (
        error !== null && typeof error === "object" && "code" in error &&
        error.code === "22021"
      ) rejectExtraction();
      throw error;
    }
    const size = Number(row.size_bytes);
    const storedSize = Number(row.content_size_bytes);
    if (
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > MAX_ARTIFACT_BYTES ||
      storedSize !== size ||
      Number(row.validated_text_size) !== size ||
      !/^[0-9a-f]{64}$/.test(row.sha256) ||
      row.content_sha256 !== row.sha256
    ) internalFailure();
    if (startByte > size) rejectExtraction();

    mediaProbe = bytes(row.media_probe);
    window = bytes(row.window);
    const media = classifyArtifactMedia({
      declaredType: row.media_type,
      content: mediaProbe,
    });
    if (
      media === null ||
      media.safety !== "safe" ||
      !media.viewerEligible ||
      !isTextMediaType(media.mediaType)
    ) rejectExtraction();

    const extracted = extractWindow(
      window,
      windowRange(startByte, maxBytes).prefixLength,
      maxBytes,
      size,
      startByte,
    );
    const result: ArtifactExtraction = {
      versionId: row.id,
      sha256: row.sha256,
      mediaType: media.mediaType,
      startByte,
      ...extracted,
    };
    // Only the chunk-aligned request is cached, and it is cached as what it is:
    // the chunk's own text with the chunk's own range. Any other window is
    // answered from the bytes just read and writes nothing, so the row count
    // stays one per chunk and no row ever holds text that does not start where
    // its citation says it does.
    if (servesChunk) {
      await storeCachedExtract(transaction, {
        organizationId,
        scope,
        maxBytes,
        text: extracted.text,
        hasMore: extracted.hasMore,
        citation: ContextCitationSchema.parse({
          artifactId: identity.artifact_id,
          versionId: row.id,
          sha256: row.sha256,
          mediaType: result.mediaType,
          location: {
            startByte,
            // Where the text really ends: code-point alignment can end it before
            // the chunk does, and a hit must report what a cold read reports.
            endByteExclusive: extracted.endByteExclusive,
          },
          extractorVersion: CONTEXT_EXTRACTOR_VERSION,
        }),
      });
      await evictExtractCacheBeyondCap(transaction, {
        organizationId,
        versionId,
      });
    }
    return result;
  } finally {
    mediaProbe = undefined;
    window = undefined;
  }
}
