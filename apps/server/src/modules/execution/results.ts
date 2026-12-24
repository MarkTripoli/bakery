import { type Context } from "hono";
import {
  contractSchemas,
  workerActionOutputSchema,
} from "@bakery/contracts/contracts";
import { RepositoryInspectionReportSchema } from "@bakery/contracts/repository-inspection";
import { finalizeOrDenyQualityCheck } from "../delivery/finalize-quality-check.ts";
import {
  finalizeEvaluationAttempt,
  isEvaluationAction,
} from "../evaluations/finalize-attempt.ts";
import {
  finalizeOrDenyReview,
  recordCandidateVerdict,
  recordReviewJobFailure,
} from "../delivery/finalize-review.ts";
import { publishInspection } from "../projects/inspection-publication.ts";
import { jsonResponse, parseContract } from "./http.ts";
import { problemResponse, StandardError } from "@bakery/contracts/http";
import { refuseFields, schemaIssues } from "../../platform/refusal.ts";
import {
  assertActiveLease,
  compareExistingEvent,
  loadExistingEvent,
  lockAttempt,
  throwAttemptMutationAuthorityError,
  validateWorkerReferences,
} from "./events.ts";
import {
  assertAttemptMutationSession,
  assertCurrentWorkerSession,
  assertWorkerMutationSessionShape,
  canonicalJson,
  type ExecutionRouteOptions,
  iso,
  jsonValue,
  parseIdempotencyKey,
  readAttemptId,
  requestMetadata,
  sha256Hex,
  workerIdempotencyUuid,
  workerTransaction,
} from "./shared.ts";
import {
  closeStoppedActionHold,
  isModelAction,
  type ParsedUsageReceipt,
  recordUnreservedUsage,
  settleWorkflowAction,
  type UsageAuthority,
} from "../work/budget.ts";
import {
  emitAttemptEvent,
  EXECUTION_TELEMETRY_EVENTS,
  type JobOutcome,
  usageAttributes,
} from "./telemetry.ts";
import { closeWorkerStep } from "./step-finalize.ts";

import { appendAudit } from "@bakery/persistence/event-audit";
import { createResultsRepository } from "@bakery/persistence/results";
import {
  finishPreviewStart,
  PREVIEW_RUN_ACTION,
  releaseCoordinatorJobReservation,
} from "@bakery/persistence";
import { COORDINATOR_TURN_ACTION } from "@bakery/contracts/coordinator-turn";
import {
  carryDocumentRefusalIntoRetry,
  recordedDocumentRefusal,
  forceCloseOutputBinding,
  loadFinalizationGrant,
  recordFinalizationFailure,
  isBusyFault,
  isDocumentRefusal,
  isPlacementFault,
  isStreamFault,
  requeueRetryableAttemptFailure,
  withPgTransaction,
} from "@bakery/persistence";
import { finalizeOutputTranscript } from "./output-transcript.ts";
import { withServerWrittenDocument } from "./step-record.ts";
import {
  classifyAttemptFault,
  recordAttemptRouteEvidence,
} from "./attempt-route-evidence.ts";
import {
  type ModelFallbackRequest,
  switchBlockedQueuedJobs,
  switchToFallbackModel,
} from "./model-fallback.ts";
import type { PgTransactionClient } from "../../platform/database.ts";
import { applyAccountSwitchingRules } from "./account-switch.ts";
import { markHarnessSignedOutOnLoginExpiry } from "./attempt-sign-in-expiry.ts";

export async function renewLease(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const attemptId = readAttemptId(context);
  const input = await parseContract(context, contractSchemas.LeaseRenewal);
  const idempotencyKey = parseIdempotencyKey(
    context.req.header("Idempotency-Key"),
  );
  const leaseTokenHash = await sha256Hex(input.leaseToken);
  const requestDigest = await sha256Hex(canonicalJson({
    attemptId,
    fence: input.fence,
    leaseSeconds: input.leaseSeconds,
    leaseTokenHash,
  }));
  let renewalOrganizationId = "";
  const result = await workerTransaction(
    options.database,
    context.req.raw.headers,
    async (transaction, identity) => {
      renewalOrganizationId = identity.host.organization_id;
      assertWorkerMutationSessionShape(
        identity.host,
        input.workerSessionId,
        input.workerSessionGeneration,
      );
      const repository = createResultsRepository(transaction);
      const renewalOptions = {
        organizationId: identity.host.organization_id,
        attemptId,
        workerHostId: identity.host.id,
        idempotencyKey,
      };
      await repository.lockRenewal(renewalOptions);
      const replay = await repository.loadRenewalReplay(renewalOptions);
      const replayResponse = (row: {
        requestDigest: string;
        response: unknown;
      }) => {
        if (row.requestDigest !== requestDigest) {
          throw new StandardError({ code: "IDEMPOTENCY_PAYLOAD_MISMATCH" });
        }
        return {
          response: contractSchemas.LeaseState.parse(
            jsonValue(row.response, {}),
          ),
          replayed: true,
        };
      };
      const attempt = await lockAttempt(transaction, identity, attemptId);
      if (replay) {
        assertCurrentWorkerSession(
          identity.host,
          input.workerSessionId,
          input.workerSessionGeneration,
        );
        assertAttemptMutationSession(
          identity.host,
          attempt,
          input.workerSessionId,
          input.workerSessionGeneration,
        );
        return replayResponse(replay);
      }
      assertAttemptMutationSession(
        identity.host,
        attempt,
        input.workerSessionId,
        input.workerSessionGeneration,
      );
      assertActiveLease(
        attempt,
        identity,
        leaseTokenHash,
        input.fence,
      );
      const renewed = await repository.renewLease({
        organizationId: identity.host.organization_id,
        attemptId: attempt.id,
        workerHostId: identity.host.id,
        leaseTokenHash,
        fence: input.fence,
        leaseSeconds: input.leaseSeconds,
      });
      if (!renewed) {
        await throwAttemptMutationAuthorityError(
          transaction,
          identity,
          attempt.id,
          leaseTokenHash,
          input.fence,
        );
        throw new Error("LEASE_RENEWAL_FAILED");
      }
      const response = contractSchemas.LeaseState.parse({
        attemptId: attempt.id,
        fence: BigInt(attempt.fence).toString(),
        leaseExpiresAt: iso(renewed.leaseExpiresAt),
        status: "active",
        leaseDurationSeconds: input.leaseSeconds,
        serverTime: iso(renewed.serverTime),
      });
      await repository.saveRenewalReplay({
        organizationId: identity.host.organization_id,
        attemptId: attempt.id,
        workerHostId: identity.host.id,
        idempotencyKey,
        requestDigest,
        response,
      });
      return { response, replayed: false };
    },
  );
  // The renewal has committed. A replay renewed nothing, so it says nothing.
  if (!result.replayed) {
    await emitAttemptEvent(
      options.database,
      options.telemetry,
      renewalOrganizationId,
      attemptId,
      EXECUTION_TELEMETRY_EVENTS.leaseRenewed,
      { "bakery.attempt.id": attemptId },
    );
  }
  return jsonResponse(result.response, 200, result.replayed);
}

async function fallBackOnQuotaStop(
  transaction: PgTransactionClient,
  failed: Omit<ModelFallbackRequest, "onlyIfBlocked" | "announceRun">,
): Promise<boolean> {
  const switched = await switchToFallbackModel(transaction, {
    ...failed,
    onlyIfBlocked: false,
    announceRun: true,
  });
  await switchBlockedQueuedJobs(transaction, failed);
  return switched;
}

/**
 * One coordinator turn is one model run: a worker fault is never retried, so
 * it is recorded non-retryable whatever the worker reported.
 */
function nonRetryableFault(fault: unknown): unknown {
  if (!fault || typeof fault !== "object" || Array.isArray(fault)) return fault;
  const { retryAfterSeconds: _after, ...rest } = fault as Record<
    string,
    unknown
  >;
  return { ...rest, retryable: false };
}

function resultEventType(status: "completed" | "failed" | "canceled"): string {
  return status === "completed"
    ? "job.succeeded"
    : status === "failed"
    ? "job.failed"
    : "job.cancelled";
}

export async function resultRoute(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const attemptId = readAttemptId(context);
  const resultInput = await parseContract(
    context,
    contractSchemas.WorkerResult,
  );
  const resultPayload = resultInput.status === "completed"
    ? resultInput.result
    : undefined;
  const faultPayload = resultInput.status === "failed"
    ? resultInput.fault
    : undefined;
  const cancellationPayload = resultInput.status === "canceled"
    ? resultInput.cancellation
    : undefined;
  const idempotencyKey = workerIdempotencyUuid(
    context.req.header("Idempotency-Key"),
  );
  const metadata = requestMetadata(context);
  let resultOrganizationId = "";
  // Set when the transaction settled usage, read only after it has committed. The
  // callback runs once per request and a denied inspection result returns before
  // the emit, so nothing that rolled back can reach it.
  let usageSettled = false;
  const result = await workerTransaction(
    options.database,
    context.req.raw.headers,
    async (transaction, identity) => {
      resultOrganizationId = identity.host.organization_id;
      const inspectionJob = await transaction.query<{ action: string }>(
        `select j.action from bakery.jobs j
           join bakery.job_attempts a on a.organization_id = j.organization_id and a.job_id = j.id
          where a.organization_id = $1 and a.id = $2`,
        [identity.host.organization_id, attemptId],
      );
      const isInspection =
        inspectionJob.rows[0]?.action === "repository.inspect" ||
        RepositoryInspectionReportSchema.safeParse(resultPayload).success;
      if (isInspection) await transaction.query("savepoint inspection_result");
      let stepResult = resultInput as unknown as Record<string, unknown>;
      try {
        const repository = createResultsRepository(transaction);
        assertWorkerMutationSessionShape(
          identity.host,
          resultInput.workerSessionId,
          resultInput.workerSessionGeneration,
        );
        const attempt = await lockAttempt(transaction, identity, attemptId);
        const eventType = resultEventType(resultInput.status);
        const leaseTokenHash = await sha256Hex(resultInput.leaseToken);
        const digest = await sha256Hex(canonicalJson({
          fence: resultInput.fence,
          leaseTokenHash,
          localSeq: resultInput.localSeq,
          status: resultInput.status,
          usage: resultInput.usage ?? null,
          result: resultPayload ?? null,
          fault: faultPayload ?? null,
          cancellation: cancellationPayload ?? null,
        }));
        const existing = await loadExistingEvent(
          transaction,
          identity.host.organization_id,
          attemptId,
          resultInput.localSeq,
        );
        if (existing) {
          if (isInspection) {
            assertAttemptMutationSession(
              identity.host,
              attempt,
              resultInput.workerSessionId,
              resultInput.workerSessionGeneration,
            );
            if (
              !resultInput.workerSessionId ||
              !resultInput.workerSessionGeneration ||
              attempt.lease_token_hash !== leaseTokenHash ||
              BigInt(attempt.fence) !== BigInt(resultInput.fence) ||
              BigInt(attempt.job_current_fence) !== BigInt(resultInput.fence)
            ) {
              throw new StandardError({ code: "LEASE_FENCED" });
            }
          }
          const ack = compareExistingEvent(
            existing,
            idempotencyKey,
            eventType,
            digest,
          );
          return { ack, replayed: true };
        }
        assertAttemptMutationSession(
          identity.host,
          attempt,
          resultInput.workerSessionId,
          resultInput.workerSessionGeneration,
        );
        if (
          attempt.status === "canceled" && resultInput.status === "completed"
        ) {
          const auditRowCount = await appendAudit(transaction, {
            organizationId: attempt.organization_id,
            principalId: identity.host.principal_id,
            operation: "workers.result",
            resourceType: "job_attempt",
            resourceId: attempt.id,
            requestId: metadata.requestId,
            traceId: metadata.traceId,
            outcome: "denied",
            details: {
              requested: "completed",
              observed: "canceled",
              code: "ALREADY_TERMINAL",
              httpStatus: 409,
            },
          });
          if (auditRowCount !== 1) {
            throw new Error("WORKER_RESULT_DENIAL_AUDIT_INSERT_FAILED");
          }
          return { denied: new StandardError({ code: "ALREADY_TERMINAL" }) };
        }
        if (["completed", "failed", "canceled"].includes(attempt.status)) {
          throw new StandardError({ code: "ALREADY_TERMINAL" });
        }
        if (
          isInspection &&
          (!resultInput.workerSessionId || !resultInput.workerSessionGeneration)
        ) {
          throw new StandardError({ code: "MALFORMED_REQUEST" });
        }
        assertActiveLease(
          attempt,
          identity,
          leaseTokenHash,
          resultInput.fence,
        );
        if (
          BigInt(resultInput.localSeq) !== BigInt(attempt.last_event_seq) + 1n
        ) {
          throw new StandardError({
            code: "EXPECTED_SEQUENCE",
            params: {
              expectedLocalSeq: (BigInt(attempt.last_event_seq) + 1n)
                .toString(),
              ackedLocalSeq: BigInt(attempt.last_event_seq).toString(),
            },
          });
        }
        const jobRow = await repository.loadResultJob(
          identity.host.organization_id,
          attempt.job_id,
        );
        if (!jobRow) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
        if (BigInt(jobRow.currentFence) !== BigInt(resultInput.fence)) {
          throw new StandardError({ code: "LEASE_FENCED" });
        }
        if (["completed", "failed", "canceled"].includes(jobRow.status)) {
          throw new StandardError({ code: "ALREADY_TERMINAL" });
        }
        if (jobRow.cancelRequestedAt && resultInput.status !== "canceled") {
          throw new StandardError({ code: "CANCEL_REQUESTED" });
        }
        if (resultInput.status === "completed") {
          if (jobRow.action === "repository.inspect") {
            await publishInspection(
              transaction,
              attempt,
              identity,
              resultPayload,
              metadata,
            );
          } else {
            const outputSchema = workerActionOutputSchema(jobRow.action);
            // An evaluation report that does not match its contract is still
            // recorded, as unscored with the reason, so a bad scorer shows up
            // in the batch instead of retrying until the attempt is lost.
            if (isEvaluationAction(jobRow.action)) {
              await finalizeEvaluationAttempt(transaction, {
                organizationId: attempt.organization_id,
                attemptId: attempt.id,
                jobId: attempt.job_id,
                action: jobRow.action,
                resultPayload,
              });
            } else {
              const parsed = outputSchema.safeParse(resultPayload);
              if (!parsed.success) {
                refuseFields(schemaIssues(parsed.error, ["result"]));
              }
            }
            // A check report is a claim until the server has recomputed every
            // identity and the verdict from its own pins. The rows it writes
            // are what validateWorkerReferences resolves below. A refused
            // report is returned, not thrown, so the denied audit entry that
            // names the failed comparison commits with the 422.
            if (jobRow.action === "quality.check") {
              const denial = await finalizeOrDenyQualityCheck(transaction, {
                attempt,
                identity,
                jobId: attempt.job_id,
                resultPayload,
                metadata,
              });
              if (denial) return { denied: denial };
            }
            // A review report is a claim too: the server verifies it against
            // its own pins, records the cycle and takes the delivery decision
            // here, so the rows a repair appends are in place before
            // finalizeRunStep rolls the run up. A refused report is returned,
            // not thrown, so its denied audit entry commits with the 422.
            let ruling: object | null = null;
            if (jobRow.action === "review.independent") {
              const reviewed = await finalizeOrDenyReview(transaction, {
                attempt,
                identity,
                jobId: attempt.job_id,
                resultPayload,
                metadata,
              });
              if (reviewed.denied) return { denied: reviewed.denied };
              ruling = reviewed.ruling;
            }
            const written = await withServerWrittenDocument(transaction, {
              attempt,
              identity,
              action: jobRow.action,
              resultPayload,
              tokenHash: leaseTokenHash,
              fence: resultInput.fence,
            });
            stepResult = {
              ...stepResult,
              result: ruling === null
                ? written
                : { ...written as object, decision: ruling },
            };
          }
        }
        const eventId = idempotencyKey;
        const ack = contractSchemas.WorkerAck.parse({
          eventId,
          status: "applied",
          lastEventSeq: resultInput.localSeq,
        });
        const coordinatorJob = jobRow.action === COORDINATOR_TURN_ACTION;
        const quotaStop = resultInput.status === "failed" &&
          classifyAttemptFault(faultPayload)?.reason === "quota_exhausted";
        const heldQuotaStop = quotaStop && !coordinatorJob && jobRow.runId &&
            jobRow.runStepId && jobRow.installationReservationId
          ? {
            organizationId: attempt.organization_id,
            runId: jobRow.runId,
            runStepId: jobRow.runStepId,
            attemptId: attempt.id,
            installationReservationId: jobRow.installationReservationId,
          }
          : null;
        let quotaUsage:
          | (UsageAuthority & { receipt: ParsedUsageReceipt })
          | undefined;
        if (resultInput.usage) {
          if (coordinatorJob) {
            throw new StandardError({
              code: "STATE_CONFLICT",
              params: { reason: "coordinator_usage_not_accepted" },
            });
          }
          if (
            !jobRow.runId ||
            !jobRow.runStepId ||
            (!jobRow.installationReservationId &&
              !isModelAction(jobRow.action))
          ) {
            throw new StandardError({ code: "STATE_CONFLICT" });
          }
          if (
            !resultInput.workerSessionId ||
            !resultInput.workerSessionGeneration
          ) {
            throw new StandardError({ code: "MALFORMED_REQUEST" });
          }
          const authority = {
            organizationId: attempt.organization_id,
            runId: jobRow.runId,
            runStepId: jobRow.runStepId,
            attemptId: attempt.id,
            workerHostId: identity.host.id,
            workerSessionId: resultInput.workerSessionId,
            workerSessionGeneration: resultInput.workerSessionGeneration,
            fence: resultInput.fence,
            resultEventId: eventId,
            receipt: resultInput.usage,
          };
          if (heldQuotaStop !== null) {
            quotaUsage = authority;
          } else if (jobRow.installationReservationId) {
            await settleWorkflowAction(transaction, {
              ...authority,
              installationReservationId: jobRow.installationReservationId,
            });
            usageSettled = true;
          } else {
            await recordUnreservedUsage(transaction, {
              ...authority,
              billing: jobRow.billing,
            });
          }
        }
        const payload = {
          localSeq: resultInput.localSeq,
          status: resultInput.status,
          ...(resultPayload === undefined ? {} : { result: resultPayload }),
          ...(faultPayload === undefined ? {} : {
            fault: coordinatorJob
              ? nonRetryableFault(faultPayload)
              : faultPayload,
          }),
          ...(cancellationPayload === undefined
            ? {}
            : { cancellation: cancellationPayload }),
        };
        await validateWorkerReferences(
          transaction,
          attempt,
          eventType,
          payload,
        );
        await repository.appendResultEvent({
          organizationId: attempt.organization_id,
          attemptId: attempt.id,
          localSeq: resultInput.localSeq,
          eventId,
          eventType,
          payload,
          payloadDigest: digest,
          savedAck: ack,
        });
        const attemptStatus = resultInput.status === "completed"
          ? "completed"
          : resultInput.status === "failed"
          ? "failed"
          : "canceled";
        const closeAttemptOutput = () =>
          forceCloseOutputBinding(transaction, {
            organizationId: attempt.organization_id,
            attemptId: attempt.id,
            jobId: attempt.job_id,
            workerHostId: attempt.worker_host_id,
            workerSessionId: attempt.worker_session_id,
            workerSessionGeneration: String(attempt.worker_session_generation),
            fence: String(attempt.fence),
          });
        const mayRequeue = resultInput.status === "failed" &&
          (faultPayload?.retryable === true ||
            isStreamFault(faultPayload?.code)) &&
          !usageSettled;
        let transcriptGrantIds: string[] = mayRequeue
          ? []
          : await closeAttemptOutput();
        const attemptUpdated = await repository.finishAttempt({
          organizationId: attempt.organization_id,
          attemptId: attempt.id,
          workerHostId: identity.host.id,
          leaseTokenHash,
          fence: resultInput.fence,
          localSeq: resultInput.localSeq,
          payload,
          status: attemptStatus,
        });
        if (!attemptUpdated) {
          await throwAttemptMutationAuthorityError(
            transaction,
            identity,
            attempt.id,
            leaseTokenHash,
            resultInput.fence,
          );
        }
        await markHarnessSignedOutOnLoginExpiry(transaction, {
          organizationId: attempt.organization_id,
          jobId: attempt.job_id,
          workerHostId: identity.host.id,
          status: resultInput.status,
          fault: faultPayload,
        });
        const routeEvidence = await recordAttemptRouteEvidence(transaction, {
          organizationId: attempt.organization_id,
          jobId: attempt.job_id,
          attemptId: attempt.id,
          status: resultInput.status,
          fault: faultPayload,
          observedAt: new Date(),
        });
        const accountSwitch =
          resultInput.status === "failed" && !usageSettled && !coordinatorJob
            ? await applyAccountSwitchingRules(transaction, {
              organizationId: attempt.organization_id,
              jobId: attempt.job_id,
              attemptId: attempt.id,
              principalId: identity.host.principal_id,
              fault: faultPayload,
              routeEvidence,
              requestId: metadata.requestId,
              traceId: metadata.traceId,
            })
            : null;
        const switchedAccount = accountSwitch?.routeContinuationId != null;
        let quotaHoldClosed = false;
        if (heldQuotaStop !== null && !switchedAccount) {
          const hold = await closeStoppedActionHold(transaction, {
            ...heldQuotaStop,
            usage: quotaUsage,
          });
          quotaHoldClosed = hold !== "held";
          usageSettled = hold === "settled";
        } else if (quotaUsage !== undefined) {
          await recordUnreservedUsage(transaction, {
            ...quotaUsage,
            billing: jobRow.billing,
            heldReservationId: null,
          });
        }
        const switchedModel = !switchedAccount && !coordinatorJob &&
          quotaStop &&
          await fallBackOnQuotaStop(transaction, {
            organizationId: attempt.organization_id,
            jobId: attempt.job_id,
            attemptId: attempt.id,
            principalId: identity.host.principal_id,
            budgetPolicy: options.budget,
            requestId: metadata.requestId,
            traceId: metadata.traceId,
          });
        const retryQueued = ((mayRequeue && !quotaHoldClosed) ||
          switchedAccount || switchedModel) &&
          await requeueRetryableAttemptFailure(transaction, {
            organizationId: attempt.organization_id,
            jobId: attempt.job_id,
            attemptId: attempt.id,
            fence: resultInput.fence,
            metadata,
            placementFault: isPlacementFault(faultPayload?.code),
            busyFault: isBusyFault(faultPayload?.code),
            documentRefusal: isDocumentRefusal(faultPayload?.code),
            usageRecorded: resultInput.usage !== undefined &&
              heldQuotaStop === null,
            faultCode: typeof faultPayload?.code === "string"
              ? faultPayload.code
              : undefined,
            modelFallback: switchedModel,
          });
        const refusal =
          retryQueued && faultPayload?.code === "FREEFORM_DOCUMENT_REFUSED"
            ? await recordedDocumentRefusal(transaction, {
              organizationId: attempt.organization_id,
              attemptId: attempt.id,
            }) ??
              (typeof faultPayload.detail === "string"
                ? faultPayload.detail
                : undefined)
            : undefined;
        if (
          refusal !== undefined &&
          await carryDocumentRefusalIntoRetry(transaction, {
            organizationId: attempt.organization_id,
            jobId: attempt.job_id,
            refusal,
          })
        ) {
          await appendAudit(transaction, {
            organizationId: attempt.organization_id,
            principalId: identity.host.principal_id,
            operation: "workers.retry_prompt_rewritten",
            resourceType: "job",
            resourceId: attempt.job_id,
            requestId: metadata.requestId,
            traceId: metadata.traceId,
            details: {
              attemptId: attempt.id,
              reason: "document_refused",
              refusal,
            },
          });
        }
        if (retryQueued) {
          await appendAudit(transaction, {
            organizationId: attempt.organization_id,
            principalId: identity.host.principal_id,
            operation: "workers.result",
            resourceType: "job_attempt",
            resourceId: attempt.id,
            requestId: metadata.requestId,
            traceId: metadata.traceId,
            details: {
              jobId: attempt.job_id,
              status: resultInput.status,
              retryQueued: true,
              accountSwitchingDecisionId: accountSwitch?.id ?? null,
            },
          });
          return { ack, replayed: false, grantIds: transcriptGrantIds };
        }
        if (mayRequeue) transcriptGrantIds = await closeAttemptOutput();
        const jobUpdated = await repository.finishJob({
          organizationId: attempt.organization_id,
          jobId: attempt.job_id,
          status: attemptStatus,
          fence: resultInput.fence,
        });
        if (!jobUpdated) {
          await throwAttemptMutationAuthorityError(
            transaction,
            identity,
            attempt.id,
            leaseTokenHash,
            resultInput.fence,
          );
        }
        if (coordinatorJob) {
          // Standalone job: no run step to finalize. Terminal job and the
          // released reservation commit together with the audit row.
          await releaseCoordinatorJobReservation(transaction, {
            organizationId: attempt.organization_id,
            jobId: attempt.job_id,
          });
          await appendAudit(transaction, {
            organizationId: attempt.organization_id,
            principalId: identity.host.principal_id,
            operation: "workers.result",
            resourceType: "job_attempt",
            resourceId: attempt.id,
            requestId: metadata.requestId,
            traceId: metadata.traceId,
            details: { jobId: attempt.job_id, status: resultInput.status },
          });
        } else if (jobRow.action === PREVIEW_RUN_ACTION) {
          await finishPreviewStart(transaction, {
            organizationId: attempt.organization_id,
            jobId: attempt.job_id,
            outcome: resultInput.status,
            failureDetail: typeof faultPayload?.detail === "string"
              ? faultPayload.detail.slice(0, 500)
              : null,
          });
          await appendAudit(transaction, {
            organizationId: attempt.organization_id,
            principalId: identity.host.principal_id,
            operation: "workers.result",
            resourceType: "job_attempt",
            resourceId: attempt.id,
            requestId: metadata.requestId,
            traceId: metadata.traceId,
            details: { jobId: attempt.job_id, status: resultInput.status },
          });
        } else if (jobRow.action === "repository.inspect") {
          await appendAudit(transaction, {
            organizationId: attempt.organization_id,
            principalId: identity.host.principal_id,
            operation: "workers.result",
            resourceType: "job_attempt",
            resourceId: attempt.id,
            requestId: metadata.requestId,
            traceId: metadata.traceId,
            details: { jobId: attempt.job_id, status: resultInput.status },
          });
        } else {
          // A review that failed for good stops the loop with a durable
          // decision. This point is past the requeue decision above, so a
          // retryable fault that was given another attempt never gets here.
          if (
            jobRow.action === "review.independent" &&
            resultInput.status === "failed"
          ) {
            await recordReviewJobFailure(transaction, {
              attempt,
              identity,
              jobId: attempt.job_id,
              faultCode: String(faultPayload?.code ?? ""),
              metadata,
            });
          }
          if (
            jobRow.action === "agent.freeform" &&
            resultInput.status === "completed"
          ) {
            await recordCandidateVerdict(transaction, {
              attempt,
              identity,
              jobId: attempt.job_id,
              resultPayload,
              metadata,
            });
          }
          await closeWorkerStep(transaction, jobRow.action, {
            finished: {
              organizationId: attempt.organization_id,
              id: attempt.id,
              jobId: attempt.job_id,
            },
            status: resultInput.status,
            input: stepResult,
            principalId: identity.host.principal_id,
            metadata,
            runStepId: jobRow.runStepId,
          });
        }
        return { ack, replayed: false, grantIds: transcriptGrantIds };
      } catch (error) {
        if (!isInspection || !(error instanceof StandardError)) throw error;
        // Publication and terminal state roll back together. Returning the
        // denial commits this audit before the HTTP error is emitted.
        await transaction.query("rollback to savepoint inspection_result");
        const inserted = await appendAudit(transaction, {
          organizationId: identity.host.organization_id,
          principalId: identity.host.principal_id,
          operation: "repositoryObservations.publish",
          resourceType: "job_attempt",
          resourceId: attemptId,
          requestId: metadata.requestId,
          traceId: metadata.traceId,
          outcome: "denied",
          details: { code: error.code },
        });
        if (inserted !== 1) {
          throw new Error("INSPECTION_DENIAL_AUDIT_INSERT_FAILED", {
            cause: error,
          });
        }
        return { denied: error };
      }
    },
  );
  if ("denied" in result) {
    return problemResponse(
      context,
      result.denied,
      {
        publicBaseUrl: options.publicBaseUrl,
        requestId: metadata.requestId,
        traceId: metadata.traceId,
      },
    );
  }
  // The result has committed, whatever the grant finalization below does. A
  // replayed result changed nothing, so it says nothing.
  // A status the contract gains that the allowlist does not list would lose its
  // outcome silently; this assignment turns that into a compile error.
  const outcome: JobOutcome = resultInput.status;
  if (!result.replayed) {
    await emitAttemptEvent(
      options.database,
      options.telemetry,
      resultOrganizationId,
      attemptId,
      EXECUTION_TELEMETRY_EVENTS.jobCompleted,
      {
        "bakery.attempt.id": attemptId,
        "bakery.outcome": outcome,
      },
    );
    if (usageSettled) {
      await emitAttemptEvent(
        options.database,
        options.telemetry,
        resultOrganizationId,
        attemptId,
        EXECUTION_TELEMETRY_EVENTS.usageSettled,
        {
          "bakery.attempt.id": attemptId,
          ...(resultInput.usage === undefined
            ? {}
            : usageAttributes(resultInput.usage)),
        },
      );
    }
  }
  for (
    const grantId of ("grantIds" in result ? result.grantIds : undefined) ?? []
  ) {
    try {
      await workerTransaction(
        options.database,
        context.req.raw.headers,
        async (transaction, identity) => {
          const grant = await loadFinalizationGrant(
            transaction,
            identity.host.organization_id,
            grantId,
          );
          if (!grant.payload_digest) return;
          await finalizeOutputTranscript(transaction, {
            organizationId: identity.host.organization_id,
            workerHostId: identity.host.id,
            workerPrincipalId: identity.host.principal_id,
            attemptId: grant.attempt_id,
          }, {
            grantId: grant.id,
            sessionId: grant.session_id,
            frozenHighwater: grant.frozen_highwater,
            payloadDigest: grant.payload_digest,
          });
        },
      );
    } catch (_error) {
      // The result is committed; the archive sweep retries this grant.
      await withPgTransaction(options.database, async (transaction) => {
        await recordFinalizationFailure(
          transaction,
          resultOrganizationId,
          grantId,
          true,
        );
      });
    }
  }
  return jsonResponse(result.ack, 200, result.replayed);
}
