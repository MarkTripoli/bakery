import type { ActionContext } from "@bakery/contracts/action-registry";
import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import {
  LIVE_PREVIEW_START_STATUSES,
  PREVIEW_RUN_ACTION,
  PREVIEW_RUN_MAX_ATTEMPTS,
  type PreviewStartFailureCode,
} from "@bakery/persistence";
import { appendAudit } from "@bakery/persistence/event-audit";
import { machineHeardSql } from "@bakery/persistence/machine-readiness";
import type { z } from "zod";
import type { PgTransactionClient } from "../../platform/database.ts";
import { cancelLiveAttemptOfJob } from "../conversation/coordinator-worker.ts";
import { loadRunHeadSha } from "../delivery/candidate.ts";
import {
  readPreview,
  stopPreview,
} from "../knowledge/previews/running-store.ts";
import { readPreviewCommandForStart } from "../projects/preview-command.ts";
import { readableTaskClause } from "./run-activity.ts";
import { requireWorkTransaction } from "./work-transaction.ts";

const LOG_TAIL_CHARACTERS = 8192;
const PRIORITY = 10;

export type PreviewStartView = z.output<typeof contractSchemas.PreviewStart>;

export type StartKind = "web" | "simulator";

type StartRow = Readonly<{
  id: string;
  kind: StartKind;
  step: "boot" | "install" | "open" | null;
  device: string | null;
  task_id: string;
  run_id: string;
  status: string;
  failure_code: PreviewStartFailureCode | null;
  failure_detail: string | null;
  log_tail: string;
  command: string;
  port: number | null;
  revision: string;
  worker_host_id: string;
  machine_name: string;
  created_at: Date | string;
  updated_at: Date | string;
  version: number;
  job_status: string;
  heard: boolean;
  preview_id: string | null;
}>;

const START_SELECT = `
  select start.id, start.kind, start.step, start.device, start.task_id,
         start.run_id, start.status,
         start.failure_code, start.failure_detail, start.log_tail,
         start.command, start.port, start.revision, start.worker_host_id,
         host.name as machine_name, start.created_at, start.updated_at,
         start.version, job.status as job_status,
         ${machineHeardSql("host")} as heard,
         (select preview.id from bakery.previews preview
           where preview.organization_id = start.organization_id
             and preview.job_id = start.job_id
           order by preview.created_at desc, preview.id desc limit 1)
           as preview_id
    from bakery.preview_starts start
    join bakery.jobs job
      on job.organization_id = start.organization_id and job.id = start.job_id
    join bakery.worker_hosts host
      on host.organization_id = start.organization_id
     and host.id = start.worker_host_id`;

const MACHINE_OFFLINE_DETAIL = "The machine that ran this task is offline.";
const JOB_ENDED_DETAIL = "The preview job ended before the preview was up.";

export function requirePerson(context: ActionContext): void {
  const { actor } = requireWorkTransaction(context);
  if (
    actor.subject.principalType !== "human" ||
    context.agentSession !== undefined
  ) throw new StandardError({ code: "AUTH_FORBIDDEN" });
}

export function refuse(reason: string): never {
  throw new StandardError({ code: "STATE_CONFLICT", params: { reason } });
}

async function viewOf(
  transaction: PgTransactionClient,
  organizationId: string,
  row: StartRow,
): Promise<PreviewStartView> {
  const shared = {
    id: row.id,
    kind: row.kind,
    device: row.device,
    step: null,
    taskId: row.task_id,
    runId: row.run_id,
    logTail: row.log_tail,
    command: row.command,
    port: row.port,
    revision: row.revision,
    machineId: row.worker_host_id,
    machineName: row.machine_name,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    version: row.version,
  };
  const failed = (
    code: PreviewStartFailureCode,
    detail: string | null,
  ): PreviewStartView => ({
    ...shared,
    status: "failed",
    failureCode: row.failure_code ?? code,
    failureDetail: row.failure_detail ?? detail,
    previewId: null,
  });
  const stopped = (): PreviewStartView => ({
    ...shared,
    status: "stopped",
    failureCode: null,
    failureDetail: null,
    previewId: null,
  });
  if (row.status === "failed") return failed("job_failed", null);
  if (row.status === "stopped") return stopped();
  if (row.status === "ready" && row.preview_id !== null) {
    const preview = await readPreview(
      transaction,
      organizationId,
      row.preview_id,
    );
    return preview?.status === "ready"
      ? {
        ...shared,
        status: "ready",
        failureCode: null,
        failureDetail: null,
        previewId: preview.id,
      }
      : stopped();
  }
  if (row.job_status === "failed") {
    return failed("job_failed", JOB_ENDED_DETAIL);
  }
  if (row.job_status === "canceled" || row.job_status === "completed") {
    return stopped();
  }
  if (!row.heard) return failed("machine_offline", MACHINE_OFFLINE_DETAIL);
  return {
    ...shared,
    step: row.step,
    status: "starting",
    failureCode: null,
    failureDetail: null,
    previewId: null,
  };
}

export async function readStart(
  transaction: PgTransactionClient,
  organizationId: string,
  startId: string,
): Promise<PreviewStartView> {
  const found = await transaction.query<StartRow>(
    `${START_SELECT}
      where start.organization_id = $1 and start.id = $2`,
    [organizationId, startId],
  );
  const row = found.rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return contractSchemas.PreviewStart.parse(
    await viewOf(transaction, organizationId, row),
  );
}

export type TaskRow = Readonly<{
  id: string;
  repository_id: string | null;
  current_run_id: string | null;
  archived_at: Date | string | null;
}>;

export async function readableTask(
  context: ActionContext,
  lock: boolean,
): Promise<TaskRow> {
  const { transaction, organizationId, actor } = requireWorkTransaction(
    context,
  );
  const reach = readableTaskClause(actor, 3);
  const found = await transaction.query<TaskRow>(
    `select task.id, task.repository_id, task.current_run_id, task.archived_at
       from bakery.tasks task
      where task.organization_id = $1 and task.id = $2 and ${reach.sql}
      ${lock ? "for update of task" : ""}`,
    [organizationId, context.params.id, ...reach.values],
  );
  const task = found.rows[0];
  if (!task) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return task;
}

export async function liveStartId(
  transaction: PgTransactionClient,
  organizationId: string,
  taskId: string,
  kind: StartKind,
): Promise<string | undefined> {
  const live = await transaction.query<{ id: string }>(
    `select id from bakery.preview_starts
      where organization_id = $1 and task_id = $2 and kind = $4
        and status = any($3::text[])
      for update`,
    [organizationId, taskId, [...LIVE_PREVIEW_START_STATUSES], kind],
  );
  return live.rows[0]?.id;
}

export async function runHead(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<string> {
  try {
    return await loadRunHeadSha(transaction, { organizationId, runId });
  } catch (error) {
    if (
      !(error instanceof StandardError) &&
      !(error instanceof Error && error.message === "WORKFLOW_INPUT_UNRESOLVED")
    ) throw error;
    return await latestReportedHead(transaction, organizationId, runId);
  }
}

async function latestReportedHead(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<string> {
  const reported = await transaction.query<{ head: string }>(
    `select step.output->>'headSha' as head
       from bakery.run_steps step
      where step.organization_id = $1 and step.run_id = $2
        and step.output->>'headSha' ~ '^[0-9a-f]{40}$'
      order by step.iteration desc, step.position desc, step.id desc
      limit 1`,
    [organizationId, runId],
  );
  const head = reported.rows[0]?.head;
  if (head === undefined) refuse("preview_no_commit");
  return head;
}

export async function runMachine(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<string> {
  const machine = await transaction.query<{ id: string; heard: boolean }>(
    `select host.id, ${machineHeardSql("host")} as heard
       from bakery.job_attempts attempt
       join bakery.jobs job
         on job.organization_id = attempt.organization_id
        and job.id = attempt.job_id
       join bakery.run_steps step
         on step.organization_id = job.organization_id
        and step.id = job.run_step_id
       join bakery.worker_hosts host
         on host.organization_id = attempt.organization_id
        and host.id = attempt.worker_host_id
      where attempt.organization_id = $1 and step.run_id = $2
        and host.archived_at is null
      order by attempt.created_at desc, attempt.id desc
      limit 1`,
    [organizationId, runId],
  );
  const row = machine.rows[0];
  if (!row) refuse("preview_no_machine");
  if (!row.heard) refuse("preview_machine_offline");
  return row.id;
}

export async function startTaskPreview(
  context: ActionContext,
): Promise<PreviewStartView> {
  const { transaction, organizationId, principalId } = requireWorkTransaction(
    context,
  );
  requirePerson(context);
  const task = await readableTask(context, true);
  const running = await liveStartId(
    transaction,
    organizationId,
    task.id,
    "web",
  );
  if (running !== undefined) {
    return await readStart(transaction, organizationId, running);
  }
  if (task.archived_at !== null) refuse("task_archived");
  if (task.repository_id === null) refuse("preview_no_repository");
  if (task.current_run_id === null) refuse("preview_no_run");
  const setting = await readPreviewCommandForStart(
    transaction,
    organizationId,
    task.repository_id,
  );
  if (setting === null) refuse("preview_command_missing");
  const revision = await runHead(
    transaction,
    organizationId,
    task.current_run_id,
  );
  const machineId = await runMachine(
    transaction,
    organizationId,
    task.current_run_id,
  );
  const startId = crypto.randomUUID();
  const jobId = crypto.randomUUID();
  await transaction.query(
    `insert into bakery.jobs (
       id, organization_id, action, input, requirements, status, available_at,
       priority, max_attempts
     ) values ($1, $2, $3, $4::jsonb, $5::jsonb, 'queued', now(), $6, $7)`,
    [
      jobId,
      organizationId,
      PREVIEW_RUN_ACTION,
      JSON.stringify({
        startId,
        repositoryId: task.repository_id,
        revision,
        command: setting.command,
        port: setting.port,
        kind: "web",
        device: null,
      }),
      JSON.stringify({ capabilities: [], workerHostId: machineId }),
      PRIORITY,
      PREVIEW_RUN_MAX_ATTEMPTS,
    ],
  );
  await transaction.query(
    `insert into bakery.preview_starts (
       id, organization_id, task_id, run_id, repository_id, worker_host_id,
       job_id, requested_by, revision, command, port
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      startId,
      organizationId,
      task.id,
      task.current_run_id,
      task.repository_id,
      machineId,
      jobId,
      principalId,
      revision,
      setting.command,
      setting.port,
    ],
  );
  await appendAudit(transaction, {
    organizationId,
    principalId,
    operation: "previews.start",
    resourceType: "preview_start",
    resourceId: startId,
    requestId: context.requestId,
    traceId: context.traceId,
    details: { taskId: task.id, jobId },
  });
  return await readStart(transaction, organizationId, startId);
}

export async function readLatestStart(
  context: ActionContext,
  kind: StartKind,
): Promise<PreviewStartView | null> {
  const { transaction, organizationId } = requireWorkTransaction(context);
  const task = await readableTask(context, false);
  const latest = await transaction.query<{ id: string }>(
    `select id from bakery.preview_starts
      where organization_id = $1 and task_id = $2 and kind = $3
      order by created_at desc, id desc limit 1`,
    [organizationId, task.id, kind],
  );
  const row = latest.rows[0];
  if (!row) return null;
  return await readStart(transaction, organizationId, row.id);
}

export async function readTaskPreview(
  context: ActionContext,
): Promise<PreviewStartView> {
  const latest = await readLatestStart(context, "web");
  if (latest === null) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return latest;
}

export function stopTaskPreview(
  context: ActionContext,
): Promise<PreviewStartView> {
  return stopStart(context, "web");
}

export async function stopStart(
  context: ActionContext,
  kind: StartKind,
): Promise<PreviewStartView> {
  const { transaction, organizationId, principalId } = requireWorkTransaction(
    context,
  );
  requirePerson(context);
  const task = await readableTask(context, true);
  const running = await liveStartId(transaction, organizationId, task.id, kind);
  if (running === undefined) {
    const latest = await readLatestStart(context, kind);
    if (latest === null) {
      throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
    }
    return latest;
  }
  const job = await transaction.query<{ job_id: string }>(
    `select job_id from bakery.preview_starts
      where organization_id = $1 and id = $2`,
    [organizationId, running],
  );
  const jobId = job.rows[0].job_id;
  await transaction.query(
    `select 1 from bakery.jobs where organization_id = $1 and id = $2
      for update`,
    [organizationId, jobId],
  );
  const previews = await transaction.query<{ id: string }>(
    `select id from bakery.previews
      where organization_id = $1 and job_id = $2
        and status in ('starting', 'ready')`,
    [organizationId, jobId],
  );
  for (const preview of previews.rows) {
    await stopPreview(
      transaction,
      organizationId,
      principalId,
      preview.id,
      context.traceId,
    );
  }
  await transaction.query(
    `update bakery.preview_starts
        set status = 'stopped', stop_requested_at = now(), updated_at = now(),
            version = version + 1
      where organization_id = $1 and id = $2`,
    [organizationId, running],
  );
  const cancelledQueued = await transaction.query(
    `update bakery.jobs
        set status = 'canceled', cancel_requested_at = now(),
            current_fence = current_fence + 1, updated_at = now(),
            version = version + 1
      where organization_id = $1 and id = $2 and status = 'queued'
        and not exists (
          select 1 from bakery.job_attempts attempt
           where attempt.organization_id = jobs.organization_id
             and attempt.job_id = jobs.id
             and attempt.status in ('leased', 'running', 'canceling')
        )
      returning id`,
    [organizationId, jobId],
  );
  if (cancelledQueued.rows.length === 0) {
    await cancelLiveAttemptOfJob(transaction, {
      organizationId,
      jobId,
      subjectId: running,
      reason: "preview_stopped",
      keyPrefix: "preview-stop",
    });
  }
  await appendAudit(transaction, {
    organizationId,
    principalId,
    operation: kind === "web" ? "previews.stop_start" : "simulator.stop_start",
    resourceType: "preview_start",
    resourceId: running,
    requestId: context.requestId,
    traceId: context.traceId,
    details: { taskId: task.id, jobId },
  });
  return await readStart(transaction, organizationId, running);
}

export type PreviewProgressInput = Readonly<{
  organizationId: string;
  attemptId: string;
  phase: "starting" | "failed";
  failureCode: PreviewStartFailureCode | null;
  failureDetail: string | null;
  logTail: string;
  port: number | null;
  step?: "boot" | "install" | "open" | null;
  device?: string | null;
}>;

export async function recordPreviewProgress(
  transaction: PgTransactionClient,
  input: PreviewProgressInput,
): Promise<"recorded" | "stopped" | "missing"> {
  const found = await transaction.query<{ id: string; status: string }>(
    `select start.id, start.status
       from bakery.preview_starts start
       join bakery.job_attempts attempt
         on attempt.organization_id = start.organization_id
        and attempt.job_id = start.job_id
      where attempt.organization_id = $1 and attempt.id = $2
      for update of start`,
    [input.organizationId, input.attemptId],
  );
  const row = found.rows[0];
  if (!row) return "missing";
  if (row.status === "stopped") return "stopped";
  if (row.status === "failed") return "recorded";
  const logTail = input.logTail.slice(-LOG_TAIL_CHARACTERS);
  if (input.phase === "failed") {
    await transaction.query(
      `update bakery.preview_starts
          set status = 'failed', failure_code = $3, failure_detail = $4,
              log_tail = $5, port = coalesce($6, port),
              step = coalesce($7, step), device = coalesce($8, device),
              updated_at = now(), version = version + 1
        where organization_id = $1 and id = $2`,
      [
        input.organizationId,
        row.id,
        input.failureCode,
        input.failureDetail,
        logTail,
        input.port,
        input.step ?? null,
        input.device ?? null,
      ],
    );
    return "recorded";
  }
  await transaction.query(
    `update bakery.preview_starts
        set status = case when status = 'queued' then 'starting' else status end,
            log_tail = $3, port = coalesce($4, port),
            step = coalesce($5, step), device = coalesce($6, device),
            updated_at = now(), version = version + 1
      where organization_id = $1 and id = $2`,
    [
      input.organizationId,
      row.id,
      logTail,
      input.port,
      input.step ?? null,
      input.device ?? null,
    ],
  );
  return "recorded";
}
