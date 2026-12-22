import {
  configToolRequirements,
  profileToolRequirements,
  type ReportedToolVersion,
  toolVersionShortfallMessage,
  toolVersionShortfalls,
  type ToolVersionShortfall,
} from "@bakery/contracts/repository-profile-config";
import type { PgTransactionClient } from "./postgres.ts";

export const TOOL_VERSION_CHECK_PREFIX = "tool_version:";

export const REPOSITORY_REQUIREMENT_PAGE_SIZE = 64;

type Queryable = Pick<PgTransactionClient, "query">;

export type RepositoryToolRequirements = Readonly<{
  repository: string;
  config: unknown;
}>;

export type ToolVersionBlocker = Readonly<{
  checkId: string;
  reason: string;
}>;

type RepositoryRequirementRow = {
  owner: string;
  name: string;
  config: unknown;
};

export async function loadReportedToolVersions(
  transaction: Queryable,
  workerHostId: string,
): Promise<ReportedToolVersion[]> {
  const rows = await transaction.query<{
    component_key: string;
    actual_version: string;
  }>(
    `select component_key, actual_version
       from bakery.worker_components
      where worker_host_id = $1 and kind = 'toolchain'
      order by component_key asc`,
    [workerHostId],
  );
  return rows.rows.map((row) => ({
    tool: row.component_key,
    version: row.actual_version,
  }));
}

export function jobToolShortfalls(
  jobInput: unknown,
  reported: readonly ReportedToolVersion[],
): ToolVersionShortfall[] {
  if (
    jobInput === null || typeof jobInput !== "object" || Array.isArray(jobInput)
  ) {
    return [];
  }
  return toolVersionShortfalls(
    profileToolRequirements(
      (jobInput as { repositoryProfile?: unknown }).repositoryProfile,
    ),
    reported,
  );
}

export function toolVersionBlockers(
  repositories: readonly RepositoryToolRequirements[],
  reported: readonly ReportedToolVersion[],
): ToolVersionBlocker[] {
  return repositories.flatMap(({ repository, config }) =>
    toolVersionShortfalls(configToolRequirements(config), reported).map((
      shortfall,
    ) => ({
      checkId: `${TOOL_VERSION_CHECK_PREFIX}${shortfall.tool}:${repository}`,
      reason: toolVersionShortfallMessage(repository, shortfall),
    }))
  );
}

async function repositoryRequirementPage(
  transaction: Queryable,
  organizationId: string,
  after: RepositoryRequirementRow | null,
): Promise<RepositoryRequirementRow[]> {
  const rows = await transaction.query<RepositoryRequirementRow>(
    `select repository.owner, repository.name, profile.config
       from bakery.repositories repository
       join bakery.repository_profiles profile
         on profile.organization_id = repository.organization_id
        and profile.id = repository.active_profile_id
      where repository.organization_id = $1
        and repository.archived_at is null
        and profile.config ? 'toolRequirements'
        and ($2::text is null
             or (repository.owner, repository.name) > ($2::text, $3::text))
      order by repository.owner asc, repository.name asc
      limit $4`,
    [
      organizationId,
      after?.owner ?? null,
      after?.name ?? null,
      REPOSITORY_REQUIREMENT_PAGE_SIZE,
    ],
  );
  return rows.rows;
}

export async function loadRepositoryToolRequirements(
  transaction: Queryable,
  organizationId: string,
): Promise<RepositoryToolRequirements[]> {
  const repositories: RepositoryToolRequirements[] = [];
  let after: RepositoryRequirementRow | null = null;
  for (;;) {
    const page = await repositoryRequirementPage(
      transaction,
      organizationId,
      after,
    );
    for (const row of page) {
      repositories.push({
        repository: `${row.owner}/${row.name}`,
        config: row.config,
      });
    }
    if (page.length < REPOSITORY_REQUIREMENT_PAGE_SIZE) return repositories;
    after = page[page.length - 1] ?? null;
  }
}
