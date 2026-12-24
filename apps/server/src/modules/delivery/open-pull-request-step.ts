import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import { deterministicWorkflowFailure } from "../workflow-adapter/bakery-postgres-store.ts";
import type {
  EngineStepRequest,
  EngineStepResult,
  EngineStepRunner,
} from "../workflow-adapter/engine-steps.ts";
import { referenceOf } from "../work/artifact-publish-step.ts";
import {
  descriptionMismatch,
  readPullRequestDescription,
} from "./pull-request-description.ts";
import { structuredPullRequestDescription } from "@bakery/contracts/artifact-kinds";
import {
  type EvidenceInput,
  evidenceRefusal,
} from "@bakery/contracts/evidence-table";
import {
  evidenceInputOf,
  readVerificationEvidence,
} from "./verification-evidence.ts";
import { publicationEvidenceRefusals } from "./publication-evidence.ts";
import {
  openPullRequestForRun,
  type PullRequestRegistrationDependencies,
} from "./pull-request-registration.ts";
import {
  describeChanges,
  type PullRequestChange,
} from "./pull-request-reread.ts";

export const OPEN_PULL_REQUEST_STEP = "delivery.open_pull_request";

const OPEN_STEP_DEADLINE_MS = 60_000;

const RETRYABLE = new Set([
  "DEPENDENCY_UNAVAILABLE",
  "DEPENDENCY_TIMEOUT",
  "PROVIDER_QUOTA_EXCEEDED",
]);

function failed(code: string, message: string): EngineStepResult {
  return { kind: "failed", code, message };
}

function refusalReason(error: StandardError): string {
  const params = error.params as
    | { reason?: unknown; issues?: readonly { code?: unknown }[] }
    | undefined;
  if (typeof params?.reason === "string") return params.reason;
  const issue = params?.issues?.[0]?.code;
  return typeof issue === "string" ? issue : error.code;
}

export function unrecordedPullRequestReason(
  failureCode: string,
  headBranch: string,
  headSha: string | undefined,
): string {
  const landed = headSha === undefined
    ? `The push to ${headBranch} landed before this step failed.`
    : `The push landed: ${headBranch} is at ${headSha}.`;
  return `Bakery could not record the pull request (${failureCode}). ${landed} Retry this step; do not re-run the task.`;
}

function changesOf(error: StandardError): string | null {
  const changes = (error.params as { changes?: unknown } | undefined)?.changes;
  return Array.isArray(changes) && changes.length > 0
    ? describeChanges(changes as PullRequestChange[])
    : null;
}

const NO_RECORDED_EVIDENCE: EvidenceInput = { checks: [], review: null };

async function verifiedHeadOf(
  database: PgDatabase,
  request: EngineStepRequest,
  headSha: string,
): Promise<string> {
  return await withPgTransaction(database, async (transaction) => {
    const merged = await transaction.query<{ previousHeadSha: string | null }>(
      `select version.subject_base_revision as "previousHeadSha"
         from bakery.artifact_versions version
         join bakery.job_attempts attempt
           on attempt.organization_id = version.organization_id
          and attempt.id = version.attempt_id
         join bakery.jobs job
           on job.organization_id = attempt.organization_id
          and job.id = attempt.job_id
        where version.organization_id = $1 and version.run_id = $2
          and version.subject_revision = $3
          and version.media_type = 'application/x-git-bundle'
          and version.publication_status = 'current'
          and version.purged_at is null
          and job.action = 'delivery.merge_target'
          and attempt.status = 'completed'
        order by version.created_at desc, version.id desc
        limit 1`,
      [request.organizationId, request.runId, headSha],
    );
    return merged.rows[0]?.previousHeadSha ?? headSha;
  });
}

async function runOpen(
  database: PgDatabase,
  dependencies: PullRequestRegistrationDependencies,
  request: EngineStepRequest,
  open: typeof openPullRequestForRun = openPullRequestForRun,
): Promise<EngineStepResult> {
  const parsed = contractSchemas.OpenPullRequestInput.safeParse(request.input);
  if (!parsed.success) {
    return failed("STEP_INPUT_INVALID", "The step's input is not valid.");
  }
  const repositoryId = parsed.data.repositoryId ?? request.repositoryId;
  if (repositoryId === null) {
    return failed(
      "REPOSITORY_REQUIRED",
      "The step names no repository and its run has none.",
    );
  }
  const evidence = (parsed.data.evidence ?? []).flatMap((item) =>
    referenceOf(item) ?? []
  );
  const conditions = parsed.data.evidenceFacts ?? [];
  if (
    (evidence.length > 0 || conditions.length > 0) &&
    parsed.data.headSha === undefined
  ) {
    return failed(
      "PUBLICATION_GATE_REFUSED",
      "The step lists evidence but names no headSha to hold it to.",
    );
  }
  const verifiedHeadSha = parsed.data.headSha === undefined
    ? undefined
    : await verifiedHeadOf(database, request, parsed.data.headSha);
  if (verifiedHeadSha !== undefined) {
    const refusals = await withPgTransaction(
      database,
      async (transaction) =>
        await publicationEvidenceRefusals(transaction, {
          organizationId: request.organizationId,
          taskId: request.taskId,
          headSha: verifiedHeadSha,
          evidence,
          conditions,
        }),
    );
    if (refusals.length > 0) {
      return failed("PUBLICATION_GATE_REFUSED", refusals.join(", "));
    }
  }
  const descriptionRef = referenceOf(parsed.data.description);
  if (descriptionRef !== null && parsed.data.body !== undefined) {
    return failed(
      "PULL_REQUEST_DESCRIPTION_REFUSED",
      "description_and_body_both_given",
    );
  }
  if (descriptionRef !== null && parsed.data.title !== undefined) {
    return failed(
      "PULL_REQUEST_DESCRIPTION_REFUSED",
      "description_and_title_both_given",
    );
  }
  let body = parsed.data.body;
  let title = parsed.data.title;
  if (descriptionRef !== null) {
    const description = await withPgTransaction(
      database,
      async (transaction) =>
        await readPullRequestDescription(transaction, {
          organizationId: request.organizationId,
          taskId: request.taskId,
          reference: descriptionRef,
        }),
    );
    if (description.kind === "refused") {
      return failed("PULL_REQUEST_DESCRIPTION_REFUSED", description.reason);
    }
    const structured = structuredPullRequestDescription(description.text);
    if (structured.kind === "invalid") {
      return failed(
        "PULL_REQUEST_DESCRIPTION_REFUSED",
        `${structured.reason}: ${structured.message}`,
      );
    }
    const mismatch = descriptionMismatch(structured, verifiedHeadSha);
    if (mismatch !== null) {
      return failed("PULL_REQUEST_DESCRIPTION_REFUSED", mismatch);
    }
    const recorded = verifiedHeadSha === undefined
      ? NO_RECORDED_EVIDENCE
      : evidenceInputOf(
        await withPgTransaction(
          database,
          async (transaction) =>
            await readVerificationEvidence(transaction, {
              organizationId: request.organizationId,
              runId: request.runId,
              revision: verifiedHeadSha,
            }),
        ),
      );
    const refusal = evidenceRefusal(structured.body, recorded);
    if (refusal !== null) {
      return failed(
        "PULL_REQUEST_DESCRIPTION_REFUSED",
        `${refusal.reason}: ${refusal.message}`,
      );
    }
    body = structured.body;
    title = structured.title;
  }
  try {
    const pullRequest = await open(database, dependencies, {
      organizationId: request.organizationId,
      taskId: request.taskId,
      runId: request.runId,
      principalId: request.requestedBy,
      repositoryId,
      headBranch: parsed.data.headBranch,
      ...(parsed.data.baseBranch === undefined
        ? {}
        : { baseBranch: parsed.data.baseBranch }),
      ...(title === undefined ? {} : { title }),
      ...(body === undefined ? {} : { body }),
      ...(parsed.data.draft === true ? { draft: true } : {}),
      ...(descriptionRef === null ? {} : { readBack: true }),
      ...(parsed.data.headSha === undefined
        ? {}
        : { headSha: parsed.data.headSha }),
      ...(verifiedHeadSha === parsed.data.headSha
        ? {}
        : { evidenceHeadSha: verifiedHeadSha }),
    }, AbortSignal.timeout(OPEN_STEP_DEADLINE_MS));
    return { kind: "completed", output: pullRequest };
  } catch (error) {
    if (!(error instanceof StandardError)) {
      const failureCode = deterministicWorkflowFailure(error);
      if (failureCode === null) throw error;
      return failed(
        "OPEN_PULL_REQUEST_FAILED",
        unrecordedPullRequestReason(
          failureCode,
          parsed.data.headBranch,
          parsed.data.headSha,
        ),
      );
    }
    if (RETRYABLE.has(error.code)) return { kind: "pending" };
    const reason = refusalReason(error);
    const changes = changesOf(error);
    if (changes !== null) {
      console.warn(
        `open_pull_request run ${request.runId}: ${reason}: ${changes}`,
      );
      return failed(error.code, `${reason}: ${changes}`);
    }
    return failed(
      reason === "pull_request_body_mismatch"
        ? "PULL_REQUEST_BODY_MISMATCH"
        : error.code,
      reason,
    );
  }
}

export function createOpenPullRequestStepRunner(
  deps: Readonly<{
    database: PgDatabase;
    registration: PullRequestRegistrationDependencies;
    open?: typeof openPullRequestForRun;
  }>,
): EngineStepRunner {
  return {
    handles: (action) => action === OPEN_PULL_REQUEST_STEP,
    run: (request) =>
      runOpen(deps.database, deps.registration, request, deps.open),
  };
}
