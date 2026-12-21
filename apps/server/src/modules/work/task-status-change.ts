import type { PgTransactionClient } from "../../platform/database.ts";

export type TaskStatusChange = Readonly<{
  organizationId: string;
  taskId: string;
  toStatus: string;
  fromStatus?: string;
  notFromStatuses?: readonly string[];
  guardRunId?: string | null;
  setCurrentRunId?: string;
  startedRunId?: string | null;
}>;

export type TaskStatusChanged = Readonly<{
  version: number;
  fromStatus: string;
}>;

export async function recordColumnVisit(
  transaction: PgTransactionClient,
  visit: Readonly<{
    organizationId: string;
    taskId: string;
    fromStatus: string;
    toStatus: string;
    runId: string | null;
  }>,
): Promise<void> {
  await transaction.query(
    `insert into bakery.task_column_visits (
       organization_id, task_id, from_status, to_status, run_id
     ) values ($1, $2, $3, $4, $5)`,
    [
      visit.organizationId,
      visit.taskId,
      visit.fromStatus,
      visit.toStatus,
      visit.runId,
    ],
  );
}

export async function changeTaskStatus(
  transaction: PgTransactionClient,
  change: TaskStatusChange,
): Promise<TaskStatusChanged | null> {
  const params: unknown[] = [
    change.organizationId,
    change.taskId,
    change.toStatus,
  ];
  const guards: string[] = [];
  let runAssignment = "";
  if (change.setCurrentRunId !== undefined) {
    params.push(change.setCurrentRunId);
    runAssignment = `, current_run_id = $${params.length}`;
  }
  if (change.fromStatus !== undefined) {
    params.push(change.fromStatus);
    guards.push(`and task.status = $${params.length}`);
  }
  if (change.notFromStatuses !== undefined) {
    params.push([...change.notFromStatuses]);
    guards.push(`and not (task.status = any($${params.length}::text[]))`);
  }
  if (change.guardRunId !== undefined) {
    params.push(change.guardRunId);
    guards.push(
      `and task.current_run_id is not distinct from $${params.length}::uuid`,
    );
  }
  const result = await transaction.query<
    { version: number; from_status: string }
  >(
    `with prior as (
       select status from bakery.tasks
        where organization_id = $1 and id = $2
          for update
     ), changed as (
       update bakery.tasks task
          set status = $3${runAssignment},
              updated_at = now(), version = task.version + 1
         from prior
        where task.organization_id = $1 and task.id = $2
          ${guards.join("\n          ")}
        returning task.version
     )
     select changed.version, prior.status as from_status
       from changed, prior`,
    params,
  );
  const row = result.rows[0];
  if (row === undefined) return null;
  await recordColumnVisit(transaction, {
    organizationId: change.organizationId,
    taskId: change.taskId,
    fromStatus: row.from_status,
    toStatus: change.toStatus,
    runId: change.startedRunId ?? null,
  });
  return { version: row.version, fromStatus: row.from_status };
}
