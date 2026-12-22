import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "@bakery/persistence";
import {
  appendAudit,
  appendDomainEvent,
} from "@bakery/persistence/event-audit";
import { createResultsRepository } from "@bakery/persistence/results";
import { reconcileCoordinationForTerminalTask } from "../work/coordination-projection.ts";
import {
  captureStepWorkspace,
  workspaceRefusalError,
} from "../work/files-workspaces.ts";
import { readPlanHost } from "../delivery/plan-host.ts";
import { endPlanRunAfterStepFailure } from "../workflow-adapter/bakery-postgres-store.ts";
import { type FileRefusal, refusedFile } from "./refused-file.ts";
import type { RequestMetadata } from "./shared.ts";
import {
  readStepTranscriptLink,
  withTranscriptLink,
} from "./step-transcript.ts";

const SELF_PUBLISHING_ACTION = "agent.freeform";

const RUN_END_STATUSES: readonly string[] = ["completed", "failed", "canceled"];

type FinishedAttempt = Readonly<
  { organizationId: string; id: string; jobId: string }
>;

type StepResultInput = Readonly<{
  finished: FinishedAttempt;
  status: "completed" | "failed" | "canceled";
  input: Record<string, unknown>;
  principalId: string;
  metadata: RequestMetadata;
  runStepId: string | null;
}>;

type AnsweredFileVerdict =
  | Readonly<{ kind: "passed" }>
  | Readonly<{ kind: "refused" } & FileRefusal>;

type SavedFileVerdict = AnsweredFileVerdict | Readonly<{ kind: "unanswered" }>;

async function finalizeRunStep(
  transaction: PgTransactionClient,
  step: StepResultInput,
): Promise<void> {
  const captured = step.status === "completed" && step.runStepId !== null
    ? await captureStepWorkspace(transaction, {
      organizationId: step.finished.organizationId,
      runStepId: step.runStepId,
    })
    : undefined;
  const refused = captured?.kind === "refused";
  const status = refused ? "failed" : step.status;
  const finalized = await createResultsRepository(transaction).finalizeRunStep({
    attempt: step.finished,
    status,
    input: await withFailedStepTranscript(
      transaction,
      step,
      status,
      refused
        ? { ...step.input, fault: workspaceRefusalError(captured.code) }
        : step.input,
    ),
    principalId: step.principalId,
    metadata: step.metadata,
  });
  const ended = RUN_END_STATUSES.includes(finalized.runStatus) ||
    (finalized.stepStatus === "failed" &&
      await endPlanRunAfterStepFailure(
        transaction,
        finalized.runId,
        readPlanHost,
      ));
  if (ended) {
    await reconcileCoordinationForTerminalTask(transaction, {
      organizationId: finalized.organizationId,
      taskId: finalized.taskId,
      traceId: step.metadata.traceId,
    });
  }
}

async function withFailedStepTranscript(
  transaction: PgTransactionClient,
  step: StepResultInput,
  status: StepResultInput["status"],
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (status !== "failed" || step.runStepId === null) return input;
  const link = await readStepTranscriptLink(
    transaction,
    step.finished.organizationId,
    step.runStepId,
  );
  return { ...input, fault: withTranscriptLink(input.fault, link) };
}

function savedVersionIds(result: unknown): string[] {
  const saved = (result as { artifacts?: readonly { versionId?: unknown }[] })
    ?.artifacts ?? [];
  return saved.map((ref) => ref.versionId).filter(
    (versionId): versionId is string => typeof versionId === "string",
  );
}

async function savedFileVerdict(
  transaction: PgTransactionClient,
  organizationId: string,
  runStepId: string,
  result: unknown,
  versionRead: "held" | "current",
): Promise<SavedFileVerdict> {
  const found = await transaction.query<{ status: string } & FileRefusal>(
    `select publication_status as status, refused_reason as reason,
            refused_rule_type as rule
       from bakery.artifact_versions
      where organization_id = $1 and run_step_id = $2 and id = any($3::uuid[])
      order by id
      ${versionRead === "held" ? "for share" : ""}`,
    [organizationId, runStepId, savedVersionIds(result)],
  );
  const refused = found.rows.find((row) => row.status === "refused");
  if (refused) {
    return { kind: "refused", reason: refused.reason, rule: refused.rule };
  }
  return found.rows.some((row) => row.status === "staged")
    ? { kind: "unanswered" }
    : { kind: "passed" };
}

function refusedFileFault(refusal: FileRefusal) {
  const { message, facts } = refusedFile(refusal);
  return {
    code: "FREEFORM_FILE_PROBE_REFUSED",
    ...facts,
    message,
    retryable: false,
  };
}

async function waitForProbe(
  transaction: PgTransactionClient,
  step: StepResultInput & Readonly<{ runStepId: string }>,
): Promise<void> {
  const { organizationId } = step.finished;
  const waiting = await transaction.query<{
    run_id: string;
    task_id: string;
    application_id: string;
    repository_id: string | null;
    conversation_id: string;
  }>(
    `update bakery.run_steps step
        set status = 'waiting',
            started_at = coalesce(step.started_at, current_timestamp),
            updated_at = current_timestamp, version = step.version + 1
       from bakery.workflow_runs run, bakery.tasks task
      where step.organization_id = $1 and step.id = $2
        and step.status in ('pending', 'running')
        and run.organization_id = step.organization_id and run.id = step.run_id
        and task.organization_id = run.organization_id and task.id = run.task_id
      returning run.id as run_id, run.task_id, task.application_id,
                task.repository_id, task.conversation_id`,
    [organizationId, step.runStepId],
  );
  const row = waiting.rows[0];
  if (!row) throw new StandardError({ code: "STATE_CONFLICT" });
  const run = await transaction.query<{ version: number }>(
    `update bakery.workflow_runs
        set status = case when status = 'paused' then status else 'running' end,
            started_at = coalesce(started_at, current_timestamp),
            updated_at = current_timestamp, version = version + 1
      where organization_id = $1 and id = $2
        and status in ('queued', 'running', 'paused')
      returning version`,
    [organizationId, row.run_id],
  );
  const version = run.rows[0]?.version;
  if (version === undefined) {
    throw new StandardError({ code: "STATE_CONFLICT" });
  }
  await appendDomainEvent(transaction, {
    organizationId,
    eventType: "run.updated",
    aggregateId: row.run_id,
    aggregateVersion: version,
    applicationId: row.application_id,
    repositoryId: row.repository_id,
    taskId: row.task_id,
    conversationId: row.conversation_id,
    payload: { runId: row.run_id, version },
    traceId: step.metadata.traceId,
  });
  await appendAudit(transaction, {
    organizationId,
    principalId: step.principalId,
    operation: "workers.result",
    resourceType: "job_attempt",
    resourceId: step.finished.id,
    requestId: step.metadata.requestId,
    traceId: step.metadata.traceId,
    details: {
      jobId: step.finished.jobId,
      runId: row.run_id,
      stepId: step.runStepId,
      status: step.status,
      awaiting: "file_probe",
    },
  });
}

async function finishCheckedStep(
  transaction: PgTransactionClient,
  step: StepResultInput,
  verdict: AnsweredFileVerdict,
): Promise<void> {
  await finalizeRunStep(
    transaction,
    verdict.kind === "passed" ? step : {
      ...step,
      status: "failed",
      input: { ...step.input, fault: refusedFileFault(verdict) },
    },
  );
}

export async function closeWorkerStep(
  transaction: PgTransactionClient,
  action: string,
  step: StepResultInput,
): Promise<void> {
  const { runStepId } = step;
  if (
    action !== SELF_PUBLISHING_ACTION || step.status !== "completed" ||
    runStepId === null
  ) {
    await finalizeRunStep(transaction, step);
    return;
  }
  const verdict = await savedFileVerdict(
    transaction,
    step.finished.organizationId,
    runStepId,
    step.input.result,
    "held",
  );
  if (verdict.kind === "unanswered") {
    await waitForProbe(transaction, { ...step, runStepId });
    return;
  }
  await finishCheckedStep(transaction, step, verdict);
}

async function lockJobsAwaitingProbe(
  transaction: PgTransactionClient,
  organizationId: string,
  versionIds: readonly string[],
): Promise<void> {
  await transaction.query(
    `select job.id
       from bakery.jobs job
      where job.organization_id = $1
        and job.status = 'completed' and job.action = $3
        and job.run_step_id in (
          select version.run_step_id from bakery.artifact_versions version
           where version.organization_id = $1 and version.id = any($2::uuid[])
        )
      order by job.run_step_id
        for update of job`,
    [organizationId, versionIds, SELF_PUBLISHING_ACTION],
  );
}

export async function closeStepsAwaitingProbe(
  transaction: PgTransactionClient,
  input: Readonly<{
    organizationId: string;
    versionIds: readonly string[];
    traceId: string;
  }>,
): Promise<void> {
  if (input.versionIds.length === 0) return;
  await lockJobsAwaitingProbe(
    transaction,
    input.organizationId,
    input.versionIds,
  );
  const awaiting = await transaction.query<{
    run_step_id: string;
    job_id: string;
    attempt_id: string;
    payload: Record<string, unknown>;
    fence: string;
    principal_id: string;
  }>(
    `select step.id as run_step_id, job.id as job_id,
            attempt.id as attempt_id, attempt.result as payload,
            attempt.fence::text as fence, host.principal_id
       from bakery.run_steps step
       join bakery.jobs job
         on job.organization_id = step.organization_id
        and job.run_step_id = step.id
        and job.status = 'completed' and job.action = $3
       join bakery.job_attempts attempt
         on attempt.organization_id = job.organization_id
        and attempt.job_id = job.id and attempt.status = 'completed'
       join bakery.worker_hosts host
         on host.organization_id = attempt.organization_id
        and host.id = attempt.worker_host_id
      where step.organization_id = $1 and step.status = 'waiting'
        and step.id in (
          select version.run_step_id from bakery.artifact_versions version
           where version.organization_id = $1 and version.id = any($2::uuid[])
        )
      order by step.id`,
    [input.organizationId, input.versionIds, SELF_PUBLISHING_ACTION],
  );
  for (const row of awaiting.rows) {
    const verdict = await savedFileVerdict(
      transaction,
      input.organizationId,
      row.run_step_id,
      row.payload.result,
      "current",
    );
    if (verdict.kind === "unanswered") continue;
    await finishCheckedStep(transaction, {
      finished: {
        organizationId: input.organizationId,
        id: row.attempt_id,
        jobId: row.job_id,
      },
      status: "completed",
      input: { ...row.payload, fence: row.fence },
      principalId: row.principal_id,
      metadata: { requestId: crypto.randomUUID(), traceId: input.traceId },
      runStepId: row.run_step_id,
    }, verdict);
  }
}
