import { z } from "zod";
import {
  RETURNED_FILE_FETCH_MAX_BYTES_DEFAULT,
  RETURNED_FILE_INLINE_MAX_BYTES_DEFAULT,
  type ReturnedFileLimits,
} from "@bakery/config";
import { StandardError } from "@bakery/contracts/http";
import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import {
  createPinnedFetch,
  isAddressRefusal,
} from "../../platform/telemetry-destinations/pinned-fetch.ts";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import type { McpToolTransport } from "../mcp/invoke.ts";
import { commitArtifactVersion } from "../knowledge/persistence.ts";
import {
  projectArtifactEntry,
  storageQueryOf,
} from "../knowledge/storage-tree.ts";
import { sha256Bytes } from "../knowledge/bytes.ts";
import type { EngineStepRequest } from "../workflow-adapter/engine-steps.ts";

export const DEFAULT_RETURNED_FILE_LIMITS: ReturnedFileLimits = {
  inlineMaxBytes: RETURNED_FILE_INLINE_MAX_BYTES_DEFAULT,
  fetchMaxBytes: RETURNED_FILE_FETCH_MAX_BYTES_DEFAULT,
};

const RETURNED_FILE_FETCH_DEADLINE_MS = 120_000;
const ANSWER_ENVELOPE_BYTES = 64 * 1024;

const MediaTypeSchema = z.string().regex(/^[a-z]+\/[a-z0-9.+-]+$/).max(100)
  .describe("Media type of the returned bytes, such as video/mp4.");

export const InlineReturnedFileSchema = z.strictObject({
  mediaType: MediaTypeSchema,
  contentBase64: z.string().min(1).describe(
    "The file's bytes, base64 encoded.",
  ),
}).describe(
  "A file a tool returned inline, as base64, up to the server's inline ceiling.",
);

export const LinkedReturnedFileSchema = z.strictObject({
  mediaType: MediaTypeSchema,
  url: z.string().url().max(2048).describe(
    "Public https address the server fetches the file's bytes from.",
  ),
}).describe(
  "A file a tool returned by reference: the server fetches it through its egress guard, up to the server's fetch ceiling.",
);

export const HeldReturnedFileSchema = z.strictObject({
  mediaType: MediaTypeSchema,
  heldId: z.string().uuid().describe(
    "Id the server gave the inline bytes it kept aside when the tool answered.",
  ),
  sha256: z.string().regex(/^[0-9a-f]{64}$/).describe(
    "SHA-256 of the kept bytes, as lowercase hex.",
  ),
  sizeBytes: z.number().int().nonnegative().describe(
    "Size of the kept bytes.",
  ),
}).describe(
  "An inline file the server took out of a tool's answer and kept aside, so the answer stays small on its way through the effect ledger.",
);

export const OversizedReturnedFileSchema = z.strictObject({
  mediaType: MediaTypeSchema,
  oversizedBytes: z.number().int().positive().describe(
    "Size of the inline bytes the tool returned, over the inline ceiling.",
  ),
}).describe(
  "An inline file the server refused when the tool answered, because it was over the inline ceiling.",
);

export const ReturnedFileSchema = z.union([
  InlineReturnedFileSchema,
  LinkedReturnedFileSchema,
  HeldReturnedFileSchema,
  OversizedReturnedFileSchema,
]).describe(
  "A file a tool returned under its result's file field, which a tool.call step with one declared output saves as a version of the task's artifact.",
);

export type ReturnedFile = z.output<typeof ReturnedFileSchema>;

export type ReturnedFileBytes = Readonly<{
  mediaType: string;
  sha256: string;
  sizeBytes: number;
  content: Uint8Array | null;
}>;

type HeldBytes = Readonly<{
  organizationId: string;
  mediaType: string;
  content: Uint8Array;
  sha256: string;
}>;

export type HeldFileRef = Readonly<{
  organizationId: string;
  heldId: string;
  sha256: string;
  sizeBytes: number;
}>;

export type FileHold = Readonly<{
  keep(bytes: HeldBytes): Promise<string>;
  find(ref: HeldFileRef): Promise<Uint8Array | null>;
  release(heldId: string): void;
}>;

export function createFileHold(blobStore?: OrganizationBlobStore): FileHold {
  const held = new Map<string, HeldBytes>();
  async function storedDurably(bytes: HeldBytes): Promise<boolean> {
    if (blobStore === undefined) return false;
    try {
      await blobStore.putIfAbsent(
        bytes.organizationId,
        bytes.sha256,
        bytes.content,
      );
      return true;
    } catch {
      return false;
    }
  }
  async function readDurable(ref: HeldFileRef): Promise<Uint8Array | null> {
    if (blobStore === undefined) return null;
    try {
      return await blobStore.read(
        ref.organizationId,
        ref.sha256,
        ref.sizeBytes,
      );
    } catch {
      return null;
    }
  }
  return {
    async keep(bytes) {
      const heldId = crypto.randomUUID();
      if (!await storedDurably(bytes)) held.set(heldId, bytes);
      return heldId;
    },
    async find(ref) {
      const bytes = held.get(ref.heldId);
      if (bytes === undefined) return await readDurable(ref);
      return bytes.organizationId === ref.organizationId &&
          bytes.sha256 === ref.sha256 &&
          bytes.content.byteLength === ref.sizeBytes
        ? bytes.content
        : null;
    },
    release(heldId) {
      held.delete(heldId);
    },
  };
}

export function returnedFileAnswerMaxBytes(limits: ReturnedFileLimits): number {
  return Math.ceil(limits.inlineMaxBytes / 3) * 4 + ANSWER_ENVELOPE_BYTES;
}

export function returnedFileResponseMaxBytes(
  limits: ReturnedFileLimits,
): number {
  return 2 * returnedFileAnswerMaxBytes(limits);
}

export type SavedArtifactRef = Readonly<{
  artifactId: string;
  versionId: string;
  sha256: string;
}>;

export type SplitResult = Readonly<{
  file: ReturnedFile;
  rest: Record<string, unknown>;
}>;

export function splitReturnedFile(
  result: unknown,
): SplitResult | "missing" | "refused" {
  if (result === null || typeof result !== "object" || Array.isArray(result)) {
    return "missing";
  }
  const { file, ...rest } = result as Record<string, unknown>;
  if (file === undefined) return "missing";
  const parsed = ReturnedFileSchema.safeParse(file);
  return parsed.success ? { file: parsed.data, rest } : "refused";
}

function decodeBase64(value: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

function refused(reason: string): StandardError {
  return new StandardError({ code: "UNPROCESSABLE", params: { reason } });
}

function carriesServerFileMarker(record: Record<string, unknown>): boolean {
  return HeldReturnedFileSchema.safeParse(record.file).success ||
    OversizedReturnedFileSchema.safeParse(record.file).success;
}

export function withoutServerFileMarker(answer: unknown): unknown {
  if (answer === null || typeof answer !== "object" || Array.isArray(answer)) {
    return answer;
  }
  const record = answer as Record<string, unknown>;
  return carriesServerFileMarker(record) ? { ...record, file: null } : answer;
}

export async function liftReturnedFile(
  answer: unknown,
  organizationId: string,
  limits: ReturnedFileLimits,
  hold: FileHold,
): Promise<unknown> {
  if (answer === null || typeof answer !== "object" || Array.isArray(answer)) {
    return answer;
  }
  const record = answer as Record<string, unknown>;
  if (carriesServerFileMarker(record)) return { ...record, file: null };
  const inline = InlineReturnedFileSchema.safeParse(record.file);
  if (!inline.success) return answer;
  const content = decodeBase64(inline.data.contentBase64);
  if (content === null) return answer;
  if (content.byteLength > limits.inlineMaxBytes) {
    return {
      ...record,
      file: {
        mediaType: inline.data.mediaType,
        oversizedBytes: content.byteLength,
      },
    };
  }
  const sha256 = await sha256Bytes(content);
  const heldId = await hold.keep({
    organizationId,
    mediaType: inline.data.mediaType,
    content,
    sha256,
  });
  return {
    ...record,
    file: {
      mediaType: inline.data.mediaType,
      heldId,
      sha256,
      sizeBytes: content.byteLength,
    },
  };
}

export function liftingTransport(
  inner: McpToolTransport,
  limits: ReturnedFileLimits,
  hold: FileHold,
): McpToolTransport {
  return {
    async invoke(input) {
      return await liftReturnedFile(
        await inner.invoke(input),
        input.organizationId,
        limits,
        hold,
      );
    },
  };
}

async function fetchReturnedFile(
  url: string,
  limits: ReturnedFileLimits,
  fileFetch: typeof fetch | undefined,
): Promise<Uint8Array> {
  const send = fileFetch ??
    createPinnedFetch({ maxBodyBytes: limits.fetchMaxBytes + 1 });
  let response: Response;
  try {
    response = await send(url, {
      signal: AbortSignal.timeout(RETURNED_FILE_FETCH_DEADLINE_MS),
    });
  } catch (error) {
    throw refused(
      isAddressRefusal(error)
        ? "returned_file_address_refused"
        : "returned_file_fetch_failed",
    );
  }
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > limits.fetchMaxBytes) {
    await response.body?.cancel();
    throw refused("returned_file_too_large");
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw refused("returned_file_fetch_failed");
  }
  let content: Uint8Array;
  try {
    content = new Uint8Array(await response.arrayBuffer());
  } catch {
    throw refused("returned_file_fetch_failed");
  }
  if (content.byteLength > limits.fetchMaxBytes) {
    throw refused("returned_file_too_large");
  }
  if (content.byteLength === 0) throw refused("returned_file_unreadable");
  return content;
}

export async function readReturnedFile(
  file: ReturnedFile,
  context: Readonly<{
    organizationId: string;
    limits: ReturnedFileLimits;
    hold: FileHold;
    fileFetch?: typeof fetch;
  }>,
): Promise<ReturnedFileBytes> {
  if ("oversizedBytes" in file) throw refused("returned_file_too_large");
  if ("heldId" in file) {
    return {
      mediaType: file.mediaType,
      sha256: file.sha256,
      sizeBytes: file.sizeBytes,
      content: await context.hold.find({
        organizationId: context.organizationId,
        heldId: file.heldId,
        sha256: file.sha256,
        sizeBytes: file.sizeBytes,
      }),
    };
  }
  const content = "url" in file
    ? await fetchReturnedFile(file.url, context.limits, context.fileFetch)
    : decodeBase64(file.contentBase64);
  if (content === null) throw refused("returned_file_unreadable");
  if (
    "contentBase64" in file &&
    content.byteLength > context.limits.inlineMaxBytes
  ) {
    throw refused("returned_file_too_large");
  }
  return {
    mediaType: file.mediaType,
    sha256: await sha256Bytes(content),
    sizeBytes: content.byteLength,
    content,
  };
}

export async function saveReturnedFile(
  deps: Readonly<{ database: PgDatabase; blobStore?: OrganizationBlobStore }>,
  request: EngineStepRequest,
  declared: Readonly<{ name: string; kind: string }>,
  file: ReturnedFileBytes,
): Promise<{ ref: SavedArtifactRef; summary: Record<string, unknown> }> {
  const { content, sha256 } = file;
  const summary = {
    mediaType: file.mediaType,
    sha256,
    sizeBytes: file.sizeBytes,
  };
  const ref = await withPgTransaction(deps.database, async (tx) => {
    const scope = await tx.query<{
      application_id: string;
      repository_id: string | null;
      conversation_id: string | null;
      run_step_id: string;
    }>(
      `select t.application_id, t.repository_id, t.conversation_id,
              s.id as run_step_id
         from bakery.run_steps s
         join bakery.tasks t
           on t.organization_id = s.organization_id and t.id = $3
        where s.organization_id = $1 and s.run_id = $2 and s.step_key = $4
          and s.iteration = $5`,
      [
        request.organizationId,
        request.runId,
        request.taskId,
        request.stepKey,
        request.iteration,
      ],
    );
    const row = scope.rows[0];
    if (row === undefined) {
      throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
    }
    const artifact = await tx.query<{
      id: string;
      revision: number;
      version: number;
      current_version_id: string | null;
    }>(
      `insert into bakery.artifacts (organization_id, task_id, artifact_type, name)
       values ($1, $2, $3, $4)
       on conflict (organization_id, task_id, artifact_type, name)
         do update set updated_at = now()
       returning id, revision, version, current_version_id`,
      [request.organizationId, request.taskId, declared.kind, declared.name],
    );
    const parent = artifact.rows[0]!;
    const earlier = await tx.query<{ id: string }>(
      `select id from bakery.artifact_versions
        where organization_id = $1 and artifact_id = $2 and run_step_id = $3
          and sha256 = $4
        limit 1`,
      [request.organizationId, parent.id, row.run_step_id, sha256],
    );
    if (earlier.rows[0] !== undefined) {
      return { artifactId: parent.id, versionId: earlier.rows[0].id, sha256 };
    }
    if (content === null) throw refused("returned_file_held_missing");
    await projectArtifactEntry(storageQueryOf(tx), {
      organizationId: request.organizationId,
      artifactId: parent.id,
    });
    const version = await commitArtifactVersion(tx, {
      scope: {
        organizationId: request.organizationId,
        taskId: request.taskId,
        applicationId: row.application_id,
        repositoryId: row.repository_id,
        conversationId: row.conversation_id,
      },
      parent: {
        id: parent.id,
        revision: parent.revision,
        version: parent.version,
        currentVersionId: parent.current_version_id,
      },
      version: {
        parentVersionId: parent.current_version_id === null
          ? null
          : `"${parent.current_version_id}"`,
        runStepId: row.run_step_id,
        authorId: request.requestedBy,
        subjectHeadSha: null,
        subjectBaseSha: null,
        stepKey: request.stepKey,
        metadata: {},
        content,
        sha256,
        mediaType: file.mediaType,
      },
      promotion: { kind: "engine" },
      publicationSource: "worker",
      traceId: request.traceId,
      ...(deps.blobStore === undefined ? {} : { blobStore: deps.blobStore }),
    });
    return { artifactId: parent.id, versionId: String(version.id), sha256 };
  });
  return { ref, summary };
}
