import type { ArtifactThumbnail } from "@bakery/contracts/artifact-probe";
import type { PgDatabase } from "@bakery/persistence";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import { classifyArtifactMedia } from "./media.ts";
import {
  ARTIFACT_VIDEO_POSTER_MAX_BYTES,
  isPosterMediaType,
} from "./probe-poster.ts";
import { type ArtifactProbeOptions, probeVideoPoster } from "./probe.ts";
import { SpoolUnavailableError, spoolBlobStream } from "./spool.ts";

const SNIFF_BYTES = 64 * 1024;

const NO_POSTER: ArtifactThumbnail = { status: "none", reason: "unavailable" };

export async function posterForLargeBlob(
  database: Pick<PgDatabase, "query">,
  store: Pick<OrganizationBlobStore, "readRange">,
  input: Readonly<{ organizationId: string; blobId: string }>,
  options: ArtifactProbeOptions | undefined,
): Promise<ArtifactThumbnail | "host-gone"> {
  const { rows } = await database.query<{ sha256: string; size_bytes: string }>(
    "select sha256, size_bytes::text from bakery.blobs where organization_id = $1 and id = $2",
    [input.organizationId, input.blobId],
  );
  const row = rows[0];
  if (row === undefined) return NO_POSTER;
  const sizeBytes = Number(row.size_bytes);
  if (sizeBytes > ARTIFACT_VIDEO_POSTER_MAX_BYTES) return NO_POSTER;
  if (options?.spoolDir === undefined) return "host-gone";
  const head = await store.readRange(
    input.organizationId,
    row.sha256,
    sizeBytes,
    0,
    Math.min(SNIFF_BYTES, sizeBytes),
  );
  const sniffed = classifyArtifactMedia({ content: head });
  if (sniffed === null || !isPosterMediaType(sniffed.mediaType)) {
    return { status: "none", reason: "not-an-image" };
  }
  let spooled;
  try {
    spooled = await spoolBlobStream({
      dir: options.spoolDir,
      sizeBytes,
      maxBytes: ARTIFACT_VIDEO_POSTER_MAX_BYTES,
      sha256: row.sha256,
      readChunk: (offset, length) =>
        store.readRange(
          input.organizationId,
          row.sha256,
          sizeBytes,
          offset,
          length,
        ),
    });
  } catch (error) {
    if (error instanceof SpoolUnavailableError && error.reason !== "mismatch") {
      return "host-gone";
    }
    throw error;
  }
  try {
    const attempt = await probeVideoPoster(
      { path: spooled.path, sizeBytes },
      options,
    );
    if (
      attempt.result.status === "refused" &&
      attempt.result.code === "sandbox-unavailable"
    ) return "host-gone";
    return attempt.thumbnail ?? NO_POSTER;
  } finally {
    await spooled.release();
  }
}
