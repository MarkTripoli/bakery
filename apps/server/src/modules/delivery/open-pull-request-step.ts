import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import type { ReconcileDependencies } from "../integrations/reconcile.ts";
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
import { publicationEvidenceRefusals } from "./publication-evidence.ts";
import { openPullRequestForRun } from "./pull-request-registration.ts";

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

async function runOpen(
  database: PgDatabase,
  dependencies: ReconcileDependencies,
  request: EngineStepRequest,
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
  if (parsed.data.headSha !== undefined) {
    const refusals = await withPgTransaction(
      database,
      async (transaction) =>
        await publicationEvidenceRefusals(transaction, {
          organizationId: request.organizationId,
          taskId: request.taskId,
          headSha: parsed.data.headSha!,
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
    const mismatch = descriptionMismatch(structured, parsed.data.headSha);
    if (mismatch !== null) {
      return failed("PULL_REQUEST_DESCRIPTION_REFUSED", mismatch);
    }
    body = structured.body;
    title = structured.title;
  }
  try {
    const pullRequest = await openPullRequestForRun(database, dependencies, {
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
    }, AbortSignal.timeout(OPEN_STEP_DEADLINE_MS));
    return { kind: "completed", output: pullRequest };
  } catch (error) {
    if (!(error instanceof StandardError)) throw error;
    if (RETRYABLE.has(error.code)) return { kind: "pending" };
    const reason = refusalReason(error);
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
    registration: ReconcileDependencies;
  }>,
): EngineStepRunner {
  return {
    handles: (action) => action === OPEN_PULL_REQUEST_STEP,
    run: (request) => runOpen(deps.database, deps.registration, request),
  };
}
