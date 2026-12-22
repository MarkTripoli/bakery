import { appendAudit } from "@bakery/persistence/event-audit";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";
import { requestRunStart } from "./run-start.ts";
import { appendTaskProjectionEvent } from "./postgres.ts";
import { changeTaskStatus } from "./task-status-change.ts";

export type ReopenableRunEnding = "failed" | "canceled";

type ReopenRunInput = {
  readonly organizationId: string;
  readonly runId: string;
  readonly principalId: string;
  readonly requestId: string;
  readonly traceId: string;
  readonly reason: string;
};

function runNotReopenable(): never {
  throw new StandardError({
    code: "STATE_CONFLICT",
    params: { reason: "run_not_failed" },
  });
}

export function reopenableEnding(
  endings: readonly ReopenableRunEnding[],
  row: { readonly run_status: string; readonly task_status: string },
): ReopenableRunEnding | null {
  return endings.find((ending) =>
    row.run_status === ending && row.task_status === ending
  ) ?? null;
}

export async function reopenFailedRun(
  transaction: PgTransactionClient,
  input: ReopenRunInput,
): Promise<void> {
  await reopenEndedRun(transaction, { ...input, endings: ["failed"] });
}

export async function reopenEndedRun(
  transaction: PgTransactionClient,
  input: ReopenRunInput & {
    readonly endings: readonly ReopenableRunEnding[];
  },
): Promise<void> {
  const { organizationId, runId } = input;
  const found = await transaction.query<
    {
      task_id: string;
      application_id: string | null;
      repository_id: string | null;
      conversation_id: string;
      run_status: string;
      task_status: string;
      coordinated: boolean;
    }
  >(
    `select run.task_id, task.application_id, task.repository_id,
            task.conversation_id,
            run.status as run_status, task.status as task_status,
            exists (
              select 1 from bakery.coordination_lanes lane
               where lane.organization_id = task.organization_id
                 and lane.child_task_id = task.id
            ) as coordinated
       from bakery.workflow_runs run
       join bakery.tasks task
         on task.organization_id = run.organization_id
        and task.id = run.task_id and task.current_run_id = run.id
      where run.organization_id = $1 and run.id = $2`,
    [organizationId, runId],
  );
  const row = found.rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  const ending = reopenableEnding(input.endings, row);
  if (ending === null) runNotReopenable();
  if (row.coordinated) {
    throw new StandardError({
      code: "STATE_CONFLICT",
      params: { reason: "run_in_coordination_plan" },
    });
  }
  const run = await transaction.query<{ version: number }>(
    `update bakery.workflow_runs
        set status = 'queued', finished_at = null, updated_at = now(),
            version = version + 1
      where organization_id = $1 and id = $2 and status = $3
      returning version`,
    [organizationId, runId, ending],
  );
  const runVersion = run.rows[0]?.version;
  if (runVersion === undefined) runNotReopenable();
  const task = await changeTaskStatus(transaction, {
    organizationId,
    taskId: row.task_id,
    toStatus: "queued",
    fromStatus: ending,
    guardRunId: runId,
  });
  const taskVersion = task?.version;
  if (taskVersion === undefined) runNotReopenable();
  const traceId = input.traceId;
  await appendAudit(transaction, {
    organizationId,
    principalId: input.principalId,
    operation: "runs.reopen",
    resourceType: "workflow_run",
    resourceId: runId,
    requestId: input.requestId,
    traceId,
    details: {
      fromStatus: ending,
      status: "queued",
      reason: input.reason,
    },
  });
  await requestRunStart(transaction, {
    organizationId,
    applicationId: row.application_id,
    repositoryId: row.repository_id,
    taskId: row.task_id,
    conversationId: row.conversation_id,
    runId,
    runVersion,
    traceId,
  });
  await appendTaskProjectionEvent(transaction, {
    organizationId,
    eventType: "tasks.updated",
    taskId: row.task_id,
    version: taskVersion,
    applicationId: row.application_id,
    repositoryId: row.repository_id,
    conversationId: row.conversation_id,
    traceId,
  });
}
