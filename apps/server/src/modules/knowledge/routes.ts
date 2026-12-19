import type { Context } from "hono";
import { contractSchemas } from "@bakery/contracts/contracts";
import { problemResponse, StandardError } from "@bakery/contracts/http";
import {
  appendAudit,
  DOCUMENT_REFUSED_AUDIT_OPERATION,
} from "@bakery/persistence";
import { jsonResponse } from "../execution/http.ts";
import { readArtifactUpload } from "./bytes.ts";
import { publishArtifact } from "./persistence.ts";
import {
  BASE_WORKER_PROTOCOL_VERSION,
  type ExecutionRouteOptions,
  parseWorkerProtocolVersion,
  readAttemptId,
  requestDigest,
  requestMetadata,
  sha256Hex,
  withWorkerProtocolHeader,
  WORKER_PROTOCOL_VERSION,
  workerTransaction,
} from "../execution/shared.ts";

function kindRuleRefusal(error: unknown): string | undefined {
  if (
    !(error instanceof StandardError) ||
    error.params?.reason !== "kind_rule_refused"
  ) return undefined;
  const issues = error.params.issues;
  const first: unknown = Array.isArray(issues) ? issues[0] : undefined;
  const message = first !== null && typeof first === "object"
    ? (first as { message?: unknown }).message
    : undefined;
  return typeof message === "string" ? message : undefined;
}

async function recordRefusedDocument(
  context: Context,
  options: ExecutionRouteOptions,
  attemptId: string,
  refusal: string,
): Promise<void> {
  const metadata = requestMetadata(context);
  await workerTransaction(
    options.database,
    context.req.raw.headers,
    async (transaction, identity) => {
      const attempt = await transaction.query<
        { organizationId: string; jobId: string }
      >(
        `select organization_id as "organizationId", job_id as "jobId"
           from bakery.job_attempts
          where id = $1 and worker_host_id = $2`,
        [attemptId, identity.host.id],
      );
      const row = attempt.rows[0];
      if (row === undefined) return;
      await appendAudit(transaction, {
        organizationId: row.organizationId,
        principalId: identity.host.principal_id,
        operation: DOCUMENT_REFUSED_AUDIT_OPERATION,
        resourceType: "job_attempt",
        resourceId: attemptId,
        outcome: "denied",
        requestId: metadata.requestId,
        traceId: metadata.traceId,
        details: { jobId: row.jobId, refusal },
      });
    },
  );
}

export async function artifact(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  let protocolVersion = BASE_WORKER_PROTOCOL_VERSION;
  let attemptId: string | undefined;
  try {
    protocolVersion = parseWorkerProtocolVersion(context.req.raw.headers);
    attemptId = readAttemptId(context);
    const publishingAttemptId = attemptId;
    await workerTransaction(
      options.database,
      context.req.raw.headers,
      () => Promise.resolve(undefined),
    );
    const upload = await readArtifactUpload(context.req.raw);
    const digest = await requestDigest({
      idempotencyKey: upload.idempotencyKey,
      leaseTokenHash: await sha256Hex(upload.leaseToken),
      fence: upload.fence,
      artifactType: upload.artifactType,
      name: upload.name,
      contentType: upload.contentType,
      contentDigest: upload.contentDigest ?? null,
      contentSha256: upload.contentSha256 ?? null,
      runStepId: upload.runStepId ?? null,
      subjectHeadSha: upload.subjectHeadSha ?? null,
      subjectBaseSha: upload.subjectBaseSha ?? null,
      stepKey: upload.stepKey ?? null,
      parentVersionId: upload.parentVersionId ?? null,
      metadata: upload.metadata,
    });
    const result = await workerTransaction(
      options.database,
      context.req.raw.headers,
      (transaction, identity) =>
        publishArtifact(
          transaction,
          identity,
          publishingAttemptId,
          upload,
          digest,
          requestMetadata(context).traceId,
        ),
    );
    const parsed = contractSchemas.ArtifactVersion.safeParse(result.response);
    if (!parsed.success) {
      throw new StandardError({ code: "INTERNAL", cause: parsed.error });
    }
    return withWorkerProtocolHeader(
      jsonResponse(parsed.data, 201, result.replayed),
      protocolVersion,
    );
  } catch (error) {
    const refusal = kindRuleRefusal(error);
    if (refusal !== undefined && attemptId !== undefined) {
      await recordRefusedDocument(context, options, attemptId, refusal);
    }
    const response = problemResponse(context, error, {
      publicBaseUrl: options.publicBaseUrl,
    });
    const advertisedVersion = error instanceof StandardError &&
        error.code === "WORKER_PROTOCOL_UNSUPPORTED"
      ? WORKER_PROTOCOL_VERSION
      : protocolVersion;
    return withWorkerProtocolHeader(response, advertisedVersion);
  }
}
