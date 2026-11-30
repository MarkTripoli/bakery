import type { z } from "zod";
import type { ActionContext } from "@bakery/contracts/action-registry";
import {
  type CatalogActionName,
  type contractSchemas,
  PrincipalType,
} from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  catalogPermissionForAction,
  effectivePermissions,
} from "../auth/application/authorize.ts";
import type {
  AuthorizedActionContext,
  OrganizationActor,
} from "../auth/application/authority.ts";
import { readRunControlCapabilities } from "../execution/control.ts";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import {
  type DeliveryCandidateEvaluation,
  evaluateDeliveryCandidate,
  evaluateReviewedChecks,
  pinsOfDecision,
} from "./candidate.ts";
import {
  type DeploymentStatus,
  IN_FLIGHT_STATUSES,
  ROLLBACK_SOURCE_STATUSES,
} from "./deployment-states.ts";
import { type DeploymentRead, listDeployments } from "./deployments.ts";
import { listMergeAttempts, type MergeAttempt } from "./merge-attempts.ts";
import { readRepairTries } from "./repair-tries.ts";
import type { ReviewPins } from "./review-pins.ts";
import {
  loadRunLoopFacts,
  readLatestCycleAtHead,
  type StoredCycle,
  type StoredDecision,
} from "./review-store.ts";
import type {
  CandidateChecksVerdict,
  RequirementEvaluation,
} from "./verdict.ts";

type RunDelivery = z.output<typeof contractSchemas.RunDelivery>;
type AllowedAction = RunDelivery["allowedActions"][number];
type CheckStatus = RunDelivery["checks"][number]["status"];
type DeploymentHealth = NonNullable<RunDelivery["deployment"]>["health"];

type Scope = {
  readonly transaction: PgTransactionClient;
  readonly organizationId: string;
  readonly principalId: string;
  readonly runId: string;
  readonly secret: string;
};

type RunRow = { id: string; task_id: string; status: string };
type IssueRow = { id: string; key: string; safe_url: string; state: string };
type PullRequestRow = {
  id: string;
  url: string;
  provider_number: number;
  status: string;
};
type ApprovalRow = { id: string; stage: string | null; version: number };

const CHECK_STATUS: Readonly<
  Record<RequirementEvaluation["status"], CheckStatus | null>
> = Object.freeze({
  passed: "passed",
  failed: "failed",
  stale: "stale",
  missing: "pending",
  unavailable: "unknown",
  not_blocking: null,
});

const DEPLOYMENT_HEALTH: Readonly<Record<DeploymentStatus, DeploymentHealth>> =
  Object.freeze({
    queued: "pending",
    deploying: "pending",
    verifying: "pending",
    rolling_back: "pending",
    healthy: "healthy",
    degraded: "degraded",
    failed: "failed",
    unknown: "unknown",
    rolled_back: "rolled_back",
  });

const RUN_CONTROL_ACTIONS: ReadonlySet<string> = new Set([
  "pause",
  "resume",
  "cancel",
  "interrupt",
]);

function organizationActor(context: ActionContext): OrganizationActor | null {
  const actor = (context as Partial<AuthorizedActionContext>).authority;
  return actor && "organizationId" in actor ? actor as OrganizationActor : null;
}

export function callerHoldsActionPermission(
  context: ActionContext,
  action: CatalogActionName,
): boolean {
  const actor = organizationActor(context);
  const permission = catalogPermissionForAction(action);
  return actor !== null && permission !== undefined &&
    effectivePermissions(actor).includes(permission);
}

function callerIsPerson(context: ActionContext): boolean {
  return organizationActor(context)?.subject.principalType ===
    PrincipalType.Human;
}

async function readRun(scope: Scope): Promise<RunRow> {
  const row = (await scope.transaction.query<RunRow>(
    `select id, task_id, status from bakery.workflow_runs
      where organization_id = $1 and id = $2`,
    [scope.organizationId, scope.runId],
  )).rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return row;
}

async function readIssue(
  scope: Scope,
  taskId: string,
): Promise<RunDelivery["issue"]> {
  const row = (await scope.transaction.query<IssueRow>(
    `select ticket.id, ticket.key, ticket.safe_url, ticket.state
       from bakery.ticket_task_links link
       join bakery.external_tickets ticket
         on ticket.organization_id = link.organization_id
        and ticket.id = link.external_ticket_id
      where link.organization_id = $1 and link.task_id = $2
        and link.role = 'primary'
      order by link.created_at asc, link.id asc
      limit 1`,
    [scope.organizationId, taskId],
  )).rows[0];
  return row === undefined
    ? null
    : { id: row.id, key: row.key, url: row.safe_url, state: row.state };
}

async function judgedChecks(
  scope: Scope,
  evaluation: DeliveryCandidateEvaluation,
  pins: ReviewPins | null,
): Promise<CandidateChecksVerdict | null> {
  if (evaluation.checks !== null) return evaluation.checks;
  if (pins === null || evaluation.candidate === null) return null;
  return (await evaluateReviewedChecks(scope.transaction, {
    organizationId: scope.organizationId,
    runId: scope.runId,
    pins: { ...pins, headSha: evaluation.candidate.headSha },
  })).verdict;
}

function toChecks(
  verdict: CandidateChecksVerdict | null,
): RunDelivery["checks"] {
  return (verdict?.evaluations ?? []).flatMap((evaluation) => {
    const status = CHECK_STATUS[evaluation.status];
    if (status === null || evaluation.requirement.mode === "guide") return [];
    return [{
      checkId: evaluation.requirement.checkId,
      kind: evaluation.requirement.kind,
      mode: evaluation.requirement.mode,
      status,
      blocking: evaluation.blocking,
      checkRunId: evaluation.rowId,
    }];
  });
}

async function readReview(
  scope: Scope,
  evaluation: DeliveryCandidateEvaluation,
): Promise<RunDelivery["review"]> {
  const cycle: StoredCycle | null = evaluation.review ??
    (evaluation.candidate === null ? null : await readLatestCycleAtHead(
      scope.transaction,
      {
        organizationId: scope.organizationId,
        runId: scope.runId,
        headSha: evaluation.candidate.headSha,
      },
    ));
  if (cycle === null) return null;
  const accepted = await scope.transaction.query(
    `select 1 from bakery.decisions_ledger
      where organization_id = $1 and kind = 'accept_with_reason'
        and subject_kind = 'review' and subject_id = $2
      limit 1`,
    [scope.organizationId, cycle.id],
  );
  return {
    cycleId: cycle.id,
    status: cycle.status,
    findingCount: cycle.findingCount,
    blockingFindings: cycle.blockingCount,
    accepted: accepted.rows.length > 0,
  };
}

async function readRepairs(
  scope: Scope,
  decision: StoredDecision | null,
): Promise<RunDelivery["repairs"]> {
  const input = { organizationId: scope.organizationId, runId: scope.runId };
  const tries = (await readRepairTries(scope.transaction, input)).length;
  const limit = (await loadRunLoopFacts(scope.transaction, input)).reviewLoop
    ?.maxRepairCycles ?? 0;
  return {
    tries,
    remaining: Math.max(0, limit - tries),
    exhausted: decision?.decision === "stop" &&
      decision.reason === "repair_cycles_exhausted",
  };
}

async function readPullRequest(scope: Scope): Promise<PullRequestRow | null> {
  return (await scope.transaction.query<PullRequestRow>(
    `select id, url, provider_number, status from bakery.pull_requests
      where organization_id = $1 and run_id = $2
      order by created_at desc, id desc
      limit 1`,
    [scope.organizationId, scope.runId],
  )).rows[0] ?? null;
}

async function readMerge(
  scope: Scope,
  pullRequest: PullRequestRow | null,
): Promise<RunDelivery["merge"]> {
  const attempt: MergeAttempt | undefined = pullRequest === null
    ? undefined
    : (await listMergeAttempts(
      scope.transaction,
      scope.organizationId,
      scope.principalId,
      scope.secret,
      { pullRequestId: pullRequest.id, limit: 1 },
    )).items[0];
  if (attempt === undefined) {
    return { state: "none", mergedSha: null, attemptId: null };
  }
  return {
    state: attempt.state,
    mergedSha: attempt.state === "merged" ? attempt.mergedSha : null,
    attemptId: attempt.id,
  };
}

async function readDeployment(scope: Scope): Promise<DeploymentRead | null> {
  return (await listDeployments(
    scope.transaction,
    scope.organizationId,
    scope.principalId,
    scope.secret,
    { runId: scope.runId, limit: 1 },
  )).items[0] ?? null;
}

function toDeployment(
  deployment: DeploymentRead | null,
): RunDelivery["deployment"] {
  if (deployment === null) return null;
  return {
    id: deployment.id,
    environment: deployment.environment,
    revision: deployment.commitSha,
    status: deployment.status,
    health: DEPLOYMENT_HEALTH[deployment.status],
    rollback: {
      available: ROLLBACK_SOURCE_STATUSES.includes(deployment.status),
      failed: deployment.rollbackFailed,
      previousRevision: deployment.previousCommitSha,
    },
  };
}

async function readPendingApproval(
  scope: Scope,
  decision: StoredDecision | null,
): Promise<RunDelivery["pendingApproval"]> {
  if (decision === null) return null;
  const row = (await scope.transaction.query<ApprovalRow>(
    `select id, scope->>'stage' as stage, version from bakery.questions
      where organization_id = $1 and kind = 'approval'
        and subject_type = 'run_stage' and subject_id = $2
        and status = 'open'
      order by created_at desc
      limit 1`,
    [scope.organizationId, decision.id],
  )).rows[0];
  return row === undefined
    ? null
    : { id: row.id, stage: row.stage ?? "review", version: row.version };
}

async function runControlActions(scope: Scope): Promise<string[]> {
  try {
    const capabilities = await readRunControlCapabilities(
      scope.transaction,
      scope.organizationId,
      scope.runId,
    );
    return capabilities.actions.filter((entry) => entry.canRequest).map((
      entry,
    ) => entry.action);
  } catch (error) {
    if (error instanceof StandardError && error.code === "STATE_CONFLICT") {
      return [];
    }
    throw error;
  }
}

function allowedActions(
  context: ActionContext,
  facts: {
    readonly evaluation: DeliveryCandidateEvaluation;
    readonly pullRequest: PullRequestRow | null;
    readonly merge: RunDelivery["merge"];
    readonly deployment: DeploymentRead | null;
    readonly review: RunDelivery["review"];
    readonly repairs: RunDelivery["repairs"];
    readonly pendingApproval: RunDelivery["pendingApproval"];
    readonly controls: readonly string[];
  },
): AllowedAction[] {
  const may = (action: CatalogActionName) =>
    callerHoldsActionPermission(context, action);
  const { merge, deployment } = facts;
  const candidates: ReadonlyArray<readonly [AllowedAction, boolean]> = [
    [
      "merge",
      !facts.evaluation.mergeBlocked && facts.pullRequest?.status === "open" &&
      merge.state !== "merged" && merge.state !== "unknown" &&
      may("pullRequests.merge"),
    ],
    [
      "reconcile_merge",
      merge.state === "unknown" && may("mergeAttempts.reconcile"),
    ],
    [
      "decide_approval",
      facts.pendingApproval !== null && callerIsPerson(context) &&
      may("approvals.decide"),
    ],
    [
      "allow_more_tries",
      facts.repairs.exhausted && callerIsPerson(context) &&
      may("runRepairAllowances.create"),
    ],
    [
      "accept_review",
      facts.review?.status === "changes_requested" && !facts.review.accepted &&
      callerIsPerson(context) && may("runReviews.accept"),
    ],
    [
      "deploy",
      merge.state === "merged" &&
      (deployment === null ||
        !IN_FLIGHT_STATUSES.includes(deployment.status)) &&
      may("deployments.create"),
    ],
    [
      "rollback",
      deployment !== null &&
      ROLLBACK_SOURCE_STATUSES.includes(deployment.status) &&
      may("deployments.rollback"),
    ],
    ...[...RUN_CONTROL_ACTIONS].map((action) =>
      [
        action as AllowedAction,
        facts.controls.includes(action) && may("runs.control"),
      ] as const
    ),
  ];
  return candidates.filter(([, allowed]) => allowed).map(([action]) => action);
}

export async function readRunDelivery(
  context: ActionContext,
  secret: string,
): Promise<RunDelivery> {
  const { transaction, organizationId, principalId } = requireWorkTransaction(
    context,
  );
  const runId = context.params.id;
  if (!runId) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  const scope: Scope = {
    transaction,
    organizationId,
    principalId,
    runId,
    secret,
  };
  const run = await readRun(scope);
  const evaluation = await evaluateDeliveryCandidate(transaction, {
    organizationId,
    runId,
  });
  const decision = evaluation.decision;
  const pins = decision === null ? null : await pinsOfDecision(transaction, {
    organizationId,
    reviewCycleId: decision.reviewCycleId,
  });
  const checks = toChecks(await judgedChecks(scope, evaluation, pins));
  const review = await readReview(scope, evaluation);
  const repairs = await readRepairs(scope, decision);
  const pullRequest = await readPullRequest(scope);
  const merge = await readMerge(scope, pullRequest);
  const deployment = await readDeployment(scope);
  const pendingApproval = await readPendingApproval(scope, decision);
  const controls = await runControlActions(scope);
  return {
    runId,
    issue: await readIssue(scope, run.task_id),
    run: { id: run.id, taskId: run.task_id, status: run.status },
    candidate: evaluation.candidate === null ? null : {
      headSha: evaluation.candidate.headSha,
      baseSha: pins?.baseSha ?? decision?.baseSha ?? null,
      policyDigest: pins?.policyDigest ?? decision?.policyDigest ?? null,
    },
    checks,
    review,
    repairs,
    mergeBlocked: evaluation.mergeBlocked,
    missingEvidence: [...evaluation.reasons],
    pullRequest: pullRequest === null ? null : {
      id: pullRequest.id,
      url: pullRequest.url,
      providerNumber: pullRequest.provider_number,
    },
    merge,
    deployment: toDeployment(deployment),
    pendingApproval,
    allowedActions: allowedActions(context, {
      evaluation,
      pullRequest,
      merge,
      deployment,
      review,
      repairs,
      pendingApproval,
      controls,
    }),
  };
}
