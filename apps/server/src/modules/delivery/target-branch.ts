import type { PgTransactionClient } from "@bakery/persistence";
import { StandardError } from "@bakery/contracts/http";

export function pinnedTargetBranchSql(references: {
  organization: string;
  task: string;
  repository: string;
}): string {
  const { organization, task, repository } = references;
  return `coalesce(
    (select pinned.config->'branches'->>'base'
       from bakery.tasks as pinned_task
       join bakery.repository_profiles as pinned
         on pinned.organization_id = pinned_task.organization_id
        and pinned.id = pinned_task.repository_profile_id
      where pinned_task.organization_id = ${organization}
        and pinned_task.id = ${task}
        and pinned.repository_id = ${repository}.id
        and pinned.id is distinct from ${repository}.active_profile_id
        and pinned.config->'branches'->>'base' <> ${repository}.default_branch),
    ${repository}.default_branch)`;
}

export async function targetBranchOf(
  transaction: PgTransactionClient,
  organizationId: string,
  taskId: string,
  repositoryId: string,
): Promise<string> {
  const result = await transaction.query<{ branch: string }>(
    `select ${
      pinnedTargetBranchSql({
        organization: "repository.organization_id",
        task: "$3::uuid",
        repository: "repository",
      })
    } as branch
       from bakery.repositories as repository
      where repository.organization_id = $1::uuid and repository.id = $2::uuid
        and repository.archived_at is null`,
    [organizationId, repositoryId, taskId],
  );
  const branch = result.rows[0]?.branch;
  if (branch === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  return branch;
}
