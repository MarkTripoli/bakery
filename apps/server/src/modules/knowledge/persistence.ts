import {
  assertArtifactWriteCapacity,
  readStorageCapacity,
} from "../../platform/storage-capacity.ts";
import {
  blobObjectKey,
  type OrganizationBlobStore,
} from "../catalog/storage-port.ts";
import { blobKeyLock } from "../../platform/blob-key-lock.ts";
import { assertStoredBytes } from "./stored-bytes.ts";
import { enqueueProbeSubject } from "./probe-runner.ts";
import {
  attemptVersionProvenance,
  type VersionProvenance,
} from "./version-provenance.ts";
import {
  publicationRetention,
  type PublicationSource,
  retentionExpiry,
} from "./retention/policy.ts";
import type { PgTransactionClient } from "@bakery/persistence";
import { appendDomainEvent } from "@bakery/persistence/event-audit";
import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import {
  gateArtifactPublication,
  resolveArtifactKindBinding,
} from "../artifact-kinds/publication-gate.ts";
import { assertDescriptionEvidence } from "../delivery/description-evidence-gate.ts";
import { declaredDocumentSlot } from "../artifact-kinds/step-document-kind.ts";
import { stepDocumentArtifact, unchangedStepVersion } from "./step-document.ts";
import {
  hasProbeBackedRules,
  withDocumentReadings,
} from "@bakery/contracts/artifact-kinds";
import { assertActiveLease, lockAttempt } from "../execution/events.ts";
import {
  assertAttemptMutationSession,
  iso,
  sha256Hex,
  type WorkerIdentity,
} from "../execution/shared.ts";
import {
  type ArtifactUpload,
  sha256Bytes,
  validateArtifactUpload,
} from "./bytes.ts";
import { assertParentVersion } from "./authority.ts";
import {
  projectArtifactEntry,
  stepPlaceOf,
  storageQueryOf,
} from "./storage-tree.ts";
import { DRAFT_SOURCE_METADATA_KEYS } from "./draft-source-metadata.ts";
import { reconcileCoordinationForCommittedOutput } from "../work/coordination-projection.ts";

function assertPublicationAuthority(
  identity: WorkerIdentity,
  attempt: Parameters<typeof assertActiveLease>[0],
  input: ArtifactUpload,
  tokenHash: string,
): void {
  assertAttemptMutationSession(
    identity.host,
    attempt,
    input.workerSessionId ?? undefined,
    input.workerSessionGeneration ?? undefined,
  );
  assertActiveLease(attempt, identity, tokenHash, input.fence);
}

function assertArtifactVersionResponse(
  response: Record<string, unknown>,
): void {
  const parsed = contractSchemas.ArtifactVersion.safeParse(response);
  if (!parsed.success) {
    throw new StandardError({ code: "INTERNAL", cause: parsed.error });
  }
}

export async function commitArtifactVersion(
  transaction: PgTransactionClient,
  args: {
    scope: {
      organizationId: string;
      taskId: string;
      applicationId: string | null;
      repositoryId: string | null;
      conversationId: string | null;
    };
    parent: {
      id: string;
      revision: number;
      version: number;
      currentVersionId: string | null;
    };
    version: {
      parentVersionId: string | null;
      runStepId: string | null;
      authorId: string;
      subjectHeadSha: string | null;
      subjectBaseSha: string | null;
      stepKey: string | null;
      metadata: Record<string, unknown>;
      content: Uint8Array;
      sha256: string;
      mediaType: string;
    };
    promotion:
      | {
        kind: "worker";
        attemptId: string;
        assertAuthority: () => Promise<void>;
      }
      | {
        kind: "execution-output";
        grantId: string;
        assertAuthority: () => Promise<void>;
      }
      | { kind: "human" }
      | { kind: "engine" };
    publicationSource?: PublicationSource;
    traceId?: string;
    documentKind?: string;
    /**
     * The agent step that produced the version (#448 S8a), read from the
     * attempt that is publishing it; absent or null for a person's version.
     */
    provenance?: VersionProvenance | null;
    /**
     * Where a new version's bytes go. Present, the version names a blob and
     * carries no inline content; absent, it stores its bytes inline exactly as
     * before.
     *
     * The two shapes are kept exclusive by the insert below, which sets exactly
     * one of the two columns, and by a test that reads the row back and counts
     * homes. There is no database constraint behind it: the PostgreSQL boundary
     * rail refuses CHECK constraints in new migrations, so the invariant is a
     * write-path rule. Do not go looking for a constraint - there is not one.
     */
    blobStore?: OrganizationBlobStore;
  },
): Promise<Record<string, unknown>> {
  const { scope, parent, version, promotion, traceId } = args;
  assertParentVersion(parent.currentVersionId, version.parentVersionId);
  assertArtifactWriteCapacity(await readStorageCapacity());
  const typeRow = await transaction.query<
    { artifact_type: string; name: string; kind_version_id: string | null }
  >(
    "select artifact_type, name, kind_version_id from bakery.artifacts where organization_id=$1 and id=$2 for update",
    [scope.organizationId, parent.id],
  );
  const retentionClass = publicationRetention(
    args.publicationSource ??
      (promotion.kind === "human" ? "import" : "worker"),
    typeRow.rows[0]?.artifact_type ?? "other",
  );
  const expiresAt = retentionExpiry(retentionClass, new Date());
  const runStepId = promotion.kind === "human" ? null : version.runStepId;
  if (promotion.kind === "execution-output") await promotion.assertAuthority();
  // The bytes are checked against the digest the version declares before
  // anything is written, using the same check the read side uses. A version row
  // is the server's claim about what its bytes are; writing that claim without
  // checking it would make the claim unfalsifiable.
  await assertStoredBytes(
    { size_bytes: version.content.byteLength, sha256: version.sha256 },
    version.content,
  );
  // A kind's rules run here, on the bytes about to be stored, before anything
  // is written. This is the door `validateArtifactKindDocument` was missing:
  // until it existed the rules were a tested function no publication reached.
  // A version whose key names no kind is not validated, because there is no
  // standard to hold it to; a bound one keeps the revision it was bound to.
  const binding = await resolveArtifactKindBinding(transaction, {
    organizationId: scope.organizationId,
    artifactType: args.documentKind ?? typeRow.rows[0]?.artifact_type ?? "",
    boundKindVersionId: typeRow.rows[0]?.kind_version_id ?? null,
  });
  // A kind with a rule only the probe can answer (O29) cannot judge the version
  // here: the non-probe rules still run below, the version is written staged,
  // and the probe runner promotes or refuses it when the probe answers.
  const staged = binding !== null && hasProbeBackedRules(binding.definition);
  if (binding !== null) {
    gateArtifactPublication(binding, {
      content: version.content,
      mediaType: version.mediaType,
      facts: version.metadata,
    });
    if (
      binding.definition.rules.some((rule) =>
        rule.type === "pullRequestEvidence"
      )
    ) {
      await assertDescriptionEvidence(transaction, {
        organizationId: scope.organizationId,
        runStepId: version.runStepId,
        kindKey: binding.kindKey,
        kindRevision: binding.revision,
        content: version.content,
      });
    }
    if (typeRow.rows[0]?.kind_version_id === null) {
      // First publication pins the revision this artifact's documents will be
      // judged by. A later republish resolves the same binding, so a kind's new
      // revision cannot retroactively change what an existing document must be.
      await transaction.query(
        "update bakery.artifacts set kind_version_id=$3 where organization_id=$1 and id=$2",
        [scope.organizationId, parent.id, binding.kindVersionId],
      );
    }
  }
  const metadata = withDocumentReadings(
    version.metadata,
    binding?.definition,
    version.content,
    version.mediaType,
  );
  let blobId: string | null = null;
  if (args.blobStore) {
    await args.blobStore.putIfAbsent(
      scope.organizationId,
      version.sha256,
      version.content,
    );
    const objectKey = blobObjectKey(scope.organizationId, version.sha256);
    await transaction.query(
      `select pg_advisory_xact_lock(hashtextextended($1, 0))`,
      [blobKeyLock(scope.organizationId, objectKey)],
    );
    if (
      await args.blobStore.stat(scope.organizationId, version.sha256) === null
    ) {
      throw new StandardError({
        code: "PRECONDITION_FAILED",
        params: { reason: "blob_bytes_missing" },
      });
    }
    const blob = await transaction.query<{ id: string }>(
      `insert into bakery.blobs
         (organization_id, sha256, size_bytes, media_type, created_by_id)
       values ($1, $2, $3, $4, $5)
       on conflict (organization_id, sha256) do update
         set sha256 = excluded.sha256
       returning id`,
      [
        scope.organizationId,
        version.sha256,
        version.content.byteLength,
        version.mediaType,
        version.authorId,
      ],
    );
    blobId = blob.rows[0].id;
  }
  const versionResult = await transaction.query<{
    id: string;
    created_at: Date | string;
  }>(
    `insert into bakery.artifact_versions (organization_id, artifact_id, task_id, run_step_id, revision, author_id, subject_revision, subject_base_revision, step_key, metadata, content, blob_id, sha256, size_bytes, media_type, retention_class, expires_at, run_id, attempt_id, agent_session_id, acting_for_principal_id, publication_status) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22) returning id, created_at`,
    [
      scope.organizationId,
      parent.id,
      scope.taskId,
      runStepId,
      parent.revision,
      version.authorId,
      version.subjectHeadSha,
      version.subjectBaseSha,
      version.stepKey,
      metadata,
      blobId === null ? version.content : null,
      blobId,
      version.sha256,
      version.content.byteLength,
      version.mediaType,
      retentionClass,
      expiresAt,
      args.provenance?.runId ?? null,
      args.provenance?.attemptId ?? null,
      args.provenance?.agentSessionId ?? null,
      args.provenance?.actingForPrincipalId ?? null,
      staged ? "staged" : "current",
    ],
  );
  const versionRow = versionResult.rows[0];
  // Queue the probe here, in the write's own transaction, so a version cannot
  // exist that nobody has asked about. Nothing is probed on this path: the probe
  // needs a sandbox, and a write must not wait for one. A blob-backed version is
  // asked about once however many versions share the bytes; an inline one -- a
  // server with no object store -- is keyed on its own version id, because those
  // bytes are its own.
  await enqueueProbeSubject(
    transaction,
    blobId === null
      ? {
        organizationId: scope.organizationId,
        artifactVersionId: versionRow.id,
      }
      : { organizationId: scope.organizationId, blobId },
    // A staged version cannot become current without an answer, so a subject the
    // runner had given up on is asked again rather than left staged for ever.
    { reopen: staged },
  );
  const createdAt = iso(versionRow.created_at);
  const response = {
    id: versionRow.id,
    retentionClass,
    expiresAt: expiresAt.toISOString(),
    purgedAt: null,
    artifactId: parent.id,
    revision: parent.revision,
    runStepId,
    authorId: version.authorId,
    mediaType: version.mediaType,
    sizeBytes: version.content.byteLength,
    sha256: version.sha256,
    subjectHeadSha: version.subjectHeadSha ?? null,
    subjectBaseSha: version.subjectBaseSha ?? null,
    metadata,
    createdAt,
    updatedAt: createdAt,
    version: 1,
    publicationStatus: staged ? "staged" : "current",
    refusedKindVersionId: null,
    refusedRuleType: null,
    refusedReason: null,
  };
  assertArtifactVersionResponse(response);
  const resourceVersion = parent.version + 1;
  await appendDomainEvent(transaction, {
    organizationId: scope.organizationId,
    applicationId: scope.applicationId,
    repositoryId: scope.repositoryId,
    taskId: scope.taskId,
    conversationId: scope.conversationId,
    eventType: "artifact.version_created",
    aggregateId: parent.id,
    aggregateVersion: resourceVersion,
    payload: {
      resourceId: parent.id,
      resourceVersion,
    },
    traceId: traceId ?? crypto.randomUUID(),
    outboxDeliveryKey: `artifact:${versionRow.id}`,
  });
  if (promotion.kind === "worker") {
    await promotion.assertAuthority();
  }
  const promoted = promotion.kind === "worker"
    ? await transaction.query(
      `update bakery.artifacts set current_version_id=(case when $6::boolean then current_version_id else $1::uuid end), revision=revision+1, updated_at=now(), version=version+1 where organization_id=$2 and id=$3 and current_version_id is not distinct from $4 and exists (select 1 from bakery.job_attempts where organization_id=$2 and id=$5 and lease_expires_at > clock_timestamp())`,
      [
        versionRow.id,
        scope.organizationId,
        parent.id,
        parent.currentVersionId,
        promotion.attemptId,
        staged,
      ],
    )
    : promotion.kind === "execution-output"
    ? await transaction.query(
      `update bakery.artifacts set current_version_id=(case when $6::boolean then current_version_id else $1::uuid end), revision=revision+1, updated_at=now(), version=version+1 where organization_id=$2 and id=$3 and current_version_id is not distinct from $4 and exists (select 1 from bakery.session_output_finalizations where organization_id=$2 and id=$5 and state in ('pending','retryable'))`,
      [
        versionRow.id,
        scope.organizationId,
        parent.id,
        parent.currentVersionId,
        promotion.grantId,
        staged,
      ],
    )
    : await transaction.query(
      `update bakery.artifacts set current_version_id=(case when $5::boolean then current_version_id else $1::uuid end), revision=revision+1, updated_at=now(), version=version+1 where organization_id=$2 and id=$3 and current_version_id is not distinct from $4`,
      [
        versionRow.id,
        scope.organizationId,
        parent.id,
        parent.currentVersionId,
        staged,
      ],
    );
  if (promoted.rowCount !== 1) {
    if (promotion.kind === "worker" || promotion.kind === "execution-output") {
      await promotion.assertAuthority();
    }
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  // A staged version is not current yet: the probe runner reconciles when it
  // promotes it.
  if (staged) return response;
  // A new committed version can make a dependant lane's consumed input stale;
  // keep the coordination plan projection current in the same transaction.
  await reconcileCoordinationForCommittedOutput(transaction, {
    organizationId: scope.organizationId,
    taskId: scope.taskId,
    artifactName: typeRow.rows[0]?.name ?? "",
    artifactType: typeRow.rows[0]?.artifact_type ?? "other",
    traceId: traceId ?? crypto.randomUUID(),
  });
  return response;
}

async function recordPublication(
  transaction: PgTransactionClient,
  input: Readonly<{
    organizationId: string;
    attemptId: string;
    workerHostId: string;
    idempotencyKey: string;
    requestDigest: string;
    response: Record<string, unknown>;
  }>,
): Promise<void> {
  await transaction.query(
    `insert into bakery.artifact_publication_replays (organization_id,attempt_id,worker_host_id,idempotency_key,request_digest,response) values ($1,$2,$3,$4,$5,$6)`,
    [
      input.organizationId,
      input.attemptId,
      input.workerHostId,
      input.idempotencyKey,
      input.requestDigest,
      input.response,
    ],
  );
}

export async function publishArtifact(
  transaction: PgTransactionClient,
  identity: WorkerIdentity,
  attemptId: string,
  input: ArtifactUpload,
  requestDigest: string,
  traceId?: string,
): Promise<{ response: Record<string, unknown>; replayed: boolean }> {
  const attempt = await lockAttempt(transaction, identity, attemptId);
  const tokenHash = await sha256Hex(input.leaseToken);
  // Check the durable replay before lease status so an exact retry returns
  // its committed receipt after an otherwise stale lease. Exact retries are
  // intentionally replayable across worker sessions because the durable key
  // and request digest bind the original publication, not session identity.
  const existing = await transaction.query<
    { response: Record<string, unknown>; request_digest: string }
  >(
    `select response, request_digest from bakery.artifact_publication_replays where organization_id=$1 and attempt_id=$2 and worker_host_id=$3 and idempotency_key=$4 for update`,
    [
      attempt.organization_id,
      attemptId,
      identity.host.id,
      input.idempotencyKey,
    ],
  );
  if (existing.rows.length) {
    if (existing.rows[0].request_digest !== requestDigest) {
      throw new StandardError({ code: "IDEMPOTENCY_PAYLOAD_MISMATCH" });
    }
    const response = existing.rows[0].response;
    assertArtifactVersionResponse(response);
    return { response, replayed: true };
  }
  if (
    input.metadata !== null &&
    typeof input.metadata === "object" &&
    !Array.isArray(input.metadata) &&
    (
      Object.hasOwn(input.metadata, "sourceRepositoryId") ||
      Object.hasOwn(input.metadata, "path") ||
      Object.hasOwn(input.metadata, "commitSha") ||
      // Draft provenance is server-derived by draft publication only.
      DRAFT_SOURCE_METADATA_KEYS.some((key) =>
        Object.hasOwn(input.metadata as object, key)
      )
    )
  ) {
    throw new StandardError({ code: "UNPROCESSABLE" });
  }
  validateArtifactUpload(input);
  assertPublicationAuthority(identity, attempt, input, tokenHash);
  const job = await transaction.query<
    {
      organization_id: string;
      run_step_id: string;
      task_id: string;
      application_id: string;
      repository_id: string | null;
      conversation_id: string | null;
    }
  >(
    `select j.organization_id, j.run_step_id, wr.task_id,
            t.application_id, t.repository_id, t.conversation_id
       from bakery.jobs j
       join bakery.run_steps rs
         on rs.organization_id=j.organization_id and rs.id=j.run_step_id
       join bakery.workflow_runs wr
         on wr.organization_id=rs.organization_id and wr.id=rs.run_id
       join bakery.tasks t
         on t.organization_id=wr.organization_id and t.id=wr.task_id
      where j.organization_id=$1 and j.id=$2`,
    [attempt.organization_id, attempt.job_id],
  );
  if (job.rows.length !== 1) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  const scope = job.rows[0];
  if (input.runStepId && input.runStepId !== scope.run_step_id) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  const digest = input.contentSha256 ?? await sha256Bytes(input.content);
  const slot = input.artifactType === "other"
    ? await declaredDocumentSlot(
      transaction,
      scope.organization_id,
      scope.run_step_id,
    )
    : undefined;
  const parent = slot === undefined
    ? (await transaction.query<
      {
        id: string;
        revision: number;
        version: number;
        current_version_id: string | null;
      }
    >(
      `insert into bakery.artifacts (organization_id, task_id, artifact_type, name) values ($1,$2,$3,$4) on conflict (organization_id, task_id, artifact_type, name) do update set updated_at=now() returning id, revision, version, current_version_id`,
      [scope.organization_id, scope.task_id, input.artifactType, input.name],
    )).rows[0]
    : await stepDocumentArtifact(transaction, {
      organizationId: scope.organization_id,
      taskId: scope.task_id,
      runStepId: scope.run_step_id,
      slot,
    });
  if (
    !Number.isSafeInteger(parent.revision) || parent.revision < 1 ||
    !Number.isSafeInteger(parent.version) || parent.version < 1
  ) {
    throw new StandardError({ code: "INTERNAL" });
  }
  if (slot !== undefined && parent.current_version_id !== null) {
    const unchanged = await unchangedStepVersion(transaction, {
      organizationId: scope.organization_id,
      runStepId: scope.run_step_id,
      currentVersionId: parent.current_version_id,
      sha256: digest,
      mediaType: input.contentType,
    });
    if (unchanged !== undefined) {
      assertArtifactVersionResponse(unchanged);
      await recordPublication(transaction, {
        organizationId: scope.organization_id,
        attemptId,
        workerHostId: identity.host.id,
        idempotencyKey: input.idempotencyKey,
        requestDigest,
        response: unchanged,
      });
      return { response: unchanged, replayed: false };
    }
  }
  const parentVersionId = input.parentVersionId ??
    (slot === undefined || parent.current_version_id === null
      ? undefined
      : `"${parent.current_version_id}"`);
  assertParentVersion(parent.current_version_id, parentVersionId);
  await projectArtifactEntry(storageQueryOf(transaction), {
    organizationId: scope.organization_id,
    artifactId: parent.id,
    producedBy: slot === undefined
      ? await stepPlaceOf(storageQueryOf(transaction), {
        organizationId: scope.organization_id,
        runStepId: scope.run_step_id,
      })
      : undefined,
  });
  const response = await commitArtifactVersion(transaction, {
    scope: {
      organizationId: scope.organization_id,
      taskId: scope.task_id,
      applicationId: scope.application_id,
      repositoryId: scope.repository_id,
      conversationId: scope.conversation_id,
    },
    parent: {
      id: parent.id,
      revision: parent.revision,
      version: parent.version,
      currentVersionId: parent.current_version_id,
    },
    version: {
      parentVersionId: parentVersionId ?? null,
      runStepId: input.runStepId ?? scope.run_step_id,
      authorId: identity.host.principal_id,
      subjectHeadSha: input.subjectHeadSha ?? null,
      subjectBaseSha: input.subjectBaseSha ?? null,
      stepKey: input.stepKey ?? null,
      metadata: input.metadata as Record<string, unknown>,
      content: input.content,
      sha256: digest,
      mediaType: input.contentType,
    },
    promotion: {
      kind: "worker",
      attemptId,
      assertAuthority: async () => {
        const refreshedAttempt = await lockAttempt(
          transaction,
          identity,
          attemptId,
        );
        assertPublicationAuthority(
          identity,
          refreshedAttempt,
          input,
          tokenHash,
        );
      },
    },
    traceId,
    documentKind: slot?.kind,
    provenance: await attemptVersionProvenance(
      transaction,
      scope.organization_id,
      attemptId,
    ),
  });
  await recordPublication(transaction, {
    organizationId: scope.organization_id,
    attemptId,
    workerHostId: identity.host.id,
    idempotencyKey: input.idempotencyKey,
    requestDigest,
    response,
  });
  return { response, replayed: false };
}
