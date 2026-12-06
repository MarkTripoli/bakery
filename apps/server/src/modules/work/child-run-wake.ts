import { appendDomainEvent } from "@bakery/persistence/event-audit";
import type { PgTransactionClient } from "../../platform/database.ts";

export async function wakeParentOfEndedChild(
  transaction: PgTransactionClient,
  input: Readonly<{ organizationId: string; runId: string }>,
): Promise<boolean> {
  const parent = await transaction.query<{
    parentRunId: string;
    version: number;
    taskId: string;
    applicationId: string | null;
    repositoryId: string | null;
    conversationId: string | null;
    traceId: string | null;
  }>(
    `select parent.id as "parentRunId", parent.version,
            parent.task_id as "taskId", task.application_id as "applicationId",
            task.repository_id as "repositoryId",
            task.conversation_id as "conversationId",
            (select event.trace_id from bakery.domain_events event
              where event.organization_id = parent.organization_id
                and event.aggregate_id = parent.id
                and event.event_type = 'run.requested'
              order by event.organization_sequence asc limit 1) as "traceId"
       from bakery.workflow_runs child
       join bakery.run_steps step
         on step.organization_id = child.organization_id
        and step.id = child.parent_step_id
       join bakery.workflow_runs parent
         on parent.organization_id = step.organization_id
        and parent.id = step.run_id
       join bakery.tasks task
         on task.organization_id = parent.organization_id
        and task.id = parent.task_id
      where child.organization_id = $1 and child.id = $2
        and step.status = 'waiting'
        and parent.status in ('queued', 'running')
        for update of parent`,
    [input.organizationId, input.runId],
  );
  const row = parent.rows[0];
  if (row === undefined) return false;
  const nextVersion = row.version + 1;
  await appendDomainEvent(transaction, {
    organizationId: input.organizationId,
    applicationId: row.applicationId,
    repositoryId: row.repositoryId,
    taskId: row.taskId,
    conversationId: row.conversationId,
    eventType: "run.requested",
    aggregateId: row.parentRunId,
    aggregateVersion: nextVersion,
    payload: { runId: row.parentRunId },
    traceId: row.traceId ?? crypto.randomUUID().replaceAll("-", ""),
    outboxDeliveryKey: `run:${row.parentRunId}:child:${input.runId}`,
  });
  const bumped = await transaction.query<{ version: number }>(
    `update bakery.workflow_runs
        set updated_at = clock_timestamp(), version = version + 1
      where organization_id = $1 and id = $2
      returning version`,
    [input.organizationId, row.parentRunId],
  );
  if (bumped.rows[0]?.version !== nextVersion) {
    throw new Error("WORKFLOW_CHILD_RUN_WAKE_CONFLICT");
  }
  return true;
}
