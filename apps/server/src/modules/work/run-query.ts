import { z } from "zod";
import type { ActionContext } from "@bakery/contracts/action-registry";
import type { JsonValue } from "@bakery/contracts/contracts";
import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import { appendAudit } from "@bakery/persistence/event-audit";
import {
  type CursorBinding,
  decodeCursor,
  encodeCursor,
} from "../../platform/cursor.ts";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  type RunRow,
  runWorkspaceBaseShaColumn,
  toRun,
} from "./run-command.ts";
import { readRunBudgetSummary } from "./budget.ts";
import { isTaskStatus, toIso } from "./postgres.ts";
import { requireWorkTransaction } from "./work-transaction.ts";
import {
  readableTaskClause,
  type RunActivityRow,
  runActivitySql,
  toRunActivityEntry,
} from "./run-activity.ts";
import { readRunsWaitingOnModel } from "../execution/route-continuations.ts";
import { readRunSlotWaits, slotWaitFields } from "./slot-wait.ts";
import {
  agentWaitFields,
  readRunsWaitingOnAgent,
} from "../execution/worker-agents.ts";
import { readRunReleaseStep } from "../workflow-adapter/release-step.ts";
import { readRunStage } from "../workflow-adapter/run-stage.ts";
import {
  readCurrentPhase,
  withStepPasses,
} from "../workflow-adapter/step-passes.ts";
import { withStepReviews } from "../workflow-adapter/step-reviews.ts";
import { loadRepairAllowances } from "../delivery/repair-tries.ts";
import { withSeatDeciders } from "./person-seat.ts";
import { opensTaskTarget } from "../knowledge/derived-file-access.ts";
import {
  readLimitStop,
  readRunEndReason,
  readSeatStops,
  readUnfinishedRunBranch,
} from "../workflow-adapter/limit-stop.ts";
import { readWorkflowStop } from "./human-approval-store.ts";
import { readSeatWait } from "../workflow-adapter/seat-capacity.ts";
import { readRunStartPoint } from "../delivery/continued-pull-request.ts";
import {
  permittedAccountPlacement,
  readJobKeyScope,
} from "@bakery/persistence/model-key-coverage";
import {
  claimableRunStepSql,
  requiresModel,
  runHolderCanTake,
} from "@bakery/persistence/claims";
import { connectivityState } from "@bakery/persistence/machine-readiness";
import {
  workflowPresetById,
  type WorkflowPresetDefinition,
} from "@bakery/contracts/workflow-presets";

const RUN_ORDERING = "createdAt:desc,id:desc";
const RUN_STEP_ORDERING = "position:asc,iteration:asc,id:asc";
const PLACEMENT_HOST_CHECK_LIMIT = 32;

async function readWorkflowName(
  transaction: Pick<PgTransactionClient, "query">,
  organizationId: string,
  runId: string,
): Promise<{ workflowName?: string; workflowId?: string }> {
  const row = (await transaction.query<{ name: string; workflow_id: string }>(
    `select definition.name, version.workflow_id
       from bakery.workflow_runs run
       join bakery.workflow_versions version
         on version.organization_id = run.organization_id
        and version.id = run.workflow_version_id
       join bakery.workflow_definitions definition
         on definition.organization_id = version.organization_id
        and definition.id = version.workflow_id
      where run.organization_id = $1 and run.id = $2`,
    [organizationId, runId],
  )).rows[0];
  return row === undefined
    ? {}
    : { workflowName: row.name, workflowId: row.workflow_id };
}

export async function readRunPresetId(
  transaction: PgTransactionClient,
  organizationId: string,
  workflowVersionId: string | null,
): Promise<WorkflowPresetDefinition["id"] | undefined> {
  if (workflowVersionId === null) return undefined;
  const result = await transaction.query<{ catalogKey: string | null }>(
    `select definition.origin_catalog_key as "catalogKey"
       from bakery.workflow_versions version
       join bakery.workflow_definitions definition
         on definition.organization_id = version.organization_id
        and definition.id = version.workflow_id
      where version.organization_id = $1
        and version.id = $2
        and definition.origin_kind = 'catalog'`,
    [organizationId, workflowVersionId],
  );
  const catalogKey = result.rows[0]?.catalogKey;
  return catalogKey ? workflowPresetById(catalogKey)?.id : undefined;
}

type QueuedRunJob = {
  id: string;
  requirements: unknown;
  action: string;
  agentConfig: unknown;
  input: unknown;
};

async function readNextQueuedRunJob(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<QueuedRunJob | undefined> {
  const queued = await transaction.query<QueuedRunJob>(
    `select job.id, job.requirements, job.action,
            job.agent_config as "agentConfig", job.input
       from bakery.jobs job
       join bakery.run_steps step
         on step.organization_id = job.organization_id
        and step.id = job.run_step_id
      where job.organization_id = $1
        and step.run_id = $2
        and job.status = 'queued'
        and job.available_at <= clock_timestamp()
        and ${claimableRunStepSql("job")}
      order by job.created_at asc, job.id asc
      limit 1`,
    [organizationId, runId],
  );
  return queued.rows[0];
}

async function readAcceptingOnlineMachines(
  transaction: PgTransactionClient,
  organizationId: string,
): Promise<{ id: string; name: string }[]> {
  const machines = await transaction.query<{
    id: string;
    name: string;
    lastHeartbeatAt: Date | string | null;
    now: Date;
  }>(
    `select id, name, last_heartbeat_at as "lastHeartbeatAt",
            clock_timestamp() as now
       from bakery.worker_hosts
      where organization_id = $1 and status = 'online'
        and desired_mode = 'accepting'
        and archived_at is null
      order by id asc`,
    [organizationId],
  );
  return machines.rows.filter((machine) =>
    connectivityState(machine.lastHeartbeatAt, machine.now) === "online"
  );
}

function pinnedMachineId(requirements: unknown): string | null {
  if (requirements === null || typeof requirements !== "object") return null;
  const { workerHostId } = requirements as { workerHostId?: unknown };
  return typeof workerHostId === "string" ? workerHostId : null;
}

export async function readRunEligibleMachines(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<string[] | undefined> {
  const job = await readNextQueuedRunJob(transaction, organizationId, runId);
  if (!job) return undefined;
  const pinned = pinnedMachineId(job.requirements);
  const candidates =
    (await readAcceptingOnlineMachines(transaction, organizationId))
      .filter((machine) => pinned === null || machine.id === pinned);
  const keyScope = requiresModel(job.requirements)
    ? await readJobKeyScope(transaction, organizationId, job.id)
    : null;
  const eligible: string[] = [];
  for (const machine of candidates.slice(0, PLACEMENT_HOST_CHECK_LIMIT)) {
    if (
      !await runHolderCanTake(transaction, organizationId, machine.id, job)
    ) continue;
    if (
      keyScope !== null &&
      !(await permittedAccountPlacement(
        transaction,
        organizationId,
        machine.id,
        keyScope,
      )).ok
    ) continue;
    eligible.push(machine.name);
  }
  const cutShort = candidates.length > PLACEMENT_HOST_CHECK_LIMIT;
  return cutShort && eligible.length === 0 ? undefined : eligible.sort();
}

export async function readRunPlacementReason(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<RunPlacementReason | undefined> {
  const job = await readNextQueuedRunJob(transaction, organizationId, runId);
  if (!job) return undefined;
  const onlineMachines = await readAcceptingOnlineMachines(
    transaction,
    organizationId,
  );
  if (onlineMachines.length === 0) return "no_machine_online";
  if (!requiresModel(job.requirements)) return undefined;
  const keyScope = await readJobKeyScope(transaction, organizationId, job.id);
  const checkedMachines = onlineMachines.slice(0, PLACEMENT_HOST_CHECK_LIMIT);
  for (const machine of checkedMachines) {
    if (
      (await permittedAccountPlacement(
        transaction,
        organizationId,
        machine.id,
        keyScope,
      )).ok
    ) return undefined;
  }
  if (onlineMachines.length > PLACEMENT_HOST_CHECK_LIMIT) return undefined;
  return "no_permitted_account";
}

const RUN_COLUMNS =
  "id, kind, task_id, workflow_version_id, skill_source_id, repository_profile_id, " +
  "repository_profile_revision, repository_profile_digest, observation_id, " +
  "observation_digest, base_revision, requested_by, " +
  "inngest_run_id, status, budget_limit_usd, environment, started_at, " +
  "finished_at, " +
  "created_at, updated_at, version, " +
  runWorkspaceBaseShaColumn("workflow_runs");

/**
 * The newest handoff manifest an attempt of the step saved, as one JSON
 * object or null. Correlated on the unaliased `run_steps` row, so it works in
 * a plain select, a `for update` select and an update's `returning`; the
 * (organization_id, run_step_id, created_at desc, id) index serves it.
 */
const RUN_STEP_HANDOFF_MANIFEST_COLUMN =
  "(select json_build_object('id', manifest.id, 'status', manifest.status, " +
  "'savedAt', manifest.created_at) " +
  "from bakery.handoff_manifests manifest " +
  "where manifest.organization_id = run_steps.organization_id " +
  "and manifest.run_step_id = run_steps.id " +
  "order by manifest.created_at desc, manifest.id desc limit 1) " +
  "as handoff_manifest";

const RUN_STEP_SEAT_MEMORY_COLUMN = "(select json_build_object(" +
  "'given', jsonb_array_length(run_steps.dispatch -> 'seatMemory' -> 'entries'), " +
  "'leftOut', (run_steps.dispatch -> 'seatMemory' ->> 'omitted')::int, " +
  "'workflowId', version.workflow_id, " +
  "'seatKey', run_steps.dispatch -> 'seatMemory' ->> 'seat') " +
  "from bakery.workflow_runs run " +
  "join bakery.workflow_versions version " +
  "on version.organization_id = run.organization_id " +
  "and version.id = run.workflow_version_id " +
  "where run.organization_id = run_steps.organization_id " +
  "and run.id = run_steps.run_id " +
  "and jsonb_typeof(run_steps.dispatch -> 'seatMemory' -> 'entries') = 'array' " +
  "and jsonb_typeof(run_steps.dispatch -> 'seatMemory' -> 'seat') = 'string') " +
  "as seat_memory";

const RUN_STEP_CHILD_RUN_COLUMN = "(select json_build_object(" +
  "'id', child.id, " +
  "'number', (select count(*) from bakery.workflow_runs sibling " +
  "where sibling.organization_id = child.organization_id " +
  "and sibling.task_id = child.task_id " +
  "and (sibling.created_at, sibling.id) <= (child.created_at, child.id)), " +
  "'status', child.status, " +
  "'workflowName', definition.name, " +
  "'versionNumber', version.revision, " +
  "'spentUsd', (select coalesce(sum(account.reserved_usd + account.settled_usd), 0) " +
  "from bakery.budget_accounts account " +
  "where account.organization_id = child.organization_id " +
  "and account.scope = 'run' and account.run_id = child.id)::text) " +
  "from bakery.workflow_runs child " +
  "join bakery.workflow_versions version " +
  "on version.organization_id = child.organization_id " +
  "and version.id = child.workflow_version_id " +
  "join bakery.workflow_definitions definition " +
  "on definition.organization_id = version.organization_id " +
  "and definition.id = version.workflow_id " +
  "where child.organization_id = run_steps.organization_id " +
  "and child.parent_step_id = run_steps.id " +
  "order by child.created_at desc, child.id desc limit 1) " +
  "as child_run";

const RUN_STEP_WAITING_REASON_COLUMN =
  "case when run_steps.status in ('pending', 'running', 'waiting') " +
  "then left(run_steps.dispatch ->> 'stepWaitingReason', 120) end " +
  "as waiting_reason";

const RUN_STEP_AWAITS_MACHINE_COLUMN = "(run_steps.status = 'running' " +
  "and exists (select 1 from bakery.jobs queued " +
  "where queued.organization_id = run_steps.organization_id " +
  "and queued.run_step_id = run_steps.id and queued.status = 'queued') " +
  "and not exists (select 1 from bakery.jobs claimed " +
  "where claimed.organization_id = run_steps.organization_id " +
  "and claimed.run_step_id = run_steps.id " +
  "and claimed.status in ('leased', 'running', 'awaiting_reconciliation'))) " +
  "as awaits_machine";

export const RUN_STEP_COLUMNS =
  "id, run_id, step_key, position, iteration, status, input, output, error, " +
  "started_at, finished_at, created_at, updated_at, version, " +
  RUN_STEP_HANDOFF_MANIFEST_COLUMN + ", " + RUN_STEP_SEAT_MEMORY_COLUMN +
  ", " + RUN_STEP_CHILD_RUN_COLUMN + ", " + RUN_STEP_WAITING_REASON_COLUMN +
  ", " + RUN_STEP_AWAITS_MACHINE_COLUMN;

const STEP_WAITING_FOR_MACHINE_REASON = "waiting_for_machine";

type CursorQuery = z.output<typeof contractSchemas.CursorQuery>;
type RunOutput = z.output<typeof contractSchemas.Run>;
type RunStepOutput = z.output<typeof contractSchemas.RunStep>;
export type RunPlacementReason = "no_machine_online" | "no_permitted_account";
const runStepStatuses: Record<RunStepOutput["status"], true> = {
  pending: true,
  running: true,
  waiting: true,
  completed: true,
  failed: true,
  skipped: true,
  needs_human: true,
  canceled: true,
};
const terminalRunStatuses: Record<RunOutput["status"], boolean> = {
  queued: false,
  running: false,
  waiting_input: false,
  waiting_capacity: false,
  paused: false,
  canceling: false,
  canceled: true,
  completed: true,
  failed: true,
  blocked: false,
  needs_human: true,
};
const terminalRunStepStatuses: Record<RunStepOutput["status"], boolean> = {
  pending: false,
  running: false,
  waiting: false,
  canceled: true,
  completed: true,
  failed: true,
  skipped: true,
  needs_human: true,
};

function isRunStepStatus(value: string): value is RunStepOutput["status"] {
  return Object.hasOwn(runStepStatuses, value);
}

export type RunStepRow = {
  id: string;
  run_id: string;
  step_key: string;
  position: number;
  iteration: number;
  status: string;
  input: unknown;
  output: unknown | null;
  error: unknown | null;
  started_at: Date | string | null;
  finished_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  version: number;
  handoff_manifest: { id: string; status: string; savedAt: string } | null;
  seat_memory?: {
    given: number;
    leftOut: number | null;
    workflowId: string;
    seatKey: string;
  } | null;
  child_run?: ChildRunRow | null;
  waiting_reason?: string | null;
  awaits_machine?: boolean | null;
};

export type ChildRunRow = {
  id: string;
  number: number | string;
  status: string;
  workflowName: string;
  versionNumber: number | string;
  spentUsd: string;
};

export type ParentRunRow = { id: string; number: number | string };

export function toParentRun(
  value: ParentRunRow | null | undefined,
): RunOutput["parentRun"] {
  if (value === null || value === undefined) return null;
  return { id: value.id, number: Number(value.number) };
}

async function readParentRun(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<ParentRunRow | null> {
  const found = await transaction.query<ParentRunRow>(
    `select parent.id,
            (select count(*) from bakery.workflow_runs sibling
              where sibling.organization_id = parent.organization_id
                and sibling.task_id = parent.task_id
                and (sibling.created_at, sibling.id)
                  <= (parent.created_at, parent.id))::int as number
       from bakery.workflow_runs child
       join bakery.run_steps step
         on step.organization_id = child.organization_id
        and step.id = child.parent_step_id
       join bakery.workflow_runs parent
         on parent.organization_id = step.organization_id
        and parent.id = step.run_id
      where child.organization_id = $1 and child.id = $2`,
    [organizationId, runId],
  );
  return found.rows[0] ?? null;
}

export function toStepChildRun(
  value: ChildRunRow | null | undefined,
): RunStepOutput["childRun"] {
  if (value === null || value === undefined) return null;
  return {
    id: value.id,
    number: Number(value.number),
    status: value.status as RunOutput["status"],
    workflowName: value.workflowName,
    versionNumber: Number(value.versionNumber),
    spentUsd: formatUsd(value.spentUsd),
  };
}

function formatUsd(value: string): string {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount.toFixed(6) : "0.000000";
}

type KeysetRunRow = RunRow & { cursor_created_at: string };
type KeysetRunStepRow = RunStepRow;

function runBinding(
  organizationId: string,
  principalId: string,
  taskId: string,
): CursorBinding {
  return {
    action: "runs.list",
    principalId,
    organizationId,
    ordering: RUN_ORDERING,
    filters: JSON.stringify({ taskId }),
    schemaVersion: 1,
  };
}

function runActivityBinding(
  organizationId: string,
  principalId: string,
  runId: string,
): CursorBinding {
  return {
    action: "runActivity.list",
    principalId,
    organizationId,
    ordering: "createdAt:asc,id:asc",
    filters: JSON.stringify({ runId }),
    schemaVersion: 1,
  };
}

function runStepBinding(
  organizationId: string,
  principalId: string,
  runId: string,
): CursorBinding {
  return {
    action: "runSteps.list",
    principalId,
    organizationId,
    ordering: RUN_STEP_ORDERING,
    filters: JSON.stringify({ runId }),
    schemaVersion: 1,
  };
}

function cloneJson(value: unknown, code: string): JsonValue {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new Error("JSON_UNDEFINED");
    return JSON.parse(serialized) as JsonValue;
  } catch (error) {
    throw new Error(code, { cause: error });
  }
}

function withoutPath(
  value: JsonValue,
  [key, ...rest]: readonly string[],
): JsonValue {
  if (
    key === undefined || value === null || typeof value !== "object" ||
    Array.isArray(value) || !Object.hasOwn(value, key)
  ) return value;
  const { [key]: held, ...others } = value;
  return rest.length === 0
    ? others
    : { ...value, [key]: withoutPath(held!, rest) };
}

export function withoutHandoverNotes(step: RunStepOutput): RunStepOutput {
  return {
    ...step,
    input: withoutPath(step.input, ["route", "fromSummary"]),
    output: withoutPath(step.output, ["handoff", "summary"]),
  };
}

export async function readableRunSteps(
  context: ActionContext,
  run: Readonly<{ id: string; taskId: string | null }>,
  steps: readonly RunStepOutput[],
): Promise<RunStepOutput[]> {
  const { transaction, organizationId, principalId } = requireWorkTransaction(
    context,
  );
  const reader = { context, organizationId, principalId };
  if (
    run.taskId === null ||
    await opensTaskTarget(transaction, reader, run.taskId)
  ) return [...steps];
  return steps.map(withoutHandoverNotes);
}

export function toRunStep(row: RunStepRow): RunStepOutput {
  if (
    !Number.isInteger(row.position) ||
    !Number.isInteger(row.iteration) ||
    !Number.isInteger(row.version) ||
    !isRunStepStatus(row.status)
  ) {
    throw new Error("WORK_READ_RUN_STEP_INVALID");
  }
  const waiting = stepWaiting(row);
  return {
    id: row.id,
    runId: row.run_id,
    stepKey: row.step_key,
    iteration: Number(row.iteration),
    status: waiting.status,
    input: cloneJson(row.input, "WORK_READ_RUN_STEP_INPUT_INVALID"),
    output: row.output === null
      ? null
      : cloneJson(row.output, "WORK_READ_RUN_STEP_OUTPUT_INVALID"),
    error: row.error === null
      ? null
      : cloneJson(row.error, "WORK_READ_RUN_STEP_ERROR_INVALID"),
    startedAt: row.started_at === null ? null : toIso(row.started_at),
    finishedAt: row.finished_at === null ? null : toIso(row.finished_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    version: Number(row.version),
    handoffManifest: toStepHandoffManifest(row.handoff_manifest),
    seatMemory: toStepSeatMemory(row.seat_memory),
    childRun: toStepChildRun(row.child_run),
    ...(waiting.reason === undefined ? {} : { waitingReason: waiting.reason }),
  };
}

function stepWaiting(
  row: Pick<RunStepRow, "status" | "waiting_reason" | "awaits_machine">,
): { status: RunStepOutput["status"]; reason?: string } {
  if (row.awaits_machine === true) {
    return { status: "waiting", reason: STEP_WAITING_FOR_MACHINE_REASON };
  }
  return {
    status: row.status as RunStepOutput["status"],
    ...(typeof row.waiting_reason === "string"
      ? { reason: row.waiting_reason }
      : {}),
  };
}

function toStepSeatMemory(
  value: RunStepRow["seat_memory"],
): RunStepOutput["seatMemory"] {
  if (value === null || value === undefined) return null;
  return {
    given: Number(value.given),
    leftOut: Number(value.leftOut ?? 0),
    workflowId: value.workflowId,
    seatKey: value.seatKey,
  };
}

const handoffManifestStatuses: Record<
  NonNullable<RunStepOutput["handoffManifest"]>["status"],
  true
> = { pending: true, continued: true, blocked: true };

function toStepHandoffManifest(
  value: RunStepRow["handoff_manifest"],
): RunStepOutput["handoffManifest"] {
  if (value === null || value === undefined) return null;
  if (!Object.hasOwn(handoffManifestStatuses, value.status)) {
    throw new Error("WORK_READ_RUN_STEP_HANDOFF_MANIFEST_INVALID");
  }
  return {
    id: value.id,
    status: value.status as NonNullable<
      RunStepOutput["handoffManifest"]
    >["status"],
    savedAt: toIso(value.savedAt),
  };
}

async function assertTaskVisible(
  transaction: PgTransactionClient,
  organizationId: string,
  taskId: string,
): Promise<void> {
  const result = await transaction.query<{ id: string }>(
    `select id
       from bakery.tasks
      where organization_id = $1 and id = $2`,
    [organizationId, taskId],
  );
  if (!result.rows[0]) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
}

async function assertRunVisible(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<RunRow> {
  const result = await transaction.query<RunRow>(
    `select ${RUN_COLUMNS}
       from bakery.workflow_runs
      where organization_id = $1 and id = $2`,
    [organizationId, runId],
  );
  const row = result.rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return row;
}

/** At most this many blocking tasks are listed on a run read. */
const MAX_BLOCKING_TASKS = 25;
const DEPENDENCY_INCOMPLETE = "dependency_incomplete";

type RunBlocking = Pick<RunOutput, "blockedReason" | "blockingTasks">;

/**
 * Why a run is blocked and which tasks it waits on, read live. The reason is
 * the one admission froze in the run snapshot (`admission.reason`) and is
 * served only while the run is `blocked`. For `dependency_incomplete` the
 * blocking tasks are the run task's dependencies that are not `completed`
 * now, oldest dependency first; every predicate names the organization, so
 * another organization's task never appears.
 */
async function readRunBlocking(
  transaction: PgTransactionClient,
  organizationId: string,
  run: RunRow,
): Promise<RunBlocking> {
  if (run.status !== "blocked") {
    return { blockedReason: null, blockingTasks: [] };
  }
  const stored = await transaction.query<{ reason: string | null }>(
    `select snapshot -> 'admission' ->> 'reason' as reason
       from bakery.workflow_runs
      where organization_id = $1 and id = $2`,
    [organizationId, run.id],
  );
  const blockedReason = stored.rows[0]?.reason ?? null;
  if (blockedReason !== DEPENDENCY_INCOMPLETE || run.task_id === null) {
    return { blockedReason, blockingTasks: [] };
  }
  const tasks = await transaction.query<
    { id: string; title: string; status: string }
  >(
    `select task.id, task.title, task.status
       from bakery.task_dependencies as dependency
       join bakery.tasks as task
         on task.organization_id = dependency.organization_id
        and task.id = dependency.depends_on_task_id
      where dependency.organization_id = $1
        and dependency.task_id = $2
        and task.status <> 'completed'
      order by dependency.created_at asc, dependency.id asc
      limit $3`,
    [organizationId, run.task_id, MAX_BLOCKING_TASKS],
  );
  return {
    blockedReason,
    blockingTasks: tasks.rows.map((task) => {
      if (!isTaskStatus(task.status)) {
        throw new Error("WORK_READ_TASK_INVALID");
      }
      return { id: task.id, title: task.title, status: task.status };
    }),
  };
}

export function createRunQueryHandlers(secret: string) {
  return {
    async runsList(context: ActionContext, input: unknown) {
      const { transaction, organizationId, principalId } =
        requireWorkTransaction(context);
      const taskId = context.params.id;
      if (!taskId) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      const query = input as CursorQuery;
      const binding = runBinding(organizationId, principalId, taskId);
      const position = await decodeCursor(secret, query.cursor, binding);
      await assertTaskVisible(transaction, organizationId, taskId);
      const limit = query.limit ?? 25;
      const result = await transaction.query<KeysetRunRow>(
        `select ${RUN_COLUMNS},
          to_char(
            created_at at time zone 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
          ) as cursor_created_at
         from bakery.workflow_runs
         where organization_id = $1
           and kind = 'workflow'
           and task_id = $2
           and ($3::timestamptz is null or (created_at, id) < ($3, $4::uuid))
         order by created_at desc, id desc
         limit $5`,
        [
          organizationId,
          taskId,
          position?.createdAt ?? null,
          position?.id ?? null,
          limit + 1,
        ],
      );
      const visible = result.rows.slice(0, limit);
      const waiting = await readRunsWaitingOnModel(
        transaction,
        organizationId,
        visible.map((row) => row.id),
      );
      const waitingOnAgent = await readRunsWaitingOnAgent(
        transaction,
        organizationId,
        visible.map((row) => row.id),
      );
      const waitingOnSlot = await readRunSlotWaits(
        transaction,
        organizationId,
        visible.map((row) => row.id),
      );
      const items: RunOutput[] = [];
      for (const row of visible) {
        items.push({
          ...toRun(
            row,
            await readRunBudgetSummary(transaction, {
              organizationId,
              runId: row.id,
              limitUsd: String(row.budget_limit_usd),
            }),
          ),
          ...await readRunBlocking(transaction, organizationId, row),
          waitingOnModel: waiting.has(row.id),
          ...agentWaitFields(waitingOnAgent.get(row.id)),
          ...slotWaitFields(waitingOnSlot.get(row.id)),
        });
      }
      const last = visible.at(-1);
      return {
        items,
        nextCursor: result.rows.length > limit && last
          ? await encodeCursor(secret, binding, {
            createdAt: last.cursor_created_at,
            id: last.id,
          })
          : null,
      };
    },

    async runsGet(context: ActionContext) {
      const { transaction, organizationId } = requireWorkTransaction(context);
      const runId = context.params.id;
      if (!runId) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      const run = await assertRunVisible(transaction, organizationId, runId);
      if (run.kind === "evaluation") {
        throw new StandardError({
          code: "STATE_CONFLICT",
          params: { reason: "run_kind_unsupported" },
        });
      }
      const placementReason = await readRunPlacementReason(
        transaction,
        organizationId,
        run.id,
      );
      const eligibleMachines = await readRunEligibleMachines(
        transaction,
        organizationId,
        run.id,
      );
      const presetId = await readRunPresetId(
        transaction,
        organizationId,
        run.workflow_version_id,
      );
      const workflowStop = run.status === "canceled"
        ? await readWorkflowStop(transaction, organizationId, run.id)
        : null;
      const unfinishedBranch = await readUnfinishedRunBranch(
        transaction,
        organizationId,
        run,
      );
      return {
        ...toRun(
          run,
          await readRunBudgetSummary(transaction, {
            organizationId,
            runId: run.id,
            limitUsd: String(run.budget_limit_usd),
          }),
        ),
        ...(unfinishedBranch ? { unfinishedBranch } : {}),
        ...(placementReason ? { placementReason } : {}),
        ...(eligibleMachines ? { eligibleMachines } : {}),
        ...(presetId ? { presetId } : {}),
        ...await readRunBlocking(transaction, organizationId, run),
        waitingOnModel: (await readRunsWaitingOnModel(
          transaction,
          organizationId,
          [run.id],
        )).has(run.id),
        ...agentWaitFields(
          (await readRunsWaitingOnAgent(transaction, organizationId, [run.id]))
            .get(run.id),
        ),
        ...slotWaitFields(
          (await readRunSlotWaits(transaction, organizationId, [run.id]))
            .get(run.id),
        ),
        releaseStep: await readRunReleaseStep(transaction, {
          organizationId,
          runId: run.id,
        }),
        limitStop: run.status === "failed"
          ? await readLimitStop(transaction, organizationId, run.id) ?? null
          : null,
        seatWait: run.status === "waiting_capacity"
          ? await readSeatWait(transaction, { organizationId, runId: run.id })
          : null,
        ...await readSeatStops(transaction, organizationId, run),
        workflowStop,
        endReason: workflowStop === null
          ? await readRunEndReason(transaction, organizationId, run)
          : null,
        parentRun: toParentRun(
          await readParentRun(transaction, organizationId, run.id),
        ),
        ...await readCurrentPhase(transaction, {
          organizationId,
          runId: run.id,
        }),
        ...await readRunStage(transaction, {
          organizationId,
          runId: run.id,
        }),
        ...await readWorkflowName(transaction, organizationId, run.id),
        ...await readRunStartPoint(transaction, organizationId, run.id),
      };
    },

    async runActivityList(context: ActionContext, input: unknown) {
      const { transaction, organizationId, principalId, actor } =
        requireWorkTransaction(context);
      const runId = context.params.id;
      if (!runId) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      await assertRunVisible(transaction, organizationId, runId);
      const query = input as CursorQuery;
      const binding = runActivityBinding(organizationId, principalId, runId);
      const position = await decodeCursor(secret, query.cursor, binding);
      const limit = query.limit ?? 25;
      const reach = readableTaskClause(actor, 6);
      const result = await transaction.query<RunActivityRow>(
        runActivitySql(reach.sql),
        [
          organizationId,
          runId,
          position?.createdAt ?? null,
          position?.id ?? null,
          limit + 1,
          ...reach.values,
        ],
      );
      const visible = result.rows.slice(0, limit);
      const last = visible.at(-1);
      return {
        items: visible.map(toRunActivityEntry),
        nextCursor: result.rows.length > limit && last
          ? await encodeCursor(secret, binding, {
            createdAt: last.cursor_at,
            id: last.id,
          })
          : null,
      };
    },

    async runStepsList(context: ActionContext, input: unknown) {
      const { transaction, organizationId, principalId } =
        requireWorkTransaction(context);
      const runId = context.params.id;
      if (!runId) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      const run = await assertRunVisible(transaction, organizationId, runId);
      if ((run.kind ?? "workflow") !== "workflow") {
        throw new StandardError({
          code: "STATE_CONFLICT",
          params: { reason: "run_kind_unsupported" },
        });
      }
      const query = input as CursorQuery;
      const binding = runStepBinding(organizationId, principalId, runId);
      const position = await decodeCursor(secret, query.cursor, binding);
      const limit = query.limit ?? 25;
      const result = await transaction.query<KeysetRunStepRow>(
        `select ${RUN_STEP_COLUMNS}
           from bakery.run_steps
          where organization_id = $1
            and run_id = $2
            and iteration >= 0
            and (
              $3::integer is null or
              (position, iteration, id) > ($3, $4, $5::uuid)
            )
          order by position asc, iteration asc, id asc
          limit $6`,
        [
          organizationId,
          runId,
          position?.position ?? null,
          position?.iteration ?? null,
          position?.id ?? null,
          limit + 1,
        ],
      );
      const visible = result.rows.slice(0, limit);
      const last = visible.at(-1);
      const items = await withSeatDeciders(
        transaction,
        organizationId,
        await withStepReviews(
          transaction,
          { organizationId, runId },
          await withStepPasses(
            transaction,
            { organizationId, runId },
            visible.map(toRunStep),
          ),
          () => loadRepairAllowances(transaction, { organizationId, runId }),
        ),
      );
      const readable = await readableRunSteps(
        context,
        { id: runId, taskId: run.task_id },
        items,
      );
      const terminalStep = items.find((step) =>
        terminalRunStepStatuses[step.status] === true
      );
      if (
        terminalRunStatuses[run.status as RunOutput["status"]] === true &&
        terminalStep
      ) {
        const auditRowCount = await appendAudit(transaction, {
          organizationId,
          principalId,
          operation: "runs.steps.list",
          resourceType: "workflow_run",
          resourceId: runId,
          requestId: context.requestId,
          traceId: context.traceId,
          outcome: "allowed",
          details: {
            observedStepId: terminalStep.id,
            observedStepStatus: terminalStep.status,
          },
        });
        if (auditRowCount !== 1) {
          throw new Error("WORK_READ_RUN_STEPS_AUDIT_INSERT_FAILED");
        }
      }
      return {
        items: readable,
        nextCursor: result.rows.length > limit && last
          ? await encodeCursor(secret, binding, {
            position: last.position,
            iteration: last.iteration,
            id: last.id,
          })
          : null,
      };
    },
  };
}
