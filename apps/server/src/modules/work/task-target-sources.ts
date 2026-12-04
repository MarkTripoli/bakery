import type { PgTransactionClient } from "@bakery/persistence";
import type { OrganizationActor } from "../auth/application/authority.ts";
import { readableTaskClause } from "./run-activity.ts";

export type TaskTargetSource = Readonly<{
  sourceTaskId: string | null;
  sourceTaskTitle: string | null;
}>;

export async function taskTargetSources(
  transaction: Pick<PgTransactionClient, "query">,
  actor: OrganizationActor,
  organizationId: string,
  versionIds: readonly string[],
): Promise<(versionId: string) => TaskTargetSource> {
  const reach = readableTaskClause(actor, 3);
  const found = await transaction.query<
    { version_id: string; task_id: string; title: string }
  >(
    `select target.saved_version_id as version_id, task.id as task_id,
            task.title
       from bakery.task_targets target
       join bakery.tasks task
         on task.organization_id = target.organization_id
        and task.id = target.task_id
      where target.organization_id = $1
        and target.saved_version_id = any($2::uuid[]) and ${reach.sql}`,
    [organizationId, versionIds, ...reach.values],
  );
  const byVersion = new Map(found.rows.map((row) => [row.version_id, row]));
  return (versionId) => {
    const source = byVersion.get(versionId);
    return {
      sourceTaskId: source?.task_id ?? null,
      sourceTaskTitle: source?.title ?? null,
    };
  };
}
