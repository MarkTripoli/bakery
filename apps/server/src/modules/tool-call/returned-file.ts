import { z } from "zod";
import { StandardError } from "@bakery/contracts/http";
import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import { commitArtifactVersion } from "../knowledge/persistence.ts";
import {
  projectArtifactEntry,
  storageQueryOf,
} from "../knowledge/storage-tree.ts";
import { sha256Bytes } from "../knowledge/bytes.ts";
import type { EngineStepRequest } from "../workflow-adapter/engine-steps.ts";

export const RETURNED_FILE_MAX_BYTES = 40 * 1024;

export const ReturnedFileSchema = z.strictObject({
  mediaType: z.string().regex(/^[a-z]+\/[a-z0-9.+-]+$/).max(100).describe(
    "Media type of the returned bytes, such as video/mp4.",
  ),
  contentBase64: z.string().min(1).max(
    Math.ceil(RETURNED_FILE_MAX_BYTES / 3) * 4,
  ).describe("The file's bytes, base64 encoded."),
}).describe(
  "A file a tool returned under its result's file field, which a tool.call step with one declared output saves as a version of the task's artifact.",
);

export type ReturnedFile = z.output<typeof ReturnedFileSchema>;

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

export async function saveReturnedFile(
  deps: Readonly<{ database: PgDatabase; blobStore?: OrganizationBlobStore }>,
  request: EngineStepRequest,
  declared: Readonly<{ name: string; kind: string }>,
  file: ReturnedFile,
): Promise<{ ref: SavedArtifactRef; summary: Record<string, unknown> }> {
  const content = decodeBase64(file.contentBase64);
  if (content === null || content.byteLength > RETURNED_FILE_MAX_BYTES) {
    throw new StandardError({
      code: "UNPROCESSABLE",
      params: { reason: "returned_file_unreadable" },
    });
  }
  const sha256 = await sha256Bytes(content);
  const summary = {
    mediaType: file.mediaType,
    sha256,
    sizeBytes: content.byteLength,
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
