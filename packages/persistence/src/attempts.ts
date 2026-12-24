import { StandardError } from "@bakery/contracts/http";
import { hostAllowedCapabilities } from "@bakery/contracts/workflow-action-registry";
import { COORDINATOR_TURN_ACTION } from "@bakery/contracts/coordinator-turn";
import {
  failPreviewJobAttemptsExhausted,
  finishPreviewStart,
  PREVIEW_RUN_ACTION,
} from "./preview-starts.ts";
import { releaseCoordinatorJobReservation } from "./coordinator-jobs.ts";
import {
  admitRepositoryExecutionJob,
  DOCUMENT_REFUSAL_DISPATCH_KEY,
  DOCUMENT_REFUSALS_DISPATCH_KEY,
  withoutRecordedSuffix,
} from "./repository-admission.ts";
import { hostMeetsJobRequirements } from "./job-platform.ts";
import { appendAudit, appendDomainEvent } from "./event-audit.ts";
import { persistAssignmentRejectionBudgetEvidence } from "./budget-release.ts";
import type { PgTransactionClient } from "./postgres.ts";
import { endSessionsOfEndedSteps } from "./agent-sessions.ts";
import { machineHeardSql } from "./machine-readiness.ts";
import {
  assertBigIntAtLeast,
  type RequestMetadata,
  sessionGeneration,
  type WorkerIdentity,
} from "./types.ts";

export const RECLAIM_COORDINATOR_BATCH_SIZE = 500;

/** A task the attempt lifecycle moved to `failed` inside a transaction. */
export type FailedLifecycleTask = {
  organizationId: string;
  taskId: string;
  traceId: string;
};

const failedLifecycleTasks = new WeakMap<
  PgTransactionClient,
  Map<string, FailedLifecycleTask>
>();

/**
 * Persistence cannot import the server's coordination projection, so terminal
 * task failures made here are noted on the transaction and the server drains
 * them (takeFailedLifecycleTasks) before commit to reconcile coordination.
 */
function noteFailedLifecycleTask(
  transaction: PgTransactionClient,
  task: FailedLifecycleTask,
): void {
  const noted = failedLifecycleTasks.get(transaction) ?? new Map();
  noted.set(`${task.organizationId}:${task.taskId}`, task);
  failedLifecycleTasks.set(transaction, noted);
}

/** Returns, in task id order, and forgets the tasks noted on `transaction`. */
export function takeFailedLifecycleTasks(
  transaction: PgTransactionClient,
): FailedLifecycleTask[] {
  const noted = failedLifecycleTasks.get(transaction);
  failedLifecycleTasks.delete(transaction);
  return [...(noted?.values() ?? [])].sort((left, right) =>
    left.taskId < right.taskId ? -1 : left.taskId > right.taskId ? 1 : 0
  );
}

type WorkflowLifecycleContext = {
  organizationId: string;
  jobId: string;
  runId: string;
  runStepId: string;
  taskId: string;
  applicationId: string;
  repositoryId: string | null;
  conversationId: string;
  originalTraceId: string | null;
  /**
   * The W3C span context of the request that created the run, from the
   * `run.requested` event. This is the trace a worker's claim should continue:
   * the claim request itself comes from the worker and carries no context of
   * its own, so without this every assignment starts a root trace and the
   * originating request disappears at the process boundary.
   */
  originalTraceparent: string | null;
  runStatus: string;
  stepStatus: string;
  taskStatus: string;
  taskCurrentRunId: string | null;
  jobStatus: string;
  maxAttempts: number;
};
async function loadWorkflowLifecycleContext(
  transaction: PgTransactionClient,
  organizationId: string,
  jobId: string,
): Promise<WorkflowLifecycleContext | null> {
  const result = await transaction.query<WorkflowLifecycleContext>(
    `select job.organization_id as "organizationId",
            job.id as "jobId", step.run_id as "runId",
            step.id as "runStepId",
            task.id as "taskId", task.application_id as "applicationId",
            task.repository_id as "repositoryId",
            task.conversation_id as "conversationId",
            original_request.trace_id as "originalTraceId",
            original_request.traceparent as "originalTraceparent",
            run.status as "runStatus", step.status as "stepStatus",
            task.status as "taskStatus", task.current_run_id as "taskCurrentRunId",
            job.status as "jobStatus", job.max_attempts as "maxAttempts"
       from bakery.jobs job
       join bakery.run_steps step
         on step.organization_id = job.organization_id
        and step.id = job.run_step_id
       join bakery.workflow_runs run
         on run.organization_id = step.organization_id
        and run.id = step.run_id
       join bakery.tasks task
         on task.organization_id = run.organization_id
        and task.id = run.task_id
       left join lateral (
         select event.trace_id, event.traceparent
           from bakery.domain_events event
          where event.organization_id = run.organization_id
            and event.aggregate_id = run.id
            and event.event_type = 'run.requested'
          order by event.organization_sequence asc
          limit 1
       ) original_request on true
      where job.organization_id = $1 and job.id = $2
      for update of job, step, run, task`,
    [organizationId, jobId],
  );
  return result.rows[0] ?? null;
}

const INVALID_ASSIGNMENT_PAYLOAD_CODE = "INVALID_ASSIGNMENT_PAYLOAD";
const INVALID_ASSIGNMENT_PAYLOAD_MESSAGE =
  "Queued assignment payload is invalid.";

export async function markJobAssignmentPayloadInvalid(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    jobId: string;
    currentFence: string | number;
    metadata: RequestMetadata;
    principalId: string | null;
    invalidFields: readonly string[];
  },
): Promise<boolean> {
  const context = await loadWorkflowLifecycleContext(
    transaction,
    options.organizationId,
    options.jobId,
  );
  const job = await transaction.query<{
    status: string;
    action: string;
    runStepId: string | null;
    conversationTurnId: string | null;
  }>(
    `select status, action, run_step_id as "runStepId",
            conversation_turn_id as "conversationTurnId"
       from bakery.jobs
      where organization_id = $1 and id = $2
      for update`,
    [options.organizationId, options.jobId],
  );
  const jobRow = job.rows[0];
  if (!jobRow || jobRow.status !== "queued") return false;
  const coordinatorJob = jobRow.action === COORDINATOR_TURN_ACTION &&
    jobRow.runStepId === null && jobRow.conversationTurnId !== null;
  if (
    context && (
      context.jobStatus !== "queued" ||
      protectedLifecycleStatus(context.runStatus) ||
      protectedLifecycleStatus(context.stepStatus) ||
      protectedLifecycleStatus(context.taskStatus) ||
      context.taskCurrentRunId !== context.runId
    )
  ) return false;
  const previewJob = jobRow.action === PREVIEW_RUN_ACTION &&
    jobRow.runStepId === null;
  if (
    !context && !coordinatorJob && !previewJob &&
    (jobRow.action !== "repository.inspect" || jobRow.runStepId)
  ) {
    return false;
  }
  const liveAttempt = await transaction.query(
    `select 1
       from bakery.job_attempts
      where organization_id = $1 and job_id = $2
        and status in ('leased', 'running', 'canceling')
        and lease_expires_at > clock_timestamp()
      limit 1`,
    [options.organizationId, options.jobId],
  );
  if (liveAttempt.rows[0]) return false;
  if (!context && jobRow.action === "repository.inspect") {
    const onboarding = await transaction.query(
      `select 1
         from bakery.repository_onboardings onboarding
         join bakery.jobs job
           on job.organization_id = onboarding.organization_id
          and job.application_id = onboarding.application_id
          and job.repository_id = onboarding.repository_id
          and job.id = onboarding.job_id
          and job.input = onboarding.input
        where job.organization_id = $1 and job.id = $2
        limit 1`,
      [options.organizationId, options.jobId],
    );
    if (!onboarding.rows[0]) return false;
  }
  const failed = await transaction.query<{ version: number }>(
    `update bakery.jobs
        set status = 'failed', current_fence = current_fence + 1,
            updated_at = current_timestamp, version = version + 1
      where organization_id = $1 and id = $2 and status = 'queued'
        and current_fence = $3
      returning version`,
    [options.organizationId, options.jobId, options.currentFence.toString()],
  );
  const failedRow = failed.rows[0];
  if (!failedRow) return false;
  if (previewJob) {
    await finishPreviewStart(transaction, {
      organizationId: options.organizationId,
      jobId: options.jobId,
      outcome: "failed",
      failureDetail: "The machine could not take the preview job.",
    });
  }
  const latestAttempt = await transaction.query<{ id: string }>(
    `select id
       from bakery.job_attempts
      where organization_id = $1 and job_id = $2
        and status not in ('leased', 'running', 'canceling')
      order by attempt_no desc, id desc
      limit 1`,
    [options.organizationId, options.jobId],
  );
  const completedAttemptId = latestAttempt.rows[0]?.id;
  if (completedAttemptId) {
    await appendDomainEvent(transaction, {
      organizationId: options.organizationId,
      ...(context
        ? {
          applicationId: context.applicationId,
          repositoryId: context.repositoryId,
          taskId: context.taskId,
          conversationId: context.conversationId,
        }
        : {}),
      eventType: "job.updated",
      aggregateId: options.jobId,
      aggregateVersion: failedRow.version,
      payload: {
        jobId: options.jobId,
        attemptId: completedAttemptId,
        version: failedRow.version,
      },
      traceId: context?.originalTraceId ?? options.metadata.traceId,
    });
  }
  const safeError = {
    code: INVALID_ASSIGNMENT_PAYLOAD_CODE,
    message: options.invalidFields.length === 0
      ? INVALID_ASSIGNMENT_PAYLOAD_MESSAGE
      : `${INVALID_ASSIGNMENT_PAYLOAD_MESSAGE} Rejected: ${
        options.invalidFields.join(", ")
      }. Retry the task after correcting it.`,
  };
  if (context) {
    await transaction.query(
      `update bakery.run_steps
          set status = 'failed', error = $3::jsonb,
              started_at = coalesce(started_at, current_timestamp),
              finished_at = current_timestamp, updated_at = current_timestamp,
              version = version + 1
        where organization_id = $1 and id = $2
          and status not in ('completed', 'failed', 'canceled', 'blocked', 'needs_human')`,
      [options.organizationId, context.runStepId, JSON.stringify(safeError)],
    );
    await endSessionsOfEndedSteps(transaction, {
      organizationId: options.organizationId,
      runId: context.runId,
    });
    const run = await transaction.query<{ version: number }>(
      `update bakery.workflow_runs
          set status = 'failed', finished_at = current_timestamp,
              engine_owner_token = null, engine_owner_lease_expires_at = null,
              updated_at = current_timestamp, version = version + 1
        where organization_id = $1 and id = $2
          and status not in ('completed', 'failed', 'canceled', 'blocked', 'needs_human')
        returning version`,
      [options.organizationId, context.runId],
    );
    if (run.rows[0]) {
      await appendDomainEvent(transaction, {
        organizationId: options.organizationId,
        applicationId: context.applicationId,
        repositoryId: context.repositoryId,
        taskId: context.taskId,
        conversationId: context.conversationId,
        eventType: "run.updated",
        aggregateId: context.runId,
        aggregateVersion: run.rows[0].version,
        payload: { runId: context.runId, version: run.rows[0].version },
        traceId: options.metadata.traceId,
      });
    }
    const task = await transaction.query<{ version: number }>(
      `update bakery.tasks
          set status = 'failed', updated_at = current_timestamp,
              version = version + 1
        where organization_id = $1 and id = $2 and current_run_id = $3
          and status not in ('completed', 'failed', 'canceled')
        returning version`,
      [options.organizationId, context.taskId, context.runId],
    );
    if (task.rows[0]) {
      noteFailedLifecycleTask(transaction, {
        organizationId: options.organizationId,
        taskId: context.taskId,
        traceId: options.metadata.traceId,
      });
      await appendDomainEvent(transaction, {
        organizationId: options.organizationId,
        applicationId: context.applicationId,
        repositoryId: context.repositoryId,
        taskId: context.taskId,
        conversationId: context.conversationId,
        eventType: "tasks.updated",
        aggregateId: context.taskId,
        aggregateVersion: task.rows[0].version,
        payload: {
          resourceId: context.taskId,
          resourceVersion: task.rows[0].version,
        },
        traceId: options.metadata.traceId,
      });
    }
  }
  await appendAudit(transaction, {
    organizationId: options.organizationId,
    principalId: options.principalId,
    operation: "workers.claim.assignment_payload_rejected",
    resourceType: "job",
    resourceId: options.jobId,
    requestId: options.metadata.requestId,
    traceId: options.metadata.traceId,
    outcome: "denied",
    details: {
      code: INVALID_ASSIGNMENT_PAYLOAD_CODE,
      version: failedRow.version,
      invalidFields: options.invalidFields,
    },
  });
  await persistAssignmentRejectionBudgetEvidence(transaction, {
    organizationId: options.organizationId,
    jobId: options.jobId,
    jobVersion: failedRow.version,
  });
  if (coordinatorJob) {
    // No attempt ever ran, so no spend: return the run-less reservation.
    await releaseCoordinatorJobReservation(transaction, {
      organizationId: options.organizationId,
      jobId: options.jobId,
    });
  }
  return true;
}

function protectedLifecycleStatus(status: string): boolean {
  return ["completed", "failed", "canceled", "blocked", "needs_human"].includes(
    status,
  );
}

async function attemptBudget(
  transaction: PgTransactionClient,
  organizationId: string,
  jobId: string,
): Promise<{ terminal: number; live: number } | null> {
  const result = await transaction.query<{
    terminal: string;
    live: string;
  }>(
    `select count(*) filter (
              where status not in ('leased', 'running', 'canceling')
            )::text as terminal,
            count(*) filter (
              where status in ('leased', 'running', 'canceling')
            )::text as live
       from bakery.job_attempts
      where organization_id = $1 and job_id = $2`,
    [organizationId, jobId],
  );
  const row = result.rows[0];
  return row
    ? { terminal: Number(row.terminal), live: Number(row.live) }
    : null;
}

async function finalizeWorkflowFailure(
  transaction: PgTransactionClient,
  context: WorkflowLifecycleContext,
  attemptId: string | null,
  metadata: RequestMetadata,
): Promise<void> {
  const jobUpdate = await transaction.query<{ version: number }>(
    `update bakery.jobs
        set status = 'failed', updated_at = current_timestamp,
            version = version + 1
      where organization_id = $1 and id = $2
        and status not in ('completed', 'failed', 'canceled')
      returning version`,
    [context.organizationId, context.jobId],
  );
  if (!jobUpdate.rows[0]) return;
  const latestAttempt = await transaction.query<{ id: string }>(
    `select id
       from bakery.job_attempts
      where organization_id = $1 and job_id = $2
        and status not in ('leased', 'running', 'canceling')
      order by attempt_no desc, id desc
      limit 1`,
    [context.organizationId, context.jobId],
  );
  const completedAttemptId = attemptId ?? latestAttempt.rows[0]?.id ?? null;
  if (completedAttemptId) {
    await appendDomainEvent(transaction, {
      organizationId: context.organizationId,
      applicationId: context.applicationId,
      repositoryId: context.repositoryId,
      taskId: context.taskId,
      conversationId: context.conversationId,
      eventType: "job.updated",
      aggregateId: context.jobId,
      aggregateVersion: jobUpdate.rows[0].version,
      payload: {
        jobId: context.jobId,
        attemptId: completedAttemptId,
        version: jobUpdate.rows[0].version,
      },
      traceId: context.originalTraceId ?? metadata.traceId,
    });
  }
  await transaction.query(
    `update bakery.run_steps
        set status = 'failed',
            error = jsonb_build_object(
              'code', 'ATTEMPT_BUDGET_EXHAUSTED',
              'message', 'The attempt budget is exhausted.'
            ),
            started_at = coalesce(started_at, current_timestamp),
            finished_at = current_timestamp,
            updated_at = current_timestamp,
            version = version + 1
      where organization_id = $1 and id = $2
        and status not in ('completed', 'failed', 'canceled', 'blocked', 'needs_human')`,
    [context.organizationId, context.runStepId],
  );
  await endSessionsOfEndedSteps(transaction, {
    organizationId: context.organizationId,
    runId: context.runId,
  });
  const runUpdate = await transaction.query<{ version: number }>(
    `update bakery.workflow_runs
        set status = 'failed', finished_at = current_timestamp,
            updated_at = current_timestamp, version = version + 1
      where organization_id = $1 and id = $2
        and status not in ('completed', 'failed', 'canceled', 'blocked', 'needs_human')
      returning version`,
    [context.organizationId, context.runId],
  );
  if (runUpdate.rows[0]) {
    await appendDomainEvent(transaction, {
      organizationId: context.organizationId,
      applicationId: context.applicationId,
      repositoryId: context.repositoryId,
      taskId: context.taskId,
      conversationId: context.conversationId,
      eventType: "run.updated",
      aggregateId: context.runId,
      aggregateVersion: runUpdate.rows[0].version,
      payload: {
        runId: context.runId,
        version: runUpdate.rows[0].version,
      },
      traceId: context.originalTraceId ?? metadata.traceId,
    });
  }
  const taskUpdate = await transaction.query<{ version: number }>(
    `update bakery.tasks
        set status = 'failed', updated_at = current_timestamp,
            version = version + 1
      where organization_id = $1 and id = $2
        and current_run_id = $3
        and status not in ('completed', 'failed', 'canceled')
      returning version`,
    [context.organizationId, context.taskId, context.runId],
  );
  if (taskUpdate.rows[0]) {
    noteFailedLifecycleTask(transaction, {
      organizationId: context.organizationId,
      taskId: context.taskId,
      traceId: context.originalTraceId ?? metadata.traceId,
    });
    await appendDomainEvent(transaction, {
      organizationId: context.organizationId,
      applicationId: context.applicationId,
      repositoryId: context.repositoryId,
      taskId: context.taskId,
      conversationId: context.conversationId,
      eventType: "tasks.updated",
      aggregateId: context.taskId,
      aggregateVersion: taskUpdate.rows[0].version,
      payload: {
        resourceId: context.taskId,
        resourceVersion: taskUpdate.rows[0].version,
      },
      traceId: context.originalTraceId ?? metadata.traceId,
    });
  }
}

export async function markJobAttemptBudgetExhausted(
  transaction: PgTransactionClient,
  organizationId: string,
  jobId: string,
  attemptId: string | null,
  metadata: RequestMetadata,
): Promise<void> {
  const job = await transaction.query<{
    maxAttempts: number;
    status: string;
    action: string;
    runStepId: string | null;
  }>(
    `select max_attempts as "maxAttempts", status, action,
            run_step_id as "runStepId"
       from bakery.jobs
      where organization_id = $1 and id = $2
      for update`,
    [organizationId, jobId],
  );
  const jobRow = job.rows[0];
  if (!jobRow || terminalJobStatus(jobRow.status)) return;
  const budget = await attemptBudget(transaction, organizationId, jobId);
  if (
    !budget || budget.live !== 0 || budget.terminal < jobRow.maxAttempts
  ) return;
  const context = await loadWorkflowLifecycleContext(
    transaction,
    organizationId,
    jobId,
  );
  if (context) {
    await finalizeWorkflowFailure(transaction, context, attemptId, metadata);
    return;
  }
  if (jobRow.action === COORDINATOR_TURN_ACTION) {
    await failCoordinatorJobAttemptsExhausted(
      transaction,
      organizationId,
      jobId,
      attemptId,
      metadata,
    );
    return;
  }
  if (jobRow.action === PREVIEW_RUN_ACTION && jobRow.runStepId === null) {
    await failPreviewJobAttemptsExhausted(transaction, organizationId, jobId);
    return;
  }
  if (jobRow.action !== "repository.inspect" || jobRow.runStepId !== null) {
    return;
  }
  // Only onboarding-backed inspections have a standalone terminal lifecycle.
  const inspection = await transaction.query<{
    applicationId: string;
    repositoryId: string;
    attemptId: string;
  }>(
    `select job.application_id as "applicationId",
            job.repository_id as "repositoryId", attempt.id as "attemptId"
       from bakery.jobs job
       join bakery.repository_onboardings onboarding
         on onboarding.organization_id = job.organization_id
        and onboarding.application_id = job.application_id
        and onboarding.repository_id = job.repository_id
        and onboarding.job_id = job.id
        and onboarding.input = job.input
       join bakery.job_attempts attempt
         on attempt.organization_id = job.organization_id
        and attempt.job_id = job.id
      where job.organization_id = $1 and job.id = $2
        and job.run_step_id is null and job.action = 'repository.inspect'
        and attempt.status not in ('leased', 'running', 'canceling')
        and ($3::uuid is null or attempt.id = $3)
      order by attempt.attempt_no desc, attempt.id desc
      limit 1`,
    [organizationId, jobId, attemptId],
  );
  const inspectionRow = inspection.rows[0];
  if (!inspectionRow) return;
  const failed = await transaction.query<{ version: number }>(
    `update bakery.jobs
        set status = 'failed', current_fence = current_fence + 1,
            updated_at = current_timestamp, version = version + 1
      where organization_id = $1 and id = $2
        and status not in ('completed', 'failed', 'canceled')
      returning version`,
    [organizationId, jobId],
  );
  const failedRow = failed.rows[0];
  if (!failedRow) return;
  await appendDomainEvent(transaction, {
    organizationId,
    applicationId: inspectionRow.applicationId,
    repositoryId: inspectionRow.repositoryId,
    eventType: "job.updated",
    aggregateId: jobId,
    aggregateVersion: failedRow.version,
    payload: {
      jobId,
      attemptId: inspectionRow.attemptId,
      version: failedRow.version,
    },
    traceId: metadata.traceId,
  });
  await appendAudit(transaction, {
    organizationId,
    principalId: null,
    operation: "jobs.attempt_budget_exhausted",
    resourceType: "job",
    resourceId: jobId,
    requestId: metadata.requestId,
    traceId: metadata.traceId,
    details: { code: "ATTEMPT_BUDGET_EXHAUSTED" },
  });
}

/**
 * A coordinator turn has one attempt and no run step. When that attempt ends
 * without a result (expired lease, quarantine) the job is `failed`, never
 * re-offered, and the funding reservation goes back to the account.
 */
async function failCoordinatorJobAttemptsExhausted(
  transaction: PgTransactionClient,
  organizationId: string,
  jobId: string,
  attemptId: string | null,
  metadata: RequestMetadata,
): Promise<void> {
  const failed = await transaction.query<{ version: number }>(
    `update bakery.jobs
        set status = 'failed', current_fence = current_fence + 1,
            updated_at = current_timestamp, version = version + 1
      where organization_id = $1 and id = $2
        and action = 'coordinator.turn' and run_step_id is null
        and conversation_turn_id is not null
        and status not in ('completed', 'failed', 'canceled')
      returning version`,
    [organizationId, jobId],
  );
  const failedRow = failed.rows[0];
  if (!failedRow) return;
  const latestAttempt = await transaction.query<{ id: string }>(
    `select id
       from bakery.job_attempts
      where organization_id = $1 and job_id = $2
        and status not in ('leased', 'running', 'canceling')
        and ($3::uuid is null or id = $3)
      order by attempt_no desc, id desc
      limit 1`,
    [organizationId, jobId, attemptId],
  );
  const completedAttemptId = latestAttempt.rows[0]?.id;
  if (completedAttemptId) {
    await appendDomainEvent(transaction, {
      organizationId,
      eventType: "job.updated",
      aggregateId: jobId,
      aggregateVersion: failedRow.version,
      payload: {
        jobId,
        attemptId: completedAttemptId,
        version: failedRow.version,
      },
      traceId: metadata.traceId,
    });
  }
  await appendAudit(transaction, {
    organizationId,
    principalId: null,
    operation: "jobs.attempt_budget_exhausted",
    resourceType: "job",
    resourceId: jobId,
    requestId: metadata.requestId,
    traceId: metadata.traceId,
    details: { code: "ATTEMPT_BUDGET_EXHAUSTED" },
  });
  await releaseCoordinatorJobReservation(transaction, {
    organizationId,
    jobId,
  });
}

function terminalJobStatus(status: string): boolean {
  return ["completed", "failed", "canceled"].includes(status);
}

export async function reclaimExpiredAttempts(
  transaction: PgTransactionClient,
  organizationId?: string,
  metadata?: RequestMetadata,
  principalId: string | null = null,
  batchSize = RECLAIM_COORDINATOR_BATCH_SIZE,
): Promise<void> {
  const eventMetadata = metadata ?? {
    requestId: `reclaim:${organizationId ?? "all"}`,
    traceId: organizationId ?? "reclaim-coordinator",
  };
  const expired = await transaction.query<{
    id: string;
    organization_id: string;
    job_id: string;
    fence: string | number;
    currentFence: string | number;
    restartLost: boolean;
  }>(
    `select attempt.id, attempt.organization_id, attempt.job_id,
            attempt.fence, job.current_fence as "currentFence",
            (
              (
                attempt.status = 'quarantined' and exists (
                  select 1 from bakery.audit_events audit
                   where audit.organization_id = attempt.organization_id
                     and audit.operation = 'workers.attempt_quarantined'
                     and audit.resource_id = attempt.id::text
                     and audit.details ->> 'reason' = 'heartbeat_reconciliation'
                )
              ) or (
                attempt.status in ('leased', 'running', 'canceling') and exists (
                  select 1 from bakery.worker_hosts host
                   where host.organization_id = attempt.organization_id
                     and host.id = attempt.worker_host_id
                     and host.worker_session_id is distinct from
                         attempt.worker_session_id
                )
              )
            ) as "restartLost"
       from bakery.job_attempts attempt
       join bakery.jobs job
         on job.organization_id = attempt.organization_id
        and job.id = attempt.job_id
      where ($1::uuid is null or attempt.organization_id = $1)
        and (
          attempt.status = 'quarantined' or
          (
            attempt.status in ('leased', 'running', 'canceling')
            and attempt.lease_expires_at <= clock_timestamp()
          )
        )
      order by attempt.lease_expires_at asc, attempt.id asc
      limit $2
      for update of attempt skip locked`,
    [organizationId ?? null, batchSize],
  );
  const lifecycleContexts = new Map<string, WorkflowLifecycleContext | null>();
  const lockOrder = [...expired.rows].sort((left, right) =>
    `${left.organization_id}:${left.job_id}`.localeCompare(
      `${right.organization_id}:${right.job_id}`,
    )
  );
  for (const candidate of lockOrder) {
    lifecycleContexts.set(
      `${candidate.organization_id}:${candidate.job_id}`,
      await loadWorkflowLifecycleContext(
        transaction,
        candidate.organization_id,
        candidate.job_id,
      ),
    );
  }
  for (const candidate of expired.rows) {
    assertBigIntAtLeast(candidate.fence, 1n);
    assertBigIntAtLeast(candidate.currentFence, 0n);
    const attemptUpdate = await transaction.query<{ version: number }>(
      `update bakery.job_attempts
          set status = 'lost', ended_at = current_timestamp,
              updated_at = current_timestamp, version = version + 1
        where organization_id = $1 and id = $2
          and (
            status = 'quarantined' or
            (
              status in ('leased', 'running', 'canceling')
              and lease_expires_at <= clock_timestamp()
            )
          )
        returning version`,
      [candidate.organization_id, candidate.id],
    );
    if (!attemptUpdate.rows[0]) continue;
    if (candidate.restartLost) {
      const restartBump = await transaction.query<{ runStepId: string | null }>(
        `update bakery.jobs
            set max_attempts = max_attempts + 1,
                updated_at = current_timestamp, version = version + 1
          where organization_id = $1 and id = $2
            and status in ('leased', 'running', 'awaiting_reconciliation')
            and cancel_requested_at is null
          returning run_step_id as "runStepId"`,
        [candidate.organization_id, candidate.job_id],
      );
      const restartStepId = restartBump.rows[0]?.runStepId ?? null;
      if (restartStepId) {
        await transaction.query(
          `update bakery.run_steps
              set error = jsonb_build_object(
                    'code', 'WORKER_RESTARTED',
                    'message', 'Interrupted by a worker restart, running again.'
                  ),
                  updated_at = current_timestamp,
                  version = version + 1
            where organization_id = $1 and id = $2
              and status not in ('completed', 'failed', 'canceled', 'blocked', 'needs_human')`,
          [candidate.organization_id, restartStepId],
        );
      }
    }
    const budget = await transaction.query<{
      maxAttempts: number;
      terminalAttempts: string;
      liveAttempts: string;
    }>(
      `select job.max_attempts as "maxAttempts",
              count(*) filter (
                where attempt.status not in ('leased', 'running', 'canceling')
              )::text as "terminalAttempts",
              count(*) filter (
                where attempt.status in ('leased', 'running', 'canceling')
              )::text as "liveAttempts"
         from bakery.jobs job
         left join bakery.job_attempts attempt
           on attempt.organization_id = job.organization_id
          and attempt.job_id = job.id
        where job.organization_id = $1 and job.id = $2
        group by job.id`,
      [candidate.organization_id, candidate.job_id],
    );
    const budgetRow = budget.rows[0];
    if (
      budgetRow &&
      Number(budgetRow.terminalAttempts) >= budgetRow.maxAttempts &&
      Number(budgetRow.liveAttempts) === 0
    ) {
      await markJobAttemptBudgetExhausted(
        transaction,
        candidate.organization_id,
        candidate.job_id,
        candidate.id,
        eventMetadata,
      );
    } else {
      const jobUpdate = await transaction.query<{ version: number }>(
        `update bakery.jobs
            set status = 'queued', current_fence = current_fence + 1,
                updated_at = current_timestamp, version = version + 1
          where organization_id = $1 and id = $2
            and status in ('leased', 'running', 'awaiting_reconciliation')
          returning version`,
        [candidate.organization_id, candidate.job_id],
      );
      if (jobUpdate.rows[0]) {
        const context = lifecycleContexts.get(
          `${candidate.organization_id}:${candidate.job_id}`,
        ) ?? null;
        await appendDomainEvent(transaction, {
          organizationId: candidate.organization_id,
          ...(context
            ? {
              applicationId: context.applicationId,
              repositoryId: context.repositoryId,
              taskId: context.taskId,
              conversationId: context.conversationId,
            }
            : {}),
          eventType: "job.updated",
          aggregateId: candidate.job_id,
          aggregateVersion: jobUpdate.rows[0].version,
          payload: {
            jobId: candidate.job_id,
            attemptId: candidate.id,
            version: jobUpdate.rows[0].version,
          },
          traceId: context?.originalTraceId ?? eventMetadata.traceId,
        });
      }
    }
    await appendAudit(transaction, {
      organizationId: candidate.organization_id,
      principalId,
      operation: "workers.attempt_reclaimed",
      resourceType: "job_attempt",
      resourceId: candidate.id,
      requestId: eventMetadata.requestId,
      traceId: eventMetadata.traceId,
      details: {
        jobId: candidate.job_id,
        reason: candidate.restartLost ? "worker_restarted" : "lease_expired",
      },
    });
  }
}

export const BUSY_FAULT_CODES: readonly string[] = Object.freeze([
  "CLAUDE_HARNESS_BUSY",
  "CODEX_HARNESS_BUSY",
  "PI_HARNESS_BUSY",
]);
export const PLACEMENT_FAULT_CODES: readonly string[] = Object.freeze([
  "CHECK_REVISION_UNAVAILABLE",
  "ARTIFACT_PUBLISH_UNAVAILABLE",
  "CLAUDE_HARNESS_REPAIR_REVISION_UNAVAILABLE",
  "CODEX_HARNESS_REPAIR_REVISION_UNAVAILABLE",
  "PI_HARNESS_REPAIR_REVISION_UNAVAILABLE",
  "WORKER_RESPONSE_ASSIGNMENT_INVALID",
  ...BUSY_FAULT_CODES,
]);
export const PLACEMENT_RETRY_LIMIT = 3;
export const BUSY_FAULT_BACKOFF_SECONDS: readonly number[] = Object.freeze([
  30,
  90,
  180,
]);

export function isBusyFault(code: unknown): boolean {
  return typeof code === "string" && BUSY_FAULT_CODES.includes(code);
}

export function busyFaultBackoffSeconds(spent: number): number {
  const index = Math.min(Math.max(spent, 1), BUSY_FAULT_BACKOFF_SECONDS.length);
  return BUSY_FAULT_BACKOFF_SECONDS[index - 1] ?? 0;
}
export const DOCUMENT_REFUSED_FAULT_CODE = "FREEFORM_DOCUMENT_REFUSED";
export const STEP_FAULT_RETRY_ACTIONS: readonly string[] = Object.freeze([
  "harness.implement",
  "harness.repair",
  "review.independent",
  "agent.freeform",
  "quality.check",
]);
export const STEP_FAULT_RETRY_LIMIT = 2;
export const STREAM_FAULT_CODES: readonly string[] = Object.freeze([
  "CLAUDE_HARNESS_EXIT_NONZERO",
]);
export const STREAM_FAULT_RETRY_LIMIT = 1;

export function isStreamFault(code: unknown): boolean {
  return typeof code === "string" && STREAM_FAULT_CODES.includes(code);
}
export const STEP_FAULT_BACKOFF_SECONDS = 30;
const UNANSWERED_QUESTION_FAULT_CODE = "CLAUDE_HARNESS_QUESTION_UNANSWERED";

function usageForbidsStepRetry(options: {
  usageRecorded?: boolean;
  faultCode?: string;
}): boolean {
  return options.usageRecorded === true &&
    options.faultCode !== UNANSWERED_QUESTION_FAULT_CODE;
}

export function isStepFaultRetryAction(action: unknown): boolean {
  return typeof action === "string" &&
    STEP_FAULT_RETRY_ACTIONS.includes(action);
}
export const DOCUMENT_REPAIR_LIMIT = 2;

export function isPlacementFault(code: unknown): boolean {
  return typeof code === "string" && PLACEMENT_FAULT_CODES.includes(code);
}

export function isDocumentRefusal(code: unknown): boolean {
  return code === DOCUMENT_REFUSED_FAULT_CODE;
}

async function failedAttemptsWithFault(
  transaction: PgTransactionClient,
  organizationId: string,
  jobId: string,
  codes: readonly string[],
): Promise<number> {
  const spent = await transaction.query<{ spent: string }>(
    `select count(*)::text as spent
       from bakery.job_attempts
      where organization_id = $1 and job_id = $2 and status = 'failed'
        and result->'fault'->>'code' = any($3::text[])`,
    [organizationId, jobId, codes],
  );
  return Number(spent.rows[0]?.spent ?? "0");
}

async function failedRetryableAttempts(
  transaction: PgTransactionClient,
  organizationId: string,
  jobId: string,
): Promise<number> {
  const spent = await transaction.query<{ spent: string }>(
    `select count(*)::text as spent
       from bakery.job_attempts
      where organization_id = $1 and job_id = $2 and status = 'failed'
        and result->'fault'->>'retryable' = 'true'`,
    [organizationId, jobId],
  );
  return Number(spent.rows[0]?.spent ?? "0");
}

async function otherMachineOnline(
  transaction: PgTransactionClient,
  options: { organizationId: string; attemptId: string },
): Promise<boolean> {
  const found = await transaction.query<{ online: boolean }>(
    `select exists (
       select 1
         from bakery.job_attempts attempt
         join bakery.worker_hosts other_host
           on other_host.organization_id = attempt.organization_id
          and other_host.id is distinct from attempt.worker_host_id
        where attempt.organization_id = $1 and attempt.id = $2
          and other_host.archived_at is null
          and other_host.desired_mode = 'accepting'
          and ${machineHeardSql("other_host")}
     ) as online`,
    [options.organizationId, options.attemptId],
  );
  return found.rows[0]?.online === true;
}

async function extraAttemptAllowed(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    jobId: string;
    action: string;
    placementFault?: boolean;
    documentRefusal?: boolean;
    usageRecorded?: boolean;
    faultCode?: string;
    modelFallback?: boolean;
  },
): Promise<boolean> {
  if (options.modelFallback === true) return true;
  if (options.placementFault === true) {
    return await failedAttemptsWithFault(
      transaction,
      options.organizationId,
      options.jobId,
      PLACEMENT_FAULT_CODES,
    ) <= PLACEMENT_RETRY_LIMIT;
  }
  if (options.documentRefusal === true) {
    return await failedAttemptsWithFault(
      transaction,
      options.organizationId,
      options.jobId,
      [DOCUMENT_REFUSED_FAULT_CODE],
    ) <= DOCUMENT_REPAIR_LIMIT;
  }
  if (
    !usageForbidsStepRetry(options) && isStepFaultRetryAction(options.action)
  ) {
    return await failedRetryableAttempts(
      transaction,
      options.organizationId,
      options.jobId,
    ) <= (isStreamFault(options.faultCode)
      ? STREAM_FAULT_RETRY_LIMIT
      : STEP_FAULT_RETRY_LIMIT);
  }
  return false;
}

/**
 * Requeues a workflow job whose attempt just failed with a retryable fault.
 *
 * The caller has already set the attempt `failed`. The job goes back to
 * `queued` under a new fence when attempts remain, so a harness timeout gets
 * its remaining attempts like a lost lease does. This is safe because the
 * caller only asks when the failure reported no usage (the budget intent is
 * still held, so the re-claim is funded) and a retryable fault means the
 * worker confirmed the harness process is gone. A job with a cancel request,
 * an inspection job, an unfinished sibling attempt or a spent attempt budget
 * stays terminal: this returns false and the caller finishes the job.
 */
export async function requeueRetryableAttemptFailure(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    jobId: string;
    attemptId: string;
    fence: string;
    metadata: RequestMetadata;
    placementFault?: boolean;
    busyFault?: boolean;
    documentRefusal?: boolean;
    usageRecorded?: boolean;
    faultCode?: string;
    modelFallback?: boolean;
  },
): Promise<boolean> {
  const job = await transaction.query<{
    status: string;
    action: string;
    runStepId: string | null;
    cancelRequestedAt: Date | null;
    currentFence: string | number;
    maxAttempts: number;
  }>(
    `select status, action, run_step_id as "runStepId",
            cancel_requested_at as "cancelRequestedAt",
            current_fence as "currentFence", max_attempts as "maxAttempts"
       from bakery.jobs
      where organization_id = $1 and id = $2
      for update`,
    [options.organizationId, options.jobId],
  );
  const row = job.rows[0];
  if (
    !row ||
    !["leased", "running"].includes(row.status) ||
    row.cancelRequestedAt !== null ||
    row.runStepId === null ||
    row.action === "repository.inspect" ||
    BigInt(row.currentFence) !== BigInt(options.fence)
  ) return false;
  const budget = await attemptBudget(
    transaction,
    options.organizationId,
    options.jobId,
  );
  if (!budget || budget.live !== 0) return false;
  const extraAttempt = budget.terminal >= row.maxAttempts;
  if (
    extraAttempt &&
    !await extraAttemptAllowed(transaction, { ...options, action: row.action })
  ) {
    return false;
  }
  const stepFaultRetry = extraAttempt && options.placementFault !== true &&
    options.documentRefusal !== true && options.modelFallback !== true;
  const delaySeconds = options.busyFault === true &&
      !await otherMachineOnline(transaction, options)
    ? busyFaultBackoffSeconds(
      await failedAttemptsWithFault(
        transaction,
        options.organizationId,
        options.jobId,
        PLACEMENT_FAULT_CODES,
      ),
    )
    : stepFaultRetry
    ? STEP_FAULT_BACKOFF_SECONDS
    : 0;
  const context = await loadWorkflowLifecycleContext(
    transaction,
    options.organizationId,
    options.jobId,
  );
  const update = await transaction.query<{ version: number }>(
    `update bakery.jobs
        set status = 'queued', current_fence = current_fence + 1,
            max_attempts = max_attempts + $4::integer,
            available_at = case when $5::boolean
                                then clock_timestamp() +
                                     make_interval(secs => $6::double precision)
                                else available_at end,
            updated_at = current_timestamp, version = version + 1
      where organization_id = $1 and id = $2
        and status in ('leased', 'running') and current_fence = $3
      returning version`,
    [
      options.organizationId,
      options.jobId,
      options.fence,
      extraAttempt ? 1 : 0,
      options.placementFault === true || stepFaultRetry,
      delaySeconds,
    ],
  );
  const version = update.rows[0]?.version;
  if (version === undefined) return false;
  await appendDomainEvent(transaction, {
    organizationId: options.organizationId,
    ...(context
      ? {
        applicationId: context.applicationId,
        repositoryId: context.repositoryId,
        taskId: context.taskId,
        conversationId: context.conversationId,
      }
      : {}),
    eventType: "job.updated",
    aggregateId: options.jobId,
    aggregateVersion: version,
    payload: { jobId: options.jobId, attemptId: options.attemptId, version },
    traceId: context?.originalTraceId ?? options.metadata.traceId,
  });
  return true;
}

const SINGLE_REFUSAL_LEAD =
  "Your last answer was refused and not saved. Write the whole document again and fix this: ";

export function documentRefusalPrompt(refusal: string): string {
  return `${SINGLE_REFUSAL_LEAD}${refusal}`;
}

export function documentRefusalsPrompt(refusals: readonly string[]): string {
  if (refusals.length === 1) return documentRefusalPrompt(refusals[0]);
  return [
    "Your earlier answers were refused and not saved. Write the whole document again and fix every one of these, not only the last:",
    ...refusals.map((refusal) => `- ${refusal}`),
  ].join("\n");
}

function earlierRefusals(
  dispatch: Record<string, unknown> | null,
): readonly string[] {
  const listed = dispatch?.[DOCUMENT_REFUSALS_DISPATCH_KEY];
  if (Array.isArray(listed)) {
    return listed.filter((refusal): refusal is string =>
      typeof refusal === "string"
    );
  }
  const note = dispatch?.[DOCUMENT_REFUSAL_DISPATCH_KEY];
  return typeof note === "string" && note.startsWith(SINGLE_REFUSAL_LEAD)
    ? [note.slice(SINGLE_REFUSAL_LEAD.length)]
    : [];
}

export async function carryDocumentRefusalIntoRetry(
  transaction: PgTransactionClient,
  options: { organizationId: string; jobId: string; refusal: string },
): Promise<boolean> {
  const found = await transaction.query<{
    input: unknown;
    runStepId: string;
    dispatch: Record<string, unknown> | null;
  }>(
    `select job.input, job.run_step_id as "runStepId", step.dispatch
       from bakery.jobs job
       join bakery.run_steps step
         on step.organization_id = job.organization_id
        and step.id = job.run_step_id
      where job.organization_id = $1 and job.id = $2
      for update of job, step`,
    [options.organizationId, options.jobId],
  );
  const row = found.rows[0];
  const input = row?.input;
  if (
    row === undefined || input === null || typeof input !== "object" ||
    Array.isArray(input) ||
    typeof (input as { prompt?: unknown }).prompt !== "string"
  ) return false;
  const base = withoutRecordedSuffix(
    input,
    row.dispatch?.[DOCUMENT_REFUSAL_DISPATCH_KEY],
  ) as { prompt: string };
  const refusals = [
    ...earlierRefusals(row.dispatch).filter((refusal) =>
      refusal !== options.refusal
    ),
    options.refusal,
  ];
  const note = documentRefusalsPrompt(refusals);
  await transaction.query(
    `update bakery.run_steps
        set dispatch = coalesce(dispatch, '{}'::jsonb) ||
              jsonb_build_object($3::text, $4::text, $5::text, $6::jsonb)
      where organization_id = $1 and id = $2`,
    [
      options.organizationId,
      row.runStepId,
      DOCUMENT_REFUSAL_DISPATCH_KEY,
      note,
      DOCUMENT_REFUSALS_DISPATCH_KEY,
      JSON.stringify(refusals),
    ],
  );
  await transaction.query(
    `update bakery.jobs
        set input = jsonb_set(input, '{prompt}', to_jsonb($3::text))
      where organization_id = $1 and id = $2`,
    [options.organizationId, options.jobId, `${base.prompt}\n\n${note}`],
  );
  return true;
}

export type RetiredStepRefusal = Readonly<{
  note: string;
  refusals: readonly string[];
}>;

export async function refusalOfRetiredStep(
  transaction: Pick<PgTransactionClient, "query">,
  options: { organizationId: string; runId: string; runStepId: string },
): Promise<RetiredStepRefusal | undefined> {
  const retired = await transaction.query<
    {
      code: unknown;
      detail: unknown;
      dispatch?: Record<string, unknown> | null;
      currentIteration: unknown;
    }
  >(
    `select retired.error->>'code' as code, retired.error->>'detail' as detail,
            retired.dispatch as dispatch,
            current.iteration as "currentIteration"
       from bakery.run_steps current
       join bakery.run_steps retired
         on retired.organization_id = current.organization_id
        and retired.run_id = current.run_id
        and retired.step_key = current.step_key
        and retired.iteration < 0
      where current.organization_id = $1 and current.run_id = $2
        and current.id = $3 and current.iteration = 0
      order by retired.iteration asc
      limit 1`,
    [options.organizationId, options.runId, options.runStepId],
  );
  const last = retired.rows[0];
  if (
    last?.currentIteration !== 0 ||
    last.code !== "FREEFORM_DOCUMENT_REFUSED" ||
    typeof last.detail !== "string" || last.detail.trim() === ""
  ) {
    return undefined;
  }
  const detail = last.detail;
  const refusals = [
    ...earlierRefusals(last.dispatch ?? null).filter((refusal) =>
      refusal !== detail
    ),
    detail,
  ];
  return { note: documentRefusalsPrompt(refusals), refusals };
}

export const DOCUMENT_REFUSED_AUDIT_OPERATION = "workers.document_refused";

export async function recordedDocumentRefusal(
  transaction: PgTransactionClient,
  options: { organizationId: string; attemptId: string },
): Promise<string | undefined> {
  const recorded = await transaction.query<{ refusal: string | null }>(
    `select details->>'refusal' as refusal
       from bakery.audit_events
      where organization_id = $1 and operation = $2
        and resource_type = 'job_attempt' and resource_id = $3
      order by created_at desc
      limit 1`,
    [
      options.organizationId,
      DOCUMENT_REFUSED_AUDIT_OPERATION,
      options.attemptId,
    ],
  );
  return recorded.rows[0]?.refusal ?? undefined;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function claimedCapabilities(
  storedValue: unknown,
  claimValue: unknown,
): readonly string[] {
  const stored = stringList(storedValue);
  const claimed = stringList(claimValue);
  if (claimed.length === 0) return stored;
  const allowed = hostAllowedCapabilities(stored, claimed);
  return claimed.filter((capability) => allowed.includes(capability));
}

export async function rebindLiveClaimAttempt(
  transaction: PgTransactionClient,
  identity: WorkerIdentity,
  attemptId: string | null | undefined,
  authorityTime?: Date,
): Promise<boolean> {
  if (attemptId) {
    const attempt = await transaction.query<
      {
        job_id: string;
        run_step_id: string | null;
        action: string;
        claim_capabilities: unknown;
      }
    >(
      `select job.id as job_id, job.run_step_id, job.action,
              attempt.claim_capabilities
         from bakery.job_attempts attempt
         join bakery.jobs job on job.organization_id = attempt.organization_id and job.id = attempt.job_id
        where attempt.organization_id = $1 and attempt.id = $2 and attempt.worker_host_id = $3`,
      [identity.host.organizationId, attemptId, identity.host.id],
    );
    const row = attempt.rows[0];
    const capabilities = row === undefined
      ? []
      : claimedCapabilities(identity.host.capabilities, row.claim_capabilities);
    if (row?.action === COORDINATOR_TURN_ACTION && row.run_step_id === null) {
      if (!capabilities.includes("model")) {
        throw new StandardError({ code: "AUTH_FORBIDDEN" });
      }
    } else if (row?.run_step_id !== null && row?.run_step_id !== undefined) {
      const requirements = await admitRepositoryExecutionJob(
        transaction,
        identity.host.organizationId,
        row.job_id,
      );
      if (
        !hostMeetsJobRequirements(requirements, {
          id: identity.host.id,
          os: identity.host.os,
          capabilities,
        })
      ) {
        throw new StandardError({ code: "AUTH_FORBIDDEN" });
      }
    }
  }
  if (!attemptId || identity.host.workerSessionId === null) return false;
  const live = await transaction.query<{ id: string }>(
    `select attempt.id
       from bakery.job_attempts attempt
       join bakery.jobs job
         on job.organization_id = attempt.organization_id
        and job.id = attempt.job_id
      where attempt.organization_id = $1
        and attempt.worker_host_id = $2
        and attempt.id = $3
        and attempt.status in ('leased', 'running', 'canceling')
        and attempt.lease_expires_at > coalesce(
          $4::timestamptz,
          clock_timestamp()
        )
        and job.current_fence = attempt.fence
      for update of attempt, job`,
    [
      identity.host.organizationId,
      identity.host.id,
      attemptId,
      authorityTime ?? null,
    ],
  );
  if (!live.rows[0]) return false;
  const updated = await transaction.query(
    `update bakery.job_attempts
        set worker_session_id = $4,
            worker_session_generation = $5,
            updated_at = coalesce($6::timestamptz, current_timestamp),
            version = version + 1
      where organization_id = $1 and worker_host_id = $2 and id = $3`,
    [
      identity.host.organizationId,
      identity.host.id,
      attemptId,
      identity.host.workerSessionId,
      sessionGeneration(identity.host.workerSessionGeneration, 0n).toString(),
      authorityTime ?? null,
    ],
  );
  return updated.rowCount === 1;
}
