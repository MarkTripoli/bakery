import { toRunEnvironment } from "./run-environment.ts";
import { z } from "zod";
import { type ActionContext } from "@bakery/contracts/action-registry";
import {
  contractSchemas,
  serializedJsonByteLength,
} from "@bakery/contracts/contracts";
import {
  requireCommandMetadata,
  StandardError,
  unprocessable,
} from "@bakery/contracts/http";
import {
  type RepositoryVersionedProfileConfig,
  RepositoryVersionedProfileConfigSchema,
  type RunPlacement,
  RunPlacementSchema,
} from "@bakery/contracts/repository-inspection";
import {
  admitRepositoryProfile,
  executionJobInputFitsTransport,
} from "@bakery/persistence/repository-admission";
import { WORKFLOW_ACTION_METADATA } from "@bakery/contracts/workflow-action-registry";
import {
  connectivityState,
  pinnedMachineRefusal,
  workerHostStatus,
} from "@bakery/persistence/machine-readiness";
import {
  EXECUTION_JOB_INPUT_BYTES_MAX,
  type PinnedRepositoryRules,
  STEP_OUTPUT_ALLOWANCE_BYTES,
} from "@bakery/contracts/repository-rules";
import { workflowPresetById } from "@bakery/contracts/workflow-presets";
import {
  type FrozenActionBinding,
  spendLimitsEnforced,
} from "@bakery/persistence";
import type {
  RepositoryExecutionPins,
  ReviewLoopLimits,
  StepSkillPin,
  TaskSkillPin,
} from "@bakery/persistence/repository-admission";
import { planReviewLoopLimits } from "../review-loop/limits.ts";
import { stepSkillSnapshot, taskSkillPins } from "./skill-references.ts";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  assertCalledStepSkillsAllowed,
  assertStepSkillsAllowed,
} from "../catalog/skill-use-grants.ts";
import { loadCalledWorkflows } from "../workflows/called-workflows.ts";
import { nextOrganizationSequence } from "../../platform/event-clock.ts";
import { canonicalJson, sha256Hex } from "../../platform/canonical-json.ts";
import { requireWorkTransaction } from "./work-transaction.ts";
import {
  assertNoQuotaBlock,
  type QuotaBlockedAgent,
} from "../execution/quota-block.ts";
import type { FallbackPin, FallbackPins } from "./fallback-agents.ts";
import { auditAgentSessionId } from "../auth/application/agent-power-grants.ts";
import { authorize } from "../auth/application/authorize.ts";
import type {
  AuthorizedActionContext,
  OrganizationActor,
} from "../auth/application/authority.ts";
import {
  fitDefaultAttachments,
  pinDeclaredRunInputs,
  recordInputPaths,
  recordRunAttachments,
  requestedAttachmentIds,
  resolveInputPaths,
  resolveRunAttachments,
} from "./run-input-pins.ts";
import { restartedRunInputs } from "./run-restart-inputs.ts";
import { requestRunStart } from "./run-start.ts";
import { resolveRunTarget, withTargetFirst } from "./task-targets.ts";
import { readRunReferences } from "./task-references.ts";
import { readTeamNotes } from "./team-notes.ts";
import type { OrganizationBlobStore } from "../catalog/storage-port.ts";
import { resolveDependencyReadiness } from "./dependency-readiness.ts";
import {
  appendTaskProjectionEvent,
  loadTaskScope,
  lockApplication,
  requireTaskApplication,
  type TaskRow,
  toIso,
  toTask,
} from "./postgres.ts";
import { type FixedWorkflowStep } from "./run-steps.ts";
import type {
  ContinuedBranch,
  NamedStartBranch,
} from "@bakery/contracts/continued-pull-request";
import {
  type ContinuedPullRequest,
  pullRequestForNewRun,
  startPointForNamedBranch,
  startPointForRerun,
  type StartFromBaseReason,
} from "../delivery/continued-pull-request.ts";
import type { ConnectedRepositoryDependencies } from "../projects/connected-source.ts";
import {
  assertStartBranchRequest,
  prepareStartBranch,
  type ResolvedStartBranch,
  startBranchUnverifiable,
} from "../projects/start-branch.ts";
import {
  resolveScopeProfileDefaults,
  type ScopeProfileDefaults,
  type WorkspaceRequirement,
} from "@bakery/contracts/scope-profiles";
import {
  isStartBranchProfile,
  resolveExecutableBinding,
} from "../projects/binding.ts";
import { REPOSITORY_CHECK_IN_PROGRESS } from "@bakery/contracts/source-reasons";
import {
  type RepositoryScope,
  RUN_START_BASE_RETRY_SECONDS,
  type RunStartBase,
  type RunStartBaseResult,
} from "../projects/base-refresh.ts";
import { readProjectScopeProfile } from "../projects/scope-profiles.ts";
import {
  formatMicroUsd,
  isModelAction,
  parseMicroUsd,
  type RunBudgetSummary,
} from "./budget.ts";
import {
  evaluateLaneAdmission,
  type LaneCoordinationSnapshot,
} from "./coordination-admission.ts";
import type {
  FrozenStepAgent,
  FrozenStepAgents,
} from "./agent-run-admission.ts";
import { admitStagePolicy } from "./stage-admission.ts";
import { changeTaskStatus } from "./task-status-change.ts";
import { effectiveApprovalPolicy } from "./stage-policy.ts";
import { ticketRequestBlocksRun } from "./ticket-run-guard.ts";
import { pinEffectiveRepositoryRules } from "../repository-rules/pinned.ts";
import { fixedPolicyPins as fixedPolicyPinsOf } from "../repository-rules/policy-digest.ts";
import { assertPlanSatisfiesRules } from "../workflows/rule-guard.ts";
import { writePlanRun } from "../workflow-adapter/plan-admission.ts";
import {
  admitFilesWorkspaces,
  type FilesWorkspaces,
  filesWritersOf,
  resolveProjectWorkspaces,
  startFilesWorkspaces,
} from "./files-workspaces.ts";
import { assertNotQuiesced } from "../../platform/maintenance.ts";
import {
  type PlanAdmission,
  resolvePlanAdmission,
} from "./plan-run-admission.ts";
import { assertBudgetCoversToolCosts } from "./tool-cost-ceiling.ts";
import { bindPresetMedia, presetDeclaresMedia } from "./preset-media.ts";
import {
  assertConnectionsBindable,
  ingestConnectionInput,
  type StorageConnectionDeps,
} from "../knowledge/storage-connections.ts";
import {
  boundStepConnections,
  buildWorkflowPlan,
  type WorkflowSemanticDocument,
} from "@bakery/contracts/workflow-compiler";
import {
  ensurePresetWorkflowVersion,
  fixedPolicyDeniesSteps,
  presetDeclaresGates,
  presetRunInputs,
  repositoryAgentBindings,
  repositoryFallbackAgentBindings,
} from "./workflow-presets.ts";

type RunCreateInput = z.output<typeof contractSchemas.RunCreate>;
type RunOutput = z.output<typeof contractSchemas.Run>;

type TaskAdmissionRow = {
  id: string;
  application_id: string | null;
  repository_id: string | null;
  conversation_id: string;
  parent_task_id: string | null;
  priority: number;
  created_by: string;
  created_at: Date | string;
  updated_at: Date | string;
  title: string;
  description: string;
  task_type: string;
  status: string;
  archived_at: Date | string | null;
  current_run_id: string | null;
  version: number;
  repository_profile_id: string | null;
  repository_profile_revision: number | null;
  repository_profile_digest: string | null;
  observation_id: string | null;
  observation_digest: string | null;
  base_revision: string | null;
  approval_policy: unknown;
  planning_only: boolean;
};

type WorkflowVersionRow = {
  id: string;
  workflow_id: string;
  revision: number;
  normalized_spec: unknown;
  digest: string;
  status: string;
  enabled: boolean;
};

type ProfileRow = {
  repository_id: string;
  application_id: string;
  id: string;
  revision: number;
  digest: string;
  config: RepositoryVersionedProfileConfig;
  archived_at: Date | string | null;
  observationId: string | null;
  observationDigest: string | null;
  baseSha: string | null;
};
type PersistedProfileRow =
  & Omit<
    ProfileRow,
    "config" | "observationId" | "observationDigest" | "baseSha"
  >
  & {
    config: unknown;
    active_profile_id: string | null;
    default_branch: string;
  };
const MAX_RUN_JSON_BYTES = 100_000;

type DependencyRow = {
  depends_on_task_id: string;
  status: string;
  application_id: string;
};

/** Actions whose output is `HarnessOutput`, the only report of a workspace base. */
const HARNESS_ACTIONS: readonly string[] = Object.freeze(
  Object.entries(WORKFLOW_ACTION_METADATA)
    .filter(([, metadata]) => metadata.output === "HarnessOutput")
    .map(([name]) => {
      // Inlined into SQL below, so refuse anything but a plain action name.
      if (!/^[a-z][a-z0-9_.-]*$/.test(name)) {
        throw new Error("WORK_HARNESS_ACTION_NAME_INVALID");
      }
      return name;
    }),
);

export function runWorkspaceBaseShaColumn(runRef: string): string {
  if (!/^[a-z][a-z0-9_]*$/.test(runRef)) {
    throw new Error("WORK_RUN_REFERENCE_INVALID");
  }
  const actions = HARNESS_ACTIONS.map((name) => `'${name}'`).join(", ");
  return `(select case
              when first_harness.base ~ '^[a-fA-F0-9]{40}([a-fA-F0-9]{24})?$'
              then first_harness.base
            end
       from (select step.output->>'baseSha' as base
               from bakery.run_steps step
               join bakery.jobs job
                 on job.organization_id = step.organization_id
                and job.run_step_id = step.id
              where step.organization_id = ${runRef}.organization_id
                and step.run_id = ${runRef}.id
                and step.status = 'completed'
                and job.action in (${actions})
              order by step.position, step.iteration, step.id
              limit 1) first_harness) as workspace_base_sha`;
}

type RunBaseRow = {
  id: string;
  repository_profile_id: string | null;
  repository_profile_revision: number | null;
  repository_profile_digest: string | null;
  observation_id: string | null;
  observation_digest: string | null;
  base_revision: string | null;
  workspace_base_sha: string | null;
  requested_by: string;
  inngest_run_id: string | null;
  status: string;
  budget_limit_usd: string | number;
  environment: string;
  started_at: Date | string | null;
  finished_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  version: number;
};

type WorkflowRunRow = RunBaseRow & {
  kind?: "workflow" | null;
  task_id: string;
  workflow_version_id: string;
  skill_source_id?: null;
};

type SkillImportRunRow = RunBaseRow & {
  kind: "skill_import";
  task_id: null;
  workflow_version_id: null;
  skill_source_id: string;
};

type EvaluationRunRow = RunBaseRow & {
  kind: "evaluation";
  task_id: null;
  workflow_version_id: null;
  skill_source_id: null;
};

export type RunRow = WorkflowRunRow | SkillImportRunRow | EvaluationRunRow;
const runStatuses: Record<RunOutput["status"], true> = {
  queued: true,
  running: true,
  waiting_input: true,
  waiting_capacity: true,
  paused: true,
  canceling: true,
  canceled: true,
  completed: true,
  failed: true,
  blocked: true,
  needs_human: true,
};

function isRunStatus(value: string): value is RunOutput["status"] {
  return Object.hasOwn(runStatuses, value);
}

type RunStatus = "queued" | "blocked";

type RunDependencySnapshot = {
  taskId: string;
  status: string;
};

type RunSnapshot = {
  schemaVersion: 1;
  executionMode: "repository" | "cloud_only";
  inputs: unknown;
  workflow: {
    id: string;
    revision: number;
    digest: string;
    normalizedSpec: unknown;
  };
  repositoryProfile: {
    organizationId: string;
    applicationId: string;
    repositoryId: string;
    id: string;
    revision: number;
    digest: string;
    config: unknown;
    observationId: string | null;
    observationDigest: string | null;
    baseSha: string | null;
    fixedPolicyDigest?: string;
    trustedCheckerConfigDigest?: string;
    /** Effective repository rules frozen at admission; never re-read. */
    repositoryRules: PinnedRepositoryRules;
  } | null;
  stepAgents: FrozenStepAgents;
  stepActions: Readonly<Record<string, FrozenActionBinding>>;
  admission: {
    dependencies: readonly RunDependencySnapshot[];
    status: RunStatus;
    reason: string | null;
  };
  /**
   * Review and repair loop bounds frozen at admission. Present only when the
   * workflow has the loop shape (`isReviewLoopSpec`); read back through
   * `reviewLoopFromSnapshot`, never re-derived from constants.
   */
  reviewLoop?: ReviewLoopLimits;
  /** Present only for a coordination lane child: plan identity and typed handoffs. */
  coordination?: LaneCoordinationSnapshot;
  filesWorkspaces?: FilesWorkspaces;
  filesWriters?: Readonly<Record<string, string>>;
  attachmentVersionIds?: readonly string[];
  startFresh?: true;
  continuesPullRequest?: ContinuedPullRequest;
  continuesBranch?: ContinuedBranch;
  startBranch?: NamedStartBranch;
  startsFromBase?: Readonly<{ reason: StartFromBaseReason }>;
  taskSkills?: readonly TaskSkillPin[];
  stepSkills?: Readonly<Record<string, readonly StepSkillPin[]>>;
  /**
   * The workspaces the run's steps declare, derived once at admission (O23).
   * `required: false` is a run that mounts no repository.
   */
  workspaceRequirement?: WorkspaceRequirement;
  /**
   * The project's scope profile defaults the run inherits, pinned by revision
   * and digest at admission; revision 0 is the empty baseline.
   */
  scopeProfile?: ScopeProfileDefaults & { applicationId: string | null };
  /**
   * Present only for a compiled-plan run: the frozen document and its pin, the
   * `$task` the plan reads, the agents its steps run as and each action's
   * fallback agent. Written by `writePlanRun`, which reads it back as the
   * engine will before this snapshot is inserted.
   */
  runtime?: unknown;
  task?: unknown;
  planAgents?: unknown;
  planActionAgents?: unknown;
  planFallbacks?: FallbackPins;
};

function quotaBlockedAgentOf(
  agent: FrozenStepAgent,
  fallback: FallbackPin | undefined,
): QuotaBlockedAgent {
  return {
    harness: agent.config.harness,
    billingAccountId: agent.config.billing?.billingAccountId ?? null,
    model: agent.config.billing?.model ?? null,
    ...(fallback === undefined ? {} : {
      fallback: {
        harness: fallback.harness,
        billingAccountId: fallback.billing.billingAccountId,
        model: fallback.billing.model,
      },
    }),
  };
}

function quotaBlockedAgentsOf(admission: PlanAdmission): QuotaBlockedAgent[] {
  return Object.entries(admission.stepAgents).map(([stepKey, agent]) =>
    quotaBlockedAgentOf(agent, admission.fallbacks[stepKey])
  );
}

async function stepSkillsSection(
  transaction: PgTransactionClient,
  organizationId: string,
  document: WorkflowSemanticDocument,
  authored: readonly unknown[],
): Promise<Pick<RunSnapshot, "stepSkills">> {
  const stepSkills = await stepSkillSnapshot(
    transaction,
    organizationId,
    document,
    authored,
  );
  return Object.keys(stepSkills).length === 0 ? {} : { stepSkills };
}

export { resolveDependencyReadiness };

function buildRunSnapshot(options: {
  executionMode: RunSnapshot["executionMode"];
  inputs: unknown;
  workflow: RunSnapshot["workflow"];
  repositoryProfile: RunSnapshot["repositoryProfile"];
  stepAgents: FrozenStepAgents;
  stepActions: RunSnapshot["stepActions"];
  dependencies: readonly RunDependencySnapshot[];
  reviewLoop: ReviewLoopLimits | null;
  workspaceRequirement: WorkspaceRequirement;
  scopeProfile: NonNullable<RunSnapshot["scopeProfile"]>;
}): RunSnapshot {
  const admission = resolveDependencyReadiness(options.dependencies);
  return {
    schemaVersion: 1,
    executionMode: options.executionMode,
    inputs: options.inputs,
    workflow: options.workflow,
    repositoryProfile: options.repositoryProfile,
    stepAgents: options.stepAgents,
    stepActions: options.stepActions,
    admission: {
      dependencies: options.dependencies.map((dependency) => ({
        taskId: dependency.taskId,
        status: dependency.status,
      })),
      status: admission.status,
      reason: admission.reason,
    },
    ...(options.reviewLoop === null ? {} : { reviewLoop: options.reviewLoop }),
    workspaceRequirement: options.workspaceRequirement,
    scopeProfile: options.scopeProfile,
  };
}

/**
 * Refuses a run whose budget cannot cover a model step's reservation. Engine
 * admission reserves that amount against the run budget and refuses the same
 * way, so a run created without this check could only fail later. Steps
 * without a model action reserve nothing and are not checked.
 */
function assertBudgetCoversReservations(
  steps: readonly Pick<FixedWorkflowStep, "key" | "action">[],
  stepAgents: FrozenStepAgents,
  budgetLimitUsd: string,
): void {
  const limit = parseMicroUsd(budgetLimitUsd, "budget_limit");
  for (const step of steps) {
    const billing = stepAgents[step.key]?.config.billing;
    if (billing === undefined || !isModelAction(step.action)) continue;
    if (
      limit < parseMicroUsd(billing.maxUsdReservation, "max_usd_reservation")
    ) {
      throw new StandardError({
        code: "STATE_CONFLICT",
        params: { reason: "budget_below_reservation" },
      });
    }
  }
}

const MAX_RUN_BUDGET_USD = "200";

function workflowCeilingUsd(workflow: WorkflowVersionRow): number | undefined {
  const spec = workflow.normalized_spec as
    | { limits?: { maxCostUsd?: number } }
    | null;
  const ceiling = spec?.limits?.maxCostUsd;
  return typeof ceiling === "number" ? ceiling : undefined;
}

export function capBudgetAtWorkflowCeiling(
  requested: string | undefined,
  ceilingUsd: number | undefined,
): string {
  if (requested === undefined && ceilingUsd === undefined) return "0";
  const candidates = [
    requested,
    ceilingUsd === undefined
      ? undefined
      : formatMicroUsd(parseMicroUsd(String(ceilingUsd), "max_cost")),
  ].filter((value): value is string => value !== undefined);
  const lowest = candidates.reduce((left, right) =>
    parseMicroUsd(left, "budget_limit") <= parseMicroUsd(right, "max_cost")
      ? left
      : right
  );
  return parseMicroUsd(lowest, "budget_limit") >
      parseMicroUsd(MAX_RUN_BUDGET_USD, "budget_limit")
    ? MAX_RUN_BUDGET_USD
    : lowest;
}

export function validateBudgetLimitUsd(value: unknown): string {
  if (value === undefined) return "0";
  if (
    typeof value !== "string" ||
    !/^(?:0|[1-9][0-9]{0,7})(?:\.[0-9]{1,6})?$/.test(value) ||
    Number(value) > Number(MAX_RUN_BUDGET_USD)
  ) {
    throw unprocessable(["budgetLimitUsd"], "budget_limit_invalid");
  }
  return value;
}

/**
 * The repositories a run is bound to: the task's own repository, plus every
 * repository linked to it. Coordination inserts a `task_repositories` row per
 * (task, repository) so a multi-repository plan's lanes each bind their own;
 * an ordinary task has no rows and is bound to its own repository alone.
 */
async function boundRepositoryIds(
  transaction: PgTransactionClient,
  organizationId: string,
  task: { id: string; repository_id: string | null },
): Promise<Set<string>> {
  const bound = new Set<string>();
  if (task.repository_id !== null) bound.add(task.repository_id);
  const links = await transaction.query<{ repository_id: string }>(
    `select repository_id from bakery.task_repositories
      where organization_id = $1 and task_id = $2`,
    [organizationId, task.id],
  );
  for (const row of links.rows) bound.add(row.repository_id);
  return bound;
}

/**
 * A plan may name a repository in its inputs. Refuse one the run is not bound
 * to, so a supplied `repositoryId` cannot redirect a step away from the task's
 * own repositories. Membership, not equality with the profile: a lane binds its
 * own repository, which is deliberately not the profile's.
 */
async function assertSuppliedRepositoryIsBound(
  transaction: PgTransactionClient,
  organizationId: string,
  task: { id: string; repository_id: string | null },
  inputs: unknown,
): Promise<void> {
  if (typeof inputs !== "object" || inputs === null || Array.isArray(inputs)) {
    return;
  }
  const supplied = (inputs as Record<string, unknown>).repositoryId;
  if (typeof supplied !== "string") return;
  const bound = await boundRepositoryIds(transaction, organizationId, task);
  if (!bound.has(supplied)) {
    throw unprocessable(
      ["inputs", "repositoryId"],
      "repository_not_bound_to_task",
    );
  }
}

export function validateRunInputs(value: unknown): unknown {
  if (jsonBytes(value, ["inputs"]) > MAX_RUN_JSON_BYTES) {
    throw unprocessable(["inputs"], "inputs_too_large");
  }
  return value;
}

function jsonBytes(value: unknown, path: (string | number)[]): number {
  try {
    return serializedJsonByteLength(value);
  } catch (error) {
    throw unprocessable(path, "json_invalid", error);
  }
}
async function assertWorkflowVersionValid(
  workflow: WorkflowVersionRow,
): Promise<void> {
  let byteLength: number;
  let digest: string;
  try {
    byteLength = serializedJsonByteLength(workflow.normalized_spec);
    digest = await sha256Hex(canonicalJson(workflow.normalized_spec));
  } catch (error) {
    throw new Error("WORKFLOW_VERSION_INVALID", { cause: error });
  }
  if (
    byteLength > MAX_RUN_JSON_BYTES ||
    !Number.isInteger(workflow.revision) ||
    workflow.revision < 1 ||
    !/^[a-f0-9]{64}$/i.test(workflow.digest) ||
    digest !== workflow.digest.toLowerCase()
  ) {
    throw new Error("WORKFLOW_VERSION_INVALID");
  }
}

/**
 * Legacy projection for runs without a persisted budget account. New model
 * admissions create the account and read paths replace this with ledger data.
 */
function runBudgetSummary(row: RunRow): RunOutput["budgetSummary"] {
  const budgetLimitUsd = String(row.budget_limit_usd);
  return {
    installation: null,
    run: {
      scope: "run",
      runId: row.id,
      periodStart: null,
      periodEnd: null,
      limitUsd: budgetLimitUsd,
      reservedUsd: "0",
      settledUsd: "0",
      availableUsd: budgetLimitUsd,
      unknownCount: 1,
    },
  };
}

export function toRun(
  row: RunRow,
  budgetSummary: RunOutput["budgetSummary"] | RunBudgetSummary =
    runBudgetSummary(row),
): RunOutput {
  if (row.kind === "evaluation") throw new Error("WORK_READ_RUN_INVALID");
  const kind = row.kind ?? "workflow";
  const validOwner = kind === "workflow"
    ? row.task_id !== null && row.workflow_version_id !== null &&
      (row.skill_source_id === undefined || row.skill_source_id === null)
    : row.task_id === null && row.workflow_version_id === null &&
      typeof row.skill_source_id === "string";
  // A producer that forgot the projection must fail, not read as "unknown".
  if (
    !isRunStatus(row.status) || !validOwner ||
    row.workspace_base_sha === undefined
  ) {
    throw new Error("WORK_READ_RUN_INVALID");
  }
  return {
    id: row.id,
    kind,
    taskId: row.task_id,
    workflowVersionId: row.workflow_version_id,
    skillSourceId: row.skill_source_id ?? null,
    repositoryProfileId: row.repository_profile_id,
    repositoryProfileRevision: row.repository_profile_revision,
    repositoryProfileDigest: row.repository_profile_digest,
    observationId: row.observation_id,
    observationDigest: row.observation_digest,
    baseSha: row.base_revision,
    workspaceBaseSha: row.workspace_base_sha,
    requestedBy: row.requested_by,
    inngestRunId: row.inngest_run_id,
    status: row.status as RunOutput["status"],
    budgetLimitUsd: String(row.budget_limit_usd),
    environment: toRunEnvironment(row.environment),
    startedAt: row.started_at === null ? null : toIso(row.started_at),
    finishedAt: row.finished_at === null ? null : toIso(row.finished_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    version: row.version,
    budgetSummary,
  };
}

type MovedPin = {
  repositoryProfileId: string | null;
  repositoryProfileRevision: number | null;
};

export function runCreateAuditDetails(
  status: RunStatus,
  reason: string | null,
  movedPin: MovedPin | null,
  runBase: RunBaseNote | null = null,
): Record<string, unknown> {
  return {
    status,
    reason,
    ...(movedPin === null ? {} : { repositoryProfileMovedFrom: movedPin }),
    ...(runBase === null ? {} : { startedOnPinnedBase: runBase }),
  };
}

export function movedTaskPin(
  before: MovedPin,
  after: { repository_profile_id: string | null },
): MovedPin | null {
  return after.repository_profile_id === before.repositoryProfileId
    ? null
    : before;
}

async function appendRunFacts(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    principalId: string;
    run: RunRow;
    task: TaskAdmissionRow;
    taskVersion: number;
    status: RunStatus;
    reason: string | null;
    movedPin: MovedPin | null;
    runBase: RunBaseNote | null;
    /** The agent session that made the call (O50), or null. */
    agentSessionId: string | null;
    requestId: string;
    traceId: string;
  },
): Promise<void> {
  await transaction.query(
    `insert into bakery.audit_events (
       organization_id, principal_id, operation, resource_type, resource_id,
       outcome, request_id, trace_id, details, agent_session_id
     ) values ($1, $2, 'runs.create', 'workflow_run', $3, 'succeeded', $4, $5, $6::jsonb, $7)`,
    [
      options.organizationId,
      options.principalId,
      options.run.id,
      options.requestId,
      options.traceId,
      JSON.stringify(
        runCreateAuditDetails(
          options.status,
          options.reason,
          options.movedPin,
          options.runBase,
        ),
      ),
      options.agentSessionId,
    ],
  );
  if (options.status === "queued") {
    await requestRunStart(transaction, {
      organizationId: options.organizationId,
      applicationId: options.task.application_id,
      repositoryId: options.task.repository_id,
      taskId: options.task.id,
      conversationId: options.task.conversation_id,
      runId: options.run.id,
      runVersion: options.run.version,
      traceId: options.traceId,
    });
  } else {
    const sequence = await nextOrganizationSequence(
      transaction,
      options.organizationId,
    );
    await transaction.query(
      `insert into bakery.domain_events (
         organization_id, organization_sequence, event_type, schema_version,
         application_id, repository_id, task_id, conversation_id, aggregate_id,
         aggregate_version, payload, trace_id
       ) values ($1, $2, 'run.blocked', 1, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)`,
      [
        options.organizationId,
        sequence,
        options.task.application_id,
        options.task.repository_id,
        options.task.id,
        options.task.conversation_id,
        options.run.id,
        options.run.version,
        JSON.stringify({
          resourceId: options.run.id,
          resourceVersion: options.run.version,
          taskId: options.task.id,
          status: options.status,
          reason: options.reason,
        }),
        options.traceId,
      ],
    );
  }
  await appendTaskProjectionEvent(transaction, {
    organizationId: options.organizationId,
    eventType: "tasks.updated",
    taskId: options.task.id,
    version: options.taskVersion,
    applicationId: options.task.application_id,
    repositoryId: options.task.repository_id,
    conversationId: options.task.conversation_id,
    traceId: options.traceId,
  });
}

async function loadTaskForAdmission(
  transaction: PgTransactionClient,
  organizationId: string,
  taskId: string,
): Promise<TaskAdmissionRow> {
  const result = await transaction.query<TaskAdmissionRow>(
    `select id, application_id, repository_id, conversation_id, title,
            parent_task_id, priority, created_by, created_at, updated_at,
            description, task_type, status, archived_at, current_run_id, version,
            repository_profile_id, repository_profile_revision,
            repository_profile_digest, observation_id, observation_digest, base_revision,
            approval_policy, planning_only
       from bakery.tasks
      where organization_id = $1 and id = $2
      for update`,
    [organizationId, taskId],
  );
  const row = result.rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return row;
}

// Run admission locks the task's application before the workflow definition.
// The shared definition lock blocks a concurrent disable/update while allowing
// concurrent admissions to read the immutable published version. Deactivation
// may lock the definition only when it takes no application or task locks later.
async function loadWorkflowVersion(
  transaction: PgTransactionClient,
  organizationId: string,
  workflowVersionId: string,
): Promise<WorkflowVersionRow> {
  const result = await transaction.query<WorkflowVersionRow>(
    `select workflow_version.id, workflow_version.workflow_id,
            workflow_version.revision,
            workflow_version.normalized_spec, workflow_version.digest,
            workflow_version.status, workflow_definition.enabled
       from bakery.workflow_versions workflow_version
       join bakery.workflow_definitions workflow_definition
         on workflow_definition.organization_id = workflow_version.organization_id
        and workflow_definition.id = workflow_version.workflow_id
      where workflow_version.organization_id = $1
        and workflow_version.id = $2
      for share of workflow_definition`,
    [organizationId, workflowVersionId],
  );
  const row = result.rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  if (!row.enabled) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "workflow_disabled" },
    });
  }
  if (row.status !== "published") {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "workflow_not_published" },
    });
  }
  return row;
}

/**
 * The version a run starts from: the definition's active one. A catalog
 * definition is system managed and is run through ticket admission, which pins
 * its revision, never started directly by id. The refusal reads the
 * definition's immutable origin, like the authoring lock, and never the slug: a
 * person's own definition whose slug merely starts with "preset:" is theirs to
 * run, and a catalog definition under an ordinary slug is not.
 */
export async function loadActiveWorkflowVersionId(
  transaction: PgTransactionClient,
  organizationId: string,
  workflowId: string,
): Promise<string> {
  const result = await transaction.query<{
    origin_kind: string;
    enabled: boolean;
    active_version_id: string | null;
  }>(
    `select origin_kind, enabled, active_version_id
       from bakery.workflow_definitions
      where organization_id = $1
        and id = $2
        for share`,
    [organizationId, workflowId],
  );
  const row = result.rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  if (row.origin_kind === "catalog") {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "workflow_locked" },
    });
  }
  if (!row.enabled) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "workflow_disabled" },
    });
  }
  if (row.active_version_id === null) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "workflow_not_active" },
    });
  }
  return row.active_version_id;
}

export type TaskStartState = {
  status: string;
  currentRunId: string | null;
};

const DRAFT_TASK: TaskStartState = { status: "draft", currentRunId: null };

export async function writeTaskBasePins(
  transaction: PgTransactionClient,
  organizationId: string,
  taskId: string,
  pins: RepositoryExecutionPins,
  expected: TaskStartState = DRAFT_TASK,
): Promise<void> {
  const updated = await transaction.query(
    `update bakery.tasks
        set repository_profile_id = $3, repository_profile_revision = $4,
            repository_profile_digest = $5, observation_id = $6,
            observation_digest = $7, base_revision = $8, updated_at = now()
      where organization_id = $1 and id = $2 and status = $9
        and current_run_id is not distinct from $10
      returning id`,
    [
      organizationId,
      taskId,
      pins.repositoryProfileId,
      pins.repositoryProfileRevision,
      pins.repositoryProfileDigest,
      pins.observationId,
      pins.observationDigest,
      pins.baseSha,
      expected.status,
      expected.currentRunId,
    ],
  );
  if (updated.rows.length !== 1) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "repository_profile_not_current" },
    });
  }
}

export type ResolveBinding = typeof resolveExecutableBinding;

export async function repinTaskToCurrentBase(
  transaction: PgTransactionClient,
  organizationId: string,
  task: TaskAdmissionRow,
  restartsEndedRun = false,
  resolveBinding: ResolveBinding = resolveExecutableBinding,
  resolved?: RepositoryExecutionPins,
): Promise<TaskAdmissionRow> {
  const startable = restartsEndedRun ||
    (task.status === "draft" && task.current_run_id === null);
  if (!startable || task.repository_id === null) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "repository_profile_not_current" },
    });
  }
  const current = resolved ?? await resolveBinding(
    transaction,
    organizationId,
    requireTaskApplication(task),
    task.repository_id,
  );
  if (current.repositoryProfileId === task.repository_profile_id) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "repository_profile_not_current" },
    });
  }
  await writeTaskBasePins(transaction, organizationId, task.id, current, {
    status: task.status,
    currentRunId: task.current_run_id,
  });
  return Object.assign(task, {
    repository_profile_id: current.repositoryProfileId,
    repository_profile_revision: current.repositoryProfileRevision,
    repository_profile_digest: current.repositoryProfileDigest,
    observation_id: current.observationId,
    observation_digest: current.observationDigest,
    base_revision: current.baseSha,
  });
}

async function currentBinding(
  transaction: PgTransactionClient,
  organizationId: string,
  task: TaskAdmissionRow,
  resolveBinding: ResolveBinding,
): Promise<RepositoryExecutionPins> {
  try {
    return await resolveBinding(
      transaction,
      organizationId,
      requireTaskApplication(task),
      task.repository_id as string,
    );
  } catch (error) {
    if (
      error instanceof StandardError && error.code === "STATE_CONFLICT" &&
      error.params?.reason === "no_active_profile"
    ) {
      throw unprocessable(
        ["repositoryProfileId"],
        "repository_profile_required",
      );
    }
    throw error;
  }
}

function assertRequestedProfileMatches(
  resolved: RepositoryExecutionPins,
  requestedProfileId: string,
): void {
  const accepted = resolved.repositoryProfileId.toLowerCase();
  if (accepted === requestedProfileId) return;
  throw new StandardError({
    code: "STATE_CONFLICT",
    params: {
      reason: "repository_profile_mismatch",
      issues: [{
        path: ["repositoryProfileId"],
        code: "repository_profile_mismatch",
        message:
          `repositoryProfileId ${requestedProfileId} is not the profile the next run starts on. Send repositoryProfileId ${accepted}, or omit the field to use the active profile.`,
      }],
    },
  });
}

async function assertRunProfileRequestable(
  transaction: PgTransactionClient,
  organizationId: string,
  taskId: string,
  requestedProfileId: string,
  resolveBinding: ResolveBinding,
): Promise<void> {
  const result = await transaction.query<{
    application_id: string | null;
    repository_id: string | null;
    repository_profile_id: string | null;
  }>(
    `select application_id, repository_id, repository_profile_id
       from bakery.tasks
      where organization_id = $1 and id = $2`,
    [organizationId, taskId],
  );
  const task = result.rows[0];
  if (
    task === undefined || task.repository_id === null ||
    task.application_id === null
  ) return;
  const requested = requestedProfileId.toLowerCase();
  if (requested === task.repository_profile_id) return;
  const resolved = await resolveBinding(
    transaction,
    organizationId,
    task.application_id,
    task.repository_id,
  );
  assertRequestedProfileMatches(resolved, requested);
}

export async function loadRunProfile(
  transaction: PgTransactionClient,
  organizationId: string,
  task: TaskAdmissionRow,
  requestedProfileId: string | undefined,
  restartsEndedRun: boolean,
  resolveBinding: ResolveBinding = resolveExecutableBinding,
): Promise<ProfileRow> {
  if (task.repository_id === null) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "repository_required" },
    });
  }
  const requestedCurrent = requestedProfileId === undefined
    ? await currentBinding(transaction, organizationId, task, resolveBinding)
    : undefined;
  const profileId = (requestedCurrent?.repositoryProfileId ??
    requestedProfileId ?? "").toLowerCase();
  if (profileId !== task.repository_profile_id) {
    const resolved = requestedCurrent ?? await resolveBinding(
      transaction,
      organizationId,
      requireTaskApplication(task),
      task.repository_id,
    );
    const current = { ...resolved, repositoryProfileId: profileId };
    assertRequestedProfileMatches(resolved, profileId);
    const repinned = await repinTaskToCurrentBase(
      transaction,
      organizationId,
      task,
      restartsEndedRun,
      resolveBinding,
      current,
    );
    return await loadRunProfile(
      transaction,
      organizationId,
      repinned,
      profileId,
      restartsEndedRun,
      resolveBinding,
    );
  }
  const result = await transaction.query<PersistedProfileRow>(
    `select p.id, p.repository_id, r.application_id, p.revision, p.digest,
            p.config, r.archived_at, r.active_profile_id, r.default_branch
       from bakery.repository_profiles p
       join bakery.repositories r
         on r.organization_id = p.organization_id and r.id = p.repository_id
      where p.organization_id = $1 and p.id = $2
        and p.repository_id = $3 and r.application_id = $4
      for share of r`,
    [
      organizationId,
      profileId,
      task.repository_id,
      task.application_id,
    ],
  );
  const profile = result.rows[0];
  if (!profile) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  if (profile.archived_at !== null) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "repository_archived" },
    });
  }
  const profileConfig = RepositoryVersionedProfileConfigSchema.safeParse(
    profile.config,
  );
  if (
    profile.active_profile_id !== profile.id &&
    !(profileConfig.success &&
      isStartBranchProfile(profileConfig.data, profile.default_branch))
  ) {
    const repinned = await repinTaskToCurrentBase(
      transaction,
      organizationId,
      task,
      restartsEndedRun,
      resolveBinding,
    );
    return await loadRunProfile(
      transaction,
      organizationId,
      repinned,
      repinned.repository_profile_id ?? undefined,
      restartsEndedRun,
      resolveBinding,
    );
  }
  if (
    task.repository_profile_revision === null ||
    task.repository_profile_digest === null
  ) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "repository_profile_pin_mismatch" },
    });
  }
  const admitted = await admitRepositoryProfile(
    transaction,
    {
      organizationId,
      applicationId: requireTaskApplication(task),
      repositoryId: task.repository_id,
    },
    profile,
    {
      repositoryProfileId: task.repository_profile_id,
      repositoryProfileRevision: task.repository_profile_revision,
      repositoryProfileDigest: task.repository_profile_digest,
      observationId: task.observation_id,
      observationDigest: task.observation_digest,
      baseSha: task.base_revision,
    },
  );
  return {
    ...profile,
    config: admitted.config,
    observationId: admitted.observationId,
    observationDigest: admitted.observationDigest,
    baseSha: admitted.baseSha,
  };
}

async function loadDependencies(
  transaction: PgTransactionClient,
  organizationId: string,
  taskId: string,
): Promise<readonly DependencyRow[]> {
  const result = await transaction.query<DependencyRow>(
    `select d.depends_on_task_id, prerequisite.status,
            prerequisite.application_id
       from bakery.task_dependencies d
       join bakery.tasks prerequisite
         on prerequisite.organization_id = d.organization_id
        and prerequisite.id = d.depends_on_task_id
      where d.organization_id = $1 and d.task_id = $2
      order by d.created_at asc, d.id asc
      for share of prerequisite`,
    [organizationId, taskId],
  );
  return result.rows;
}

function jobInputsEstimate(
  inputs: unknown,
  repositoryProfile: unknown,
): Record<string, unknown> {
  return {
    inputs,
    stepOutputAllowance: "x".repeat(STEP_OUTPUT_ALLOWANCE_BYTES),
    ...(repositoryProfile === null ? {} : { repositoryProfile }),
  };
}

function briefRoomBytes(
  inputs: unknown,
  repositoryProfile: unknown,
): number {
  const { brief: _brief, instructions: _instructions, ...rest } =
    inputs as Record<string, unknown>;
  return EXECUTION_JOB_INPUT_BYTES_MAX -
    jsonBytes(jobInputsEstimate(rest, repositoryProfile), ["inputs"]);
}

const PRESET_INSTRUCTIONS_MIN_LENGTH = 1_000;

function assertInstructionsKept(wanted: unknown, kept: unknown): void {
  const full = (wanted as { instructions?: string }).instructions;
  if (full === undefined) return;
  const { instructions } = kept as { instructions: string };
  const minimum = Math.min(PRESET_INSTRUCTIONS_MIN_LENGTH, full.length);
  if (instructions.length >= minimum) return;
  throw new StandardError({
    code: "UNPROCESSABLE",
    params: {
      issues: [{
        path: ["description"],
        code: "inputs_too_large",
        message:
          `Only ${instructions.length} characters of the task instructions fit beside this repository's profile and rules, and a run needs at least ${minimum}. Shorten the task description or the repository rules.`,
      }],
    },
  });
}

function assertJobInputsFit(
  snapshot: RunSnapshot,
  options: { strict: boolean },
): void {
  const inputsPath = options.strict ? ["description"] : ["inputs"];
  const withProfile = (profile: unknown) =>
    jobInputsEstimate(
      snapshot.inputs,
      snapshot.repositoryProfile === null ? null : profile,
    );
  if (executionJobInputFitsTransport(withProfile(snapshot.repositoryProfile))) {
    return;
  }
  // Name the pinned rules when they alone push the input over the bound.
  const { repositoryRules: _pin, ...bareProfile } =
    snapshot.repositoryProfile ?? {};
  if (
    snapshot.repositoryProfile !== null &&
    executionJobInputFitsTransport(withProfile(bareProfile))
  ) {
    throw unprocessable(["repositoryRules"], "repository_rules_too_large");
  }
  throw unprocessable(inputsPath, "inputs_too_large");
}

const RESTARTABLE_ENDINGS: ReadonlySet<string> = new Set([
  "failed",
  "canceled",
]);

export async function currentRunEnded(
  transaction: PgTransactionClient,
  organizationId: string,
  task: { status: string; current_run_id: string | null },
): Promise<boolean> {
  if (task.status === "completed") return true;
  if (task.current_run_id === null) return false;
  const current = await transaction.query<
    { status: string; stopped: boolean }
  >(
    `select status, status = 'canceled' and outcome is not null as stopped
       from bakery.workflow_runs
      where organization_id = $1 and id = $2
      for update`,
    [organizationId, task.current_run_id],
  );
  const run = current.rows[0];
  if (run === undefined) return false;
  return RESTARTABLE_ENDINGS.has(task.status)
    ? run.status === task.status
    : run.stopped;
}

async function loadOpenRun(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<RunRow | null> {
  const result = await transaction.query<RunRow>(
    `select id, kind, task_id, workflow_version_id, skill_source_id,
            repository_profile_id, repository_profile_revision,
            repository_profile_digest, observation_id, observation_digest,
            base_revision, null::text as workspace_base_sha,
            requested_by, inngest_run_id, status, budget_limit_usd, environment,
            started_at, finished_at, created_at, updated_at, version
       from bakery.workflow_runs
      where organization_id = $1 and id = $2
        and status not in ('completed', 'failed', 'canceled')
      for update`,
    [organizationId, runId],
  );
  return result.rows[0] ?? null;
}

async function columnReentry(
  transaction: PgTransactionClient,
  organizationId: string,
  task: { id: string; status: string; current_run_id: string | null },
): Promise<{ run: RunRow; column: string } | null> {
  if (task.status !== "draft" || task.current_run_id === null) return null;
  const run = await loadOpenRun(
    transaction,
    organizationId,
    task.current_run_id,
  );
  if (run === null) return null;
  const startingVisit = await transaction.query<{ to_status: string }>(
    `select to_status from bakery.task_column_visits
      where organization_id = $1 and task_id = $2 and run_id = $3
      order by visited_at desc, id desc
      limit 1`,
    [organizationId, task.id, run.id],
  );
  const column = startingVisit.rows[0]?.to_status;
  return column === undefined ? null : { run, column };
}

async function taskGatesChoice(
  transaction: PgTransactionClient,
  organizationId: string,
  task: { id: string; approval_policy: unknown },
): Promise<"plan" | "none" | undefined> {
  const latest = await transaction.query<{ gates: "plan" | "none" }>(
    `select snapshot -> 'inputs' ->> 'gates' as gates
       from bakery.workflow_runs
      where organization_id = $1 and task_id = $2
        and snapshot -> 'inputs' ->> 'gates' in ('plan', 'none')
      order by created_at desc, id desc
      limit 1`,
    [organizationId, task.id],
  );
  return latest.rows[0]?.gates ??
    effectiveApprovalPolicy(task.approval_policy).gates;
}

async function resolveRunPlacement(
  transaction: PgTransactionClient,
  organizationId: string,
  workerHostId: string | undefined,
  placement: RunPlacement | undefined,
): Promise<RunPlacement | Record<string, never>> {
  if (workerHostId === undefined) {
    return placement === undefined ? {} : RunPlacementSchema.parse(placement);
  }
  const machine = await transaction.query<{
    name: string;
    status: string;
    desired_mode: string;
    last_heartbeat_at: Date | null;
    now: Date;
  }>(
    `select name, status, desired_mode, last_heartbeat_at,
            clock_timestamp() as now
       from bakery.worker_hosts
      where organization_id = $1 and id = $2
        and archived_at is null and status <> 'revoked'`,
    [organizationId, workerHostId],
  );
  const host = machine.rows[0];
  if (host === undefined) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "machine_unavailable" },
    });
  }
  const refusal = pinnedMachineRefusal(
    host.name,
    workerHostStatus({
      status: host.status,
      desiredMode: host.desired_mode,
      connectivity: connectivityState(host.last_heartbeat_at, host.now),
    }),
  );
  if (refusal !== null) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: {
        reason: refusal.reason,
        issues: [{
          path: ["workerHostId"],
          message: refusal.message,
          code: refusal.reason,
        }],
      },
    });
  }
  const base = RunPlacementSchema.parse(placement ?? {});
  return {
    ...base,
    requirements: { ...base.requirements, workerHostId },
  };
}

export type RunBaseNote =
  | "head_unreadable"
  | "head_not_ready"
  | "check_pending";

export function runBaseNote(result: RunStartBaseResult): RunBaseNote | null {
  if (result.outcome === "head_unknown") return "head_unreadable";
  if (result.outcome === "head_not_ready") return "head_not_ready";
  if (result.check === "timed_out") return "check_pending";
  return null;
}

export async function refreshBaseForRun(
  runStartBase: RunStartBase,
  scope: RepositoryScope,
  signal: AbortSignal,
): Promise<RunStartBaseResult> {
  const result = await runStartBase(scope, signal);
  if (result.check === "timed_out") {
    throw new StandardError({
      code: "DEPENDENCY_UNAVAILABLE",
      params: {
        reason: REPOSITORY_CHECK_IN_PROGRESS,
        retryAfterSeconds: result.retryAfterSeconds ??
          RUN_START_BASE_RETRY_SECONDS,
      },
    });
  }
  if (result.outcome === "check_refused" && result.check === null) {
    throw new StandardError({
      code: "DEPENDENCY_UNAVAILABLE",
      params: {
        reason: result.refusal ?? "repository_check_refused",
        outcome: result.outcome,
      },
    });
  }
  return result;
}

type Settled<T> =
  | Readonly<{ value: T }>
  | Readonly<{ refusal: StandardError }>;

async function settled<T>(work: () => Promise<T>): Promise<Settled<T>> {
  try {
    return { value: await work() };
  } catch (error) {
    if (error instanceof StandardError) return { refusal: error };
    throw error;
  }
}

export type RunPrepared = {
  runBase?: RunBaseNote;
  startBranch?: Settled<ResolvedStartBranch>;
};

export type AfterCommit = () => Promise<RunPrepared | undefined>;

export async function prepareRunBaseRefresh(
  context: ActionContext,
  input: RunCreateInput,
  runStartBase: RunStartBase | undefined,
  resolveBinding: ResolveBinding = resolveExecutableBinding,
  connected?: ConnectedRepositoryDependencies,
): Promise<AfterCommit | undefined> {
  if (input.executionMode !== "repository") return undefined;
  const { startBranch } = input;
  if (runStartBase === undefined && startBranch === undefined) return undefined;
  const { transaction, organizationId } = requireWorkTransaction(context);
  const taskId = context.params.id;
  if (!taskId) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  if (input.repositoryProfileId !== undefined) {
    await assertRunProfileRequestable(
      transaction,
      organizationId,
      taskId,
      input.repositoryProfileId,
      resolveBinding,
    );
  }
  const taskScope = await loadTaskScope(
    transaction,
    organizationId,
    taskId,
    undefined,
    false,
  );
  const repositoryId = taskScope.repository_id;
  if (repositoryId === null) return undefined;
  const signal = context.signal;
  const branchResolution = startBranch === undefined
    ? undefined
    : await settled(async () => {
      assertStartBranchRequest(input);
      return await prepareStartBranch(
        transaction,
        connected,
        {
          organizationId,
          applicationId: taskScope.application_id ?? "",
          repositoryId,
        },
        { ...input, startBranch },
        signal,
      );
    });
  return async () => {
    const note = runStartBase === undefined ? null : runBaseNote(
      await refreshBaseForRun(
        runStartBase,
        { organizationId, repositoryId },
        signal,
      ),
    );
    const resolved = branchResolution === undefined
      ? undefined
      : "refusal" in branchResolution
      ? branchResolution
      : await settled(branchResolution.value);
    if (note === null && resolved === undefined) return undefined;
    return {
      ...(note === null ? {} : { runBase: note }),
      ...(resolved === undefined ? {} : { startBranch: resolved }),
    };
  };
}

function preparedStartBranch(
  context: ActionContext,
  input: RunCreateInput,
  repositoryId: string,
): ResolvedStartBranch | null {
  if (input.startBranch === undefined) return null;
  const resolution = (context.prepared as RunPrepared | undefined)?.startBranch;
  if (resolution === undefined) startBranchUnverifiable();
  if ("refusal" in resolution) throw resolution.refusal;
  const { value } = resolution;
  if (
    value.branch !== input.startBranch || value.repositoryId !== repositoryId ||
    (input.startSha !== undefined && value.startSha !== input.startSha)
  ) startBranchUnverifiable();
  return value;
}

async function runStartPoint(
  context: ActionContext,
  input: RunCreateInput,
  run: {
    transaction: PgTransactionClient;
    organizationId: string;
    task: { id: string; repository_id: string | null };
    repositoryId: string | null;
    continuation: ContinuedPullRequest | null;
  },
): Promise<
  Pick<
    RunSnapshot,
    | "continuesPullRequest"
    | "continuesBranch"
    | "startBranch"
    | "startsFromBase"
  >
> {
  const { transaction, organizationId, task, continuation } = run;
  const named = preparedStartBranch(context, input, run.repositoryId ?? "");
  if (named !== null) {
    return await startPointForNamedBranch(
      transaction,
      organizationId,
      task.id,
      named,
    );
  }
  if (continuation !== null) return { continuesPullRequest: continuation };
  return await startPointForRerun(
    transaction,
    organizationId,
    task,
    input.startFresh === true,
  ) ?? {};
}

function preparedRunBase(context: ActionContext): RunBaseNote | null {
  const runBase = (context.prepared as RunPrepared | undefined)?.runBase;
  return runBase ?? null;
}

export async function createRunCommand(
  context: ActionContext,
  input: RunCreateInput,
  options: {
    placement?: RunPlacement;
    storageConnections?: StorageConnectionDeps;
    blobStore?: OrganizationBlobStore;
  } = {},
): Promise<RunOutput> {
  const { transaction, organizationId, principalId } = requireWorkTransaction(
    context,
  );
  // A backup holds the installation: no run is admitted until it lets go.
  await assertNotQuiesced(transaction, "intake");
  requireCommandMetadata(context);
  const taskId = context.params.id;
  if (!taskId) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  const taskScope = await loadTaskScope(
    transaction,
    organizationId,
    taskId,
    undefined,
    false,
  );
  if (taskScope.application_id !== null) {
    await lockApplication(
      transaction,
      organizationId,
      taskScope.application_id,
    );
  }
  const task = await loadTaskForAdmission(
    transaction,
    organizationId,
    taskId,
  );
  // Stage policy: planning-only tasks start nothing, and a plan stage that waits
  // for a human consumes its approval here, in this transaction, before any
  // other check. Every later failure rolls the consumption back with the rest.
  const approvedPlan = await admitStagePolicy(transaction, {
    organizationId,
    principalId,
    task,
    approvalId: input.approvalId,
    requestId: context.requestId,
    traceId: context.traceId,
  });
  if (task.archived_at !== null) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "task_archived" },
    });
  }
  const reentry = await columnReentry(transaction, organizationId, task);
  if (reentry !== null) {
    const reentered = await changeTaskStatus(transaction, {
      organizationId,
      taskId: task.id,
      toStatus: reentry.column,
      fromStatus: task.status,
      guardRunId: reentry.run.id,
      startedRunId: null,
    });
    if (reentered === null) {
      throw new StandardError({ code: "STATE_CONFLICT" });
    }
    return toRun(reentry.run);
  }
  const endedRunRestarts = await currentRunEnded(
    transaction,
    organizationId,
    task,
  );
  const continuation = await pullRequestForNewRun(
    transaction,
    organizationId,
    task,
    endedRunRestarts,
  );
  const restartsEndedRun = endedRunRestarts ||
    (continuation !== null && task.status === "completed");
  if (
    !restartsEndedRun &&
    (task.status !== "draft" || task.current_run_id !== null)
  ) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "task_not_startable" },
    });
  }
  // A suspended ticket request owns the decision: no run starts for its task.
  const ticketBlock = await ticketRequestBlocksRun(
    transaction,
    organizationId,
    task.id,
  );
  if (ticketBlock !== null) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: ticketBlock },
    });
  }

  const preset = input.presetId === undefined
    ? undefined
    : workflowPresetById(input.presetId);
  if (input.presetId !== undefined && !preset) {
    throw unprocessable(["presetId"], "preset_unknown");
  }
  if (preset && input.inputs !== undefined) {
    throw unprocessable(["inputs"], "inputs_not_allowed_with_preset");
  }
  if (
    input.gates !== undefined && (!preset || !presetDeclaresGates(preset))
  ) {
    throw unprocessable(["gates"], "gates_not_accepted");
  }
  if (
    input.mediaConnectionId !== undefined &&
    (!preset || !presetDeclaresMedia(preset))
  ) {
    throw unprocessable(["mediaConnectionId"], "media_connection_not_accepted");
  }
  const restartedInputs = input.restartOfRunId === undefined
    ? undefined
    : await restartedRunInputs(transaction, {
      organizationId,
      taskId: task.id,
      request: { ...input, restartOfRunId: input.restartOfRunId },
    });
  const workflowVersionId = preset
    ? await ensurePresetWorkflowVersion(
      transaction,
      organizationId,
      principalId,
      preset,
    )
    : input.workflowId !== undefined
    ? await loadActiveWorkflowVersionId(
      transaction,
      organizationId,
      input.workflowId,
    )
    : input.workflowVersionId;
  if (workflowVersionId === undefined) {
    throw unprocessable(["workflowVersionId"], "workflow_version_required");
  }
  const workflow = await loadWorkflowVersion(
    transaction,
    organizationId,
    workflowVersionId,
  );
  await assertWorkflowVersionValid(workflow);
  await assertStepSkillsAllowed(transaction, {
    organizationId,
    workflowId: workflow.workflow_id,
    definition: workflow.normalized_spec,
  });
  const calledWorkflows = await loadCalledWorkflows(
    transaction,
    organizationId,
    workflow.normalized_spec,
  );
  await assertCalledStepSkillsAllowed(transaction, {
    organizationId,
    calls: calledWorkflows,
  });

  const namedBudgetUsd = input.budgetLimitUsd ?? preset?.defaultBudgetLimitUsd;
  const budgetLimitUsd = capBudgetAtWorkflowCeiling(
    namedBudgetUsd === undefined
      ? undefined
      : validateBudgetLimitUsd(namedBudgetUsd),
    workflowCeilingUsd(workflow),
  );
  const presetMedia = preset && presetDeclaresMedia(preset)
    ? await bindPresetMedia(transaction, {
      organizationId,
      principalId,
      workflowId: workflow.workflow_id,
      workflowVersionId,
      preset,
      chosenConnectionId: input.mediaConnectionId,
    })
    : undefined;
  const gates = input.gates ??
    (preset && presetDeclaresGates(preset)
      ? await taskGatesChoice(transaction, organizationId, task)
      : undefined);
  const references = await readRunReferences(
    transaction,
    { organizationId, principalId, context },
    task.id,
  );
  const teamNotes = await readTeamNotes(transaction, organizationId, task);
  const briefed = {
    ...task,
    referenceNotes: references.notes,
    request: input.request ?? null,
    teamNotes,
  };
  const suppliedInputs = preset
    ? {
      ...presetRunInputs(preset, briefed, approvedPlan, gates),
      ...(presetMedia === undefined ? {} : { media: presetMedia }),
    }
    : restartedInputs ?? (input.inputs === undefined ? null : input.inputs);
  validateRunInputs(suppliedInputs);
  // A storage path an input names is resolved now, to the version it points at,
  // and the run keeps that pin; the path stays only as a label.
  if (preset && input.inputPaths !== undefined) {
    throw unprocessable(["inputPaths"], "input_paths_not_allowed_with_preset");
  }
  const storageConnections = options.storageConnections;
  const { inputs, resolved: resolvedInputPaths } = await resolveInputPaths(
    transaction,
    {
      organizationId,
      principalId,
      context,
      inputs: suppliedInputs,
      inputPaths: input.inputPaths,
      ...(storageConnections === undefined ? {} : {
        connections: (path: string) => {
          authorizeConnectionReads(context);
          return ingestConnectionInput(
            context,
            transaction,
            { isAdmin: false },
            storageConnections,
            { organizationId, principalId, taskId: task.id, path },
          );
        },
      }),
    },
  );
  validateRunInputs(inputs);
  if (input.startFresh === true && input.executionMode !== "repository") {
    throw unprocessable(["startFresh"], "start_fresh_needs_repository");
  }
  assertStartBranchRequest(input);
  const uploaded = await resolveRunAttachments(transaction, {
    organizationId,
    principalId,
    context,
    taskId: task.id,
    skipUnusable: input.attachmentVersionIds === undefined,
    versionIds: await requestedAttachmentIds(transaction, {
      organizationId,
      taskId: task.id,
      named: input.attachmentVersionIds,
    }),
  });

  const pinBeforeAdmission = {
    repositoryProfileId: task.repository_profile_id,
    repositoryProfileRevision: task.repository_profile_revision,
  };
  let profile: ProfileRow | null = null;
  if (input.executionMode === "repository") {
    profile = await loadRunProfile(
      transaction,
      organizationId,
      task,
      input.repositoryProfileId,
      restartsEndedRun,
    );
  } else if (input.repositoryProfileId !== undefined) {
    // A repository profile is the code form of a scope profile, so it has no
    // meaning on a run that mounts no repository. The maintenance-only rule is
    // gone (O23): any work type may run without a repository, because work type
    // is an organization label the kernel never branches on.
    throw unprocessable(
      ["repositoryProfileId"],
      "repository_profile_not_allowed",
    );
  }

  const { folders, requirement: workspaceRequirement } =
    await resolveProjectWorkspaces(transaction, {
      organizationId,
      applicationId: task.application_id,
      normalizedSpec: workflow.normalized_spec,
    });
  if (input.executionMode === "cloud_only" && workspaceRequirement.required) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "repository_required" },
    });
  }
  // Step defaults come from the project's scope profile, not the repository
  // profile (O23): every run of the project pins the published revision, and a
  // project that has published none runs on the empty baseline.
  const storedScopeProfile = task.application_id === null
    ? null
    : await readProjectScopeProfile(
      transaction,
      organizationId,
      task.application_id,
    );
  const scopeProfile = {
    applicationId: task.application_id,
    ...resolveScopeProfileDefaults({
      organizationId,
      applicationId: task.application_id,
      profile: storedScopeProfile === null ? null : {
        applicationId: storedScopeProfile.applicationId,
        revision: storedScopeProfile.revision,
        digest: storedScopeProfile.digest,
        checkCommands: storedScopeProfile.checkCommands,
        rules: storedScopeProfile.rules,
      },
    }),
  };
  // Every run is a compiled plan (#400): the engine decides each step as the
  // run goes. A document the plan compiler refuses, the retired flat grammar
  // (a bare step list with no compiler fields) included, is refused here as
  // `workflow_plan_not_compilable`, before anything is written.
  const planAdmission: PlanAdmission = await resolvePlanAdmission(
    transaction,
    {
      organizationId,
      definition: workflow.normalized_spec,
      requiresRepository: workspaceRequirement.required,
      profileAgentBindings: profile === null
        ? await repositoryAgentBindings(
          transaction,
          organizationId,
          task.repository_id,
        )
        : profile.config.agentBindings,
      profileFallbackAgentBindings: profile === null
        ? await repositoryFallbackAgentBindings(
          transaction,
          organizationId,
          task.repository_id,
        )
        : profile.config.fallbackAgentBindings,
      agentId: input.agentId,
    },
  );
  await assertNoQuotaBlock(transaction, {
    organizationId,
    agents: quotaBlockedAgentsOf(planAdmission),
    now: new Date(),
  });
  const supplied = withTargetFirst(
    await resolveRunTarget(context, {
      taskId: task.id,
      document: planAdmission.document,
      blobStore: options.blobStore,
    }),
    references.files,
  );
  const attachments = withTargetFirst(
    supplied,
    input.attachmentVersionIds === undefined
      ? fitDefaultAttachments(supplied, uploaded)
      : uploaded,
  );
  const filesWorkspaces = await admitFilesWorkspaces(transaction, {
    organizationId,
    principalId,
    declared: workspaceRequirement.workspaces,
    folders,
  });

  const boundConnectionIds = [
    ...new Set(
      buildWorkflowPlan(planAdmission.document).steps.flatMap((step) =>
        boundStepConnections(step.files)
      ),
    ),
  ];
  if (boundConnectionIds.length > 0) authorizeConnectionReads(context);
  await assertConnectionsBindable(context, transaction, { isAdmin: false }, {
    organizationId,
    principalId,
    connectionIds: boundConnectionIds,
  });

  // A plan binds a repository through its inputs, and that binding is only
  // meaningful if the run is actually bound to that repository. Without this
  // a caller could point a step at a repository the task never had, and
  // nothing downstream would notice: `$task.repositoryId` is the task's own
  // (nullable) repository while `$input.repositoryId` is whatever was sent.
  await assertSuppliedRepositoryIsBound(
    transaction,
    organizationId,
    task,
    inputs,
  );

  // A plan that reviews freezes its loop bounds from the plan itself (its
  // `repeat` bound); a plan without a review freezes none.
  const reviewLoop: ReviewLoopLimits | null = planReviewLoopLimits(
    planAdmission.document,
  );
  // A plan that reviews and repairs runs checks and a review after implement, so
  // a profile whose fixed policy denies one of those effects must fail here, not
  // after implement spends.
  if (
    reviewLoop !== null && profile !== null &&
    fixedPolicyDeniesSteps(profile.config, planAdmission.sites)
  ) {
    throw unprocessable(["repositoryProfileId"], "profile_effect_denied");
  }
  if (await spendLimitsEnforced(transaction, organizationId)) {
    assertBudgetCoversReservations(
      planAdmission.sites.map((site) => ({
        key: site.qualifiedId,
        action: site.action,
      })),
      planAdmission.stepAgents,
      budgetLimitUsd,
    );
    assertBudgetCoversToolCosts(planAdmission.document, budgetLimitUsd);
  }

  const dependencies = await loadDependencies(
    transaction,
    organizationId,
    task.id,
  );
  if (
    dependencies.some((dependency) =>
      dependency.application_id !== task.application_id
    )
  ) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "dependency_application_mismatch" },
    });
  }
  const dependencySnapshot = dependencies.map((dependency) => ({
    taskId: dependency.depends_on_task_id,
    status: dependency.status,
  }));
  const readiness = resolveDependencyReadiness(dependencySnapshot);
  // A lane child also waits for its prerequisite lanes' committed typed outputs.
  const lane = await evaluateLaneAdmission(
    transaction,
    organizationId,
    task.id,
  );
  // An early lane start is refused before anything is written: no run, task
  // stays draft, and the same start succeeds once prerequisite outputs commit.
  if (lane?.reason) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: lane.reason },
    });
  }
  const status: RunStatus = readiness.status;
  const reason = readiness.reason;
  const fixedPolicy = profile?.config.schemaVersion === 2
    ? profile.config.fixedPolicy
    : undefined;
  const fixedPolicyPins = fixedPolicy === undefined
    ? {}
    : await fixedPolicyPinsOf(fixedPolicy);
  // The one rules read of this admission (organization baseline and pinned
  // profile together). The snapshot freezes it; nothing reads rules again.
  const pinnedRules = profile === null
    ? null
    : await pinEffectiveRepositoryRules(
      transaction,
      organizationId,
      {
        repositoryId: profile.repository_id,
        id: profile.id,
        revision: profile.revision,
        digest: profile.digest,
        repositoryRules: profile.config.repositoryRules,
      },
    );
  // The run's own steps must carry every check the pinned rules require; this
  // evaluates only the run being admitted, never a run already admitted.
  if (pinnedRules !== null) {
    // A plan is read through its shape: a check counts only when it runs
    // after the last revision on every path through the plan.
    assertPlanSatisfiesRules(pinnedRules, planAdmission.document);
  }
  const repositoryProfile = profile === null || pinnedRules === null ? null : {
    organizationId,
    applicationId: profile.application_id,
    repositoryId: profile.repository_id,
    id: profile.id,
    revision: profile.revision,
    digest: profile.digest,
    config: profile.config,
    observationId: profile.observationId,
    observationDigest: profile.observationDigest,
    baseSha: profile.baseSha,
    ...fixedPolicyPins,
    repositoryRules: pinnedRules,
  };
  const fittedInputs = preset === undefined || repositoryProfile === null
    ? inputs
    : {
      ...inputs as Record<string, unknown>,
      ...presetRunInputs(
        preset,
        briefed,
        approvedPlan,
        gates,
        briefRoomBytes(inputs, repositoryProfile),
      ),
    };
  // What a plan run freezes beside the sections every run has, read back the
  // way the engine reads it before anything is inserted. The `$task` is the
  // task as it is at admission.
  const planSections = await writePlanRun({
    document: planAdmission.document,
    task: toTask(
      {
        ...task,
        archived_at: task.archived_at === null
          ? null
          : new Date(task.archived_at),
        created_at: new Date(task.created_at),
        updated_at: new Date(task.updated_at),
      } as TaskRow,
    ),
    inputs: fittedInputs,
    agents: planAdmission.agents,
    actionAgents: planAdmission.actionAgents,
  });
  const builtSnapshot = buildRunSnapshot({
    executionMode: input.executionMode,
    inputs: planSections.inputs,
    workflow: {
      id: workflow.id,
      revision: workflow.revision,
      digest: workflow.digest,
      normalizedSpec: workflow.normalized_spec,
    },
    repositoryProfile,
    // A plan freezes no per-step agent or action binding (its agents are in
    // `planAgents`); the keys stay for readers that still look at both.
    stepAgents: {},
    stepActions: {},
    dependencies: dependencySnapshot,
    reviewLoop,
    workspaceRequirement,
    scopeProfile,
  });
  const laneSnapshot: RunSnapshot = lane === null ? builtSnapshot : {
    ...builtSnapshot,
    admission: { ...builtSnapshot.admission, status, reason },
    coordination: lane.snapshot,
  };
  const snapshot: RunSnapshot = {
    ...laneSnapshot,
    ...(attachments.length === 0 ? {} : {
      attachmentVersionIds: attachments.map((item) => item.versionId),
    }),
    ...(input.startFresh === true ? { startFresh: true as const } : {}),
    ...await runStartPoint(context, input, {
      transaction,
      organizationId,
      task,
      repositoryId: profile?.repository_id ?? null,
      continuation,
    }),
    ...await stepSkillsSection(
      transaction,
      organizationId,
      planAdmission.document,
      [workflow.normalized_spec, ...calledWorkflows.values()],
    ),
    ...(references.skills.length === 0 ? {} : {
      taskSkills: await taskSkillPins(
        transaction,
        organizationId,
        references.skills,
        Object.values(planAdmission.agents).flatMap((agent) =>
          agent.skillRefs.map((pin) => pin.versionId)
        ),
      ),
    }),
    ...(folders.size === 0 ? {} : {
      filesWorkspaces,
      filesWriters: filesWritersOf(
        buildWorkflowPlan(planAdmission.document).steps,
        filesWorkspaces,
      ),
    }),
    runtime: planSections.runtime,
    task: planSections.task,
    planAgents: planSections.planAgents,
    planActionAgents: planSections.planActionAgents,
    ...(Object.keys(planAdmission.fallbacks).length === 0
      ? {}
      : { planFallbacks: planAdmission.fallbacks }),
  };

  if (preset || snapshot.repositoryProfile !== null) {
    assertJobInputsFit(snapshot, { strict: preset !== undefined });
  }
  if (preset !== undefined) assertInstructionsKept(inputs, fittedInputs);

  const inserted = await transaction.query<RunRow>(
    `insert into bakery.workflow_runs (
       organization_id, task_id, workflow_version_id,
       repository_profile_id, requested_by, status, snapshot,
       budget_limit_usd, application_id, repository_id,
       repository_profile_revision, repository_profile_digest,
       observation_id, observation_digest, base_revision, environment, placement,
       version
     ) values (
       $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13, $14, $15, $16,
       $17::jsonb, 1
     )
     returning id, kind, task_id, workflow_version_id, skill_source_id,
       repository_profile_id, repository_profile_revision,
       repository_profile_digest, observation_id, observation_digest, base_revision,
       null::text as workspace_base_sha,
       requested_by, inngest_run_id, status, budget_limit_usd, environment,
       started_at, finished_at, created_at, updated_at, version`,
    [
      organizationId,
      task.id,
      workflow.id,
      profile?.id ?? null,
      principalId,
      status,
      JSON.stringify(snapshot),
      budgetLimitUsd,
      profile?.application_id ?? null,
      profile?.repository_id ?? null,
      profile?.revision ?? null,
      profile?.digest ?? null,
      profile?.observationId ?? null,
      profile?.observationDigest ?? null,
      profile?.baseSha ?? null,
      input.environment ?? "live",
      JSON.stringify(
        await resolveRunPlacement(
          transaction,
          organizationId,
          input.workerHostId,
          options.placement,
        ),
      ),
    ],
  );
  const run = inserted.rows[0];
  if (!run) throw new Error("RUN_INSERT_FAILED");
  // A plan run has no steps here: the engine appends each one as the plan
  // decides it.
  // Pin the exact version each declared input resolved to, now, so a later
  // publication of the same path cannot change what this run reads.
  await pinDeclaredRunInputs(transaction, {
    organizationId,
    runId: run.id,
    inputs,
  });
  await recordInputPaths(transaction, {
    organizationId,
    runId: run.id,
    resolved: resolvedInputPaths,
  });
  await recordRunAttachments(transaction, {
    organizationId,
    runId: run.id,
    attachments,
    resolved: resolvedInputPaths,
  });
  await startFilesWorkspaces(transaction, {
    organizationId,
    runId: run.id,
    principalId,
    declared: workspaceRequirement.workspaces,
    workspaces: filesWorkspaces,
  });
  if (approvedPlan !== null) {
    await transaction.query(
      `update bakery.questions
          set consumed_by_run_id = $3
        where organization_id = $1 and id = $2`,
      [organizationId, input.approvalId, run.id],
    );
  }
  const taskUpdate = await changeTaskStatus(transaction, {
    organizationId,
    taskId: task.id,
    toStatus: status,
    fromStatus: task.status,
    guardRunId: task.current_run_id,
    setCurrentRunId: run.id,
    startedRunId: run.id,
  });
  if (taskUpdate === null) {
    throw new StandardError({ code: "STATE_CONFLICT" });
  }
  await appendRunFacts(transaction, {
    organizationId,
    principalId,
    run,
    task,
    taskVersion: taskUpdate.version,
    status,
    reason,
    movedPin: movedTaskPin(pinBeforeAdmission, task),
    runBase: preparedRunBase(context),
    agentSessionId: await auditAgentSessionId(
      transaction,
      context,
      organizationId,
    ),
    requestId: context.requestId,
    traceId: context.traceId,
  });
  return toRun(run);
}

export function authorizeConnectionReads(context: ActionContext): void {
  const authority = (context as Partial<AuthorizedActionContext>).authority;
  if (
    authority === undefined || !("subject" in authority) ||
    !("organizationId" in authority)
  ) {
    throw new StandardError({ code: "AUTH_FORBIDDEN" });
  }
  authorize(authority as OrganizationActor, "integrationConnection:read");
}
