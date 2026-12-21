import { appendDomainEvent } from "@bakery/persistence/event-audit";
import type { PgTransactionClient } from "../../platform/database.ts";
import { wakeSeatWaiters } from "../workflow-adapter/seat-capacity.ts";
import { reconcileCoordinationForTerminalTask } from "./coordination-projection.ts";
import { wakeParentOfEndedChild } from "./child-run-wake.ts";
import { cancelOpenChildRuns } from "./child-run-cancel.ts";
import { changeTaskStatus } from "./task-status-change.ts";

export type EndedRun = Readonly<{
  organizationId: string;
  runId: string;
  taskId: string;
  applicationId: string | null;
  repositoryId: string | null;
  conversationId: string;
  traceId: string;
  runVersion: number;
}>;

export function appendRunUpdated(
  transaction: PgTransactionClient,
  run: EndedRun,
): Promise<string> {
  return appendDomainEvent(transaction, {
    organizationId: run.organizationId,
    applicationId: run.applicationId,
    repositoryId: run.repositoryId,
    taskId: run.taskId,
    conversationId: run.conversationId,
    eventType: "run.updated",
    aggregateId: run.runId,
    aggregateVersion: run.runVersion,
    payload: { runId: run.runId, version: run.runVersion },
    traceId: run.traceId,
  });
}

export async function withdrawRunSignOffs(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<void> {
  await transaction.query(
    `with withdrawn as (
       update bakery.questions
          set status = 'withdrawn', updated_at = now(), version = version + 1
        where organization_id = $1 and run_id = $2
          and subject_type = 'run_step' and status = 'open'
        returning coalesce(step_key, 'human.approval') as step_key
     )
     update bakery.run_waits as wait
        set ended_at = now()
       from withdrawn
      where wait.organization_id = $1 and wait.run_id = $2
        and wait.step_key = withdrawn.step_key and wait.ended_at is null`,
    [organizationId, runId],
  );
}

export async function endTaskWithRun(
  transaction: PgTransactionClient,
  run: EndedRun,
  taskStatus: string,
): Promise<boolean> {
  await appendRunUpdated(transaction, run);
  await withdrawRunSignOffs(transaction, run.organizationId, run.runId);
  await wakeParentOfEndedChild(transaction, {
    organizationId: run.organizationId,
    runId: run.runId,
  });
  await cancelOpenChildRuns(transaction, {
    organizationId: run.organizationId,
    runId: run.runId,
    traceId: run.traceId,
  });
  const task = await changeTaskStatus(transaction, {
    organizationId: run.organizationId,
    taskId: run.taskId,
    toStatus: taskStatus,
    guardRunId: run.runId,
    notFromStatuses: ["completed", "failed", "canceled"],
  });
  if (!task) return false;
  await appendDomainEvent(transaction, {
    organizationId: run.organizationId,
    applicationId: run.applicationId,
    repositoryId: run.repositoryId,
    taskId: run.taskId,
    conversationId: run.conversationId,
    eventType: "tasks.updated",
    aggregateId: run.taskId,
    aggregateVersion: task.version,
    payload: {
      resourceId: run.taskId,
      resourceVersion: task.version,
    },
    traceId: run.traceId,
  });
  await reconcileCoordinationForTerminalTask(transaction, {
    organizationId: run.organizationId,
    taskId: run.taskId,
    traceId: run.traceId,
  });
  await wakeSeatWaiters(transaction, {
    organizationId: run.organizationId,
    runId: run.runId,
  });
  return true;
}
