import type { PgTransactionClient } from "@bakery/persistence";
import type { OrganizationActor } from "../auth/application/authority.ts";
import { readableTaskClause } from "./run-activity.ts";

export type TaskTargetSource = Readonly<{
  sourceTaskId: string | null;
  sourceTaskTitle: string | null;
}>;

export type TaskTargetWriter = Readonly<{
  agent_write: true;
  agent_name: string | null;
  session_id: string | null;
  attempt_id: string | null;
}>;

type SourceRow = Readonly<{
  version_id: string;
  task_id: string;
  title: string;
  task_readable: boolean;
  session_id: string | null;
  attempt_id: string | null;
  agent_name: string | null;
}>;

function writerOf(row: SourceRow | undefined): TaskTargetWriter | null {
  if (!row?.session_id) return null;
  return {
    agent_write: true,
    agent_name: row.agent_name,
    session_id: row.task_readable ? row.session_id : null,
    attempt_id: row.task_readable ? row.attempt_id : null,
  };
}

function sourceTaskOf(row: SourceRow | undefined): TaskTargetSource {
  if (!row?.task_readable) {
    return { sourceTaskId: null, sourceTaskTitle: null };
  }
  return { sourceTaskId: row.task_id, sourceTaskTitle: row.title };
}

export async function taskTargetSources(
  transaction: Pick<PgTransactionClient, "query">,
  actor: OrganizationActor,
  organizationId: string,
  versionIds: readonly string[],
): Promise<
  (versionId: string) => Readonly<{
    source: TaskTargetSource;
    writer: TaskTargetWriter | null;
  }>
> {
  const reach = readableTaskClause(actor, 3);
  const found = await transaction.query<SourceRow>(
    `select target.saved_version_id as version_id, task.id as task_id,
            task.title, result.agent_session_id as session_id,
            result.attempt_id, definition.name as agent_name,
            coalesce((${reach.sql}), false) as task_readable
       from bakery.task_targets target
       join bakery.tasks task
         on task.organization_id = target.organization_id
        and task.id = target.task_id
       left join bakery.artifact_versions result
         on result.organization_id = target.organization_id
        and result.id = target.result_version_id
       left join bakery.agent_sessions session
         on session.organization_id = result.organization_id
        and session.id = result.agent_session_id
       left join bakery.agent_versions version
         on version.organization_id = session.organization_id
        and version.id = session.agent_version_id
       left join bakery.agent_definitions definition
         on definition.organization_id = version.organization_id
        and definition.id = version.agent_id
      where target.organization_id = $1
        and target.saved_version_id = any($2::uuid[])`,
    [organizationId, versionIds, ...reach.values],
  );
  const byVersion = new Map(found.rows.map((row) => [row.version_id, row]));
  return (versionId) => {
    const row = byVersion.get(versionId);
    return { source: sourceTaskOf(row), writer: writerOf(row) };
  };
}
