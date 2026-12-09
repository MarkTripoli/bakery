import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError, unprocessable } from "@bakery/contracts/http";
import type { PgTransactionClient } from "@bakery/persistence";
import {
  appendAudit,
  appendDomainEvent,
} from "@bakery/persistence/event-audit";
import type { z } from "zod";
import { assertNotQuiesced } from "../../platform/maintenance.ts";
import type { OrganizationActor } from "../auth/application/authority.ts";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import { iso } from "../execution/shared.ts";
import { readableTaskClause } from "../work/run-activity.ts";
import { findOwnCompletedBlob } from "./blobs.ts";
import { assertStorableMetadata, sha256Bytes } from "./bytes.ts";
import { DRAFT_SOURCE_METADATA_KEYS } from "./draft-source-metadata.ts";
import { classifyArtifactMedia } from "./media.ts";
import { commitArtifactVersion } from "./persistence.ts";
import { readBlobBytes } from "./reads.ts";
import { projectArtifactEntry, storageQueryOf } from "./storage-tree.ts";
import { readStorageLimits } from "./storage-working-areas.ts";
import { withWholeFileSlot } from "./whole-file-slot.ts";

const RECORDED_METADATA_KEYS: readonly string[] = [
  "sourceRepositoryId",
  "path",
  "commitSha",
  "sourceTaskId",
  ...DRAFT_SOURCE_METADATA_KEYS,
];

type Writer = Readonly<{
  transaction: PgTransactionClient;
  organizationId: string;
  principalId: string;
  actor: OrganizationActor;
  requestId: string;
  traceId: string | undefined;
}>;

function assertPerson(actor: OrganizationActor): void {
  if (actor.subject.principalType !== "human") {
    throw new StandardError({ code: "AUTH_FORBIDDEN" });
  }
}

type ArtifactCreateInput = z.infer<typeof contractSchemas.ArtifactCreate>;

export async function createTaskArtifact(
  writer: Writer,
  input: ArtifactCreateInput,
): Promise<z.infer<typeof contractSchemas.Artifact>> {
  const { transaction, organizationId } = writer;
  assertPerson(writer.actor);
  await assertNotQuiesced(transaction, "intake");
  if (input.name.includes("\0") || input.name.trim() === "") {
    throw new StandardError({ code: "UNPROCESSABLE" });
  }
  const reach = readableTaskClause(writer.actor, 3);
  const task = await transaction.query<
    {
      application_id: string | null;
      repository_id: string | null;
      conversation_id: string | null;
    }
  >(
    `select task.application_id, task.repository_id, task.conversation_id
       from bakery.tasks task
      where task.organization_id = $1 and task.id = $2
        and task.archived_at is null and ${reach.sql}
        and not exists (
          select 1 from bakery.applications application
           where application.organization_id = task.organization_id
             and application.id = task.application_id
             and application.archived_at is not null
        )
        for share of task`,
    [organizationId, input.taskId, ...reach.values],
  );
  const scope = task.rows[0];
  if (!scope) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  const inserted = await transaction.query<
    { id: string; created_at: Date | string; version: number }
  >(
    `insert into bakery.artifacts (organization_id, task_id, artifact_type, name)
     values ($1, $2, $3, $4)
     on conflict (organization_id, task_id, artifact_type, name) do nothing
     returning id, created_at, version`,
    [organizationId, input.taskId, input.artifactType, input.name],
  );
  const row = inserted.rows[0];
  if (!row) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "artifact_name_taken" },
    });
  }
  await projectArtifactEntry(storageQueryOf(transaction), {
    organizationId,
    artifactId: row.id,
  });
  const createdAt = iso(row.created_at);
  await appendDomainEvent(transaction, {
    organizationId,
    applicationId: scope.application_id,
    repositoryId: scope.repository_id,
    taskId: input.taskId,
    conversationId: scope.conversation_id,
    eventType: "artifact.created",
    aggregateId: row.id,
    aggregateVersion: Number(row.version),
    payload: { resourceId: row.id, resourceVersion: Number(row.version) },
    traceId: writer.traceId ?? crypto.randomUUID(),
    outboxDeliveryKey: `artifact:${row.id}:created`,
  });
  return contractSchemas.Artifact.parse({
    id: row.id,
    taskId: input.taskId,
    artifactType: input.artifactType,
    name: input.name,
    currentVersionId: null,
    createdAt,
    updatedAt: createdAt,
    version: Number(row.version),
    pinnedAt: null,
    pinnedBy: null,
  });
}

export async function publishTaskTextFile(
  writer: Writer,
  input: Readonly<{
    taskId: string;
    name: string;
    text: string;
    mediaType: string;
    metadata: Record<string, unknown>;
  }>,
): Promise<{ artifactId: string; versionId: string }> {
  const { transaction, organizationId } = writer;
  const artifact = await createTaskArtifact(writer, {
    taskId: input.taskId,
    artifactType: "attachment",
    name: input.name,
  });
  const found = await transaction.query<
    {
      application_id: string | null;
      repository_id: string | null;
      conversation_id: string | null;
      revision: number;
      version: number;
    }
  >(
    `select task.application_id, task.repository_id, task.conversation_id,
            artifact.revision, artifact.version
       from bakery.artifacts artifact
       join bakery.tasks task
         on task.organization_id = artifact.organization_id
        and task.id = artifact.task_id
      where artifact.organization_id = $1 and artifact.id = $2`,
    [organizationId, artifact.id],
  );
  const parent = found.rows[0]!;
  const content = new TextEncoder().encode(input.text);
  const committed = await commitArtifactVersion(transaction, {
    scope: {
      organizationId,
      taskId: input.taskId,
      applicationId: parent.application_id,
      repositoryId: parent.repository_id,
      conversationId: parent.conversation_id,
    },
    parent: {
      id: artifact.id,
      revision: Number(parent.revision),
      version: Number(parent.version),
      currentVersionId: null,
    },
    version: {
      parentVersionId: null,
      runStepId: null,
      authorId: writer.principalId,
      subjectHeadSha: null,
      subjectBaseSha: null,
      stepKey: null,
      metadata: input.metadata,
      content,
      sha256: await sha256Bytes(content),
      mediaType: input.mediaType,
    },
    promotion: { kind: "human" },
    traceId: writer.traceId ?? crypto.randomUUID(),
  });
  return { artifactId: artifact.id, versionId: String(committed.id) };
}

type UploadedVersionInput = z.infer<
  typeof contractSchemas.ArtifactVersionCreate
>;

export async function publishUploadedVersion(
  writer: Writer & {
    blobStore: OrganizationBlobStore | undefined;
    artifactId: string;
    expectedVersion: number;
    idempotencyKey: string;
  },
  input: UploadedVersionInput,
): Promise<Record<string, unknown>> {
  const { transaction, organizationId, principalId, blobStore } = writer;
  assertPerson(writer.actor);
  await assertNotQuiesced(transaction, "intake");
  assertStorableMetadata(input.metadata);
  const metadata = input.metadata as Record<string, unknown>;
  if (RECORDED_METADATA_KEYS.some((key) => Object.hasOwn(metadata, key))) {
    throw new StandardError({
      code: "UNPROCESSABLE",
      params: { field: "metadata", reason: "recorded_by_bakery" },
    });
  }
  const reach = readableTaskClause(writer.actor, 3);
  const found = await transaction.query<
    {
      task_id: string;
      application_id: string | null;
      repository_id: string | null;
      conversation_id: string | null;
      revision: number;
      version: number;
      current_version_id: string | null;
    }
  >(
    `select artifact.task_id, task.application_id, task.repository_id,
            task.conversation_id, artifact.revision, artifact.version,
            artifact.current_version_id
       from bakery.artifacts artifact
       join bakery.tasks task
         on task.organization_id = artifact.organization_id
        and task.id = artifact.task_id
      where artifact.organization_id = $1 and artifact.id = $2
        and task.archived_at is null and ${reach.sql}
        and not exists (
          select 1 from bakery.applications application
           where application.organization_id = task.organization_id
             and application.id = task.application_id
             and application.archived_at is not null
        )
        for update of artifact`,
    [organizationId, writer.artifactId, ...reach.values],
  );
  const parent = found.rows[0];
  if (!parent) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  if (Number(parent.version) !== writer.expectedVersion) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  const blob = await findOwnCompletedBlob(transaction, {
    organizationId,
    principalId,
    blobId: input.blobId,
  });
  if (!blob) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  const limits = await readStorageLimits(transaction, organizationId);
  if (Number(blob.size_bytes) > limits.maxFileBytes) {
    throw new StandardError({ code: "STORAGE_FILE_TOO_LARGE" });
  }
  const traceId = writer.traceId ?? crypto.randomUUID();
  const response = await withWholeFileSlot(async () => {
    const content = await readBlobBytes(blobStore, organizationId, {
      sha256: blob.sha256,
      size_bytes: Number(blob.size_bytes),
    });
    const media = classifyArtifactMedia({
      declaredType: input.contentType,
      content,
    });
    if (media === null) {
      throw new StandardError({
        code: "UNPROCESSABLE",
        params: { field: "contentType", reason: "content_does_not_match" },
      });
    }
    return await commitArtifactVersion(transaction, {
      scope: {
        organizationId,
        taskId: parent.task_id,
        applicationId: parent.application_id,
        repositoryId: parent.repository_id,
        conversationId: parent.conversation_id,
      },
      parent: {
        id: writer.artifactId,
        revision: Number(parent.revision),
        version: Number(parent.version),
        currentVersionId: parent.current_version_id,
      },
      version: {
        parentVersionId: parent.current_version_id === null
          ? null
          : `"${parent.current_version_id}"`,
        runStepId: null,
        authorId: principalId,
        subjectHeadSha: null,
        subjectBaseSha: null,
        stepKey: null,
        metadata,
        content,
        sha256: blob.sha256,
        mediaType: media.mediaType,
      },
      promotion: { kind: "human" },
      blobStore,
      traceId,
    });
  });
  await appendAudit(transaction, {
    organizationId,
    principalId,
    operation: "artifactVersions.create",
    resourceType: "artifact_version",
    resourceId: String(response.id),
    requestId: writer.requestId,
    traceId,
    details: {
      idempotencyKey: writer.idempotencyKey,
      blobId: blob.id,
      sha256: blob.sha256,
      canonicalSize: Number(blob.size_bytes),
    },
  });
  return response;
}

export async function uploadTaskAttachment(
  writer: Writer & {
    blobStore: OrganizationBlobStore | undefined;
    taskId: string;
    idempotencyKey: string;
    storeContent: (content: string, mediaType: string) => Promise<string>;
  },
  input: z.infer<typeof contractSchemas.TaskAttachmentUpload>,
): Promise<z.infer<typeof contractSchemas.TaskAttachment>> {
  const { content, blobId, name, mediaType } = input;
  if ((content === undefined) === (blobId === undefined)) {
    throw unprocessable(["content"], "one_of_content_or_blob_id");
  }
  const artifact = await createTaskArtifact(writer, {
    taskId: writer.taskId,
    artifactType: "attachment",
    name,
  });
  const version = contractSchemas.ArtifactVersionMetadata.parse(
    await publishUploadedVersion(
      {
        ...writer,
        artifactId: artifact.id,
        expectedVersion: artifact.version,
      },
      {
        contentType: mediaType,
        blobId: blobId ?? await writer.storeContent(content!, mediaType),
        metadata: {},
      },
    ),
  );
  return contractSchemas.TaskAttachment.parse({
    artifactId: artifact.id,
    versionId: version.id,
    name: artifact.name,
    mediaType: version.mediaType,
    sizeBytes: version.sizeBytes,
    sha256: version.sha256,
  });
}
