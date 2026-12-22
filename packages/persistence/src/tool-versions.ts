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

const REPOSITORY_REQUIREMENT_SCAN_LIMIT = 64;

type Queryable = Pick<PgTransactionClient, "query">;

export type RepositoryToolRequirements = Readonly<{
  repository: string;
  config: unknown;
}>;

export type ToolVersionBlocker = Readonly<{
  checkId: string;
  reason: string;
}>;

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

export async function loadRepositoryToolRequirements(
  transaction: Queryable,
  organizationId: string,
): Promise<RepositoryToolRequirements[]> {
  const rows = await transaction.query<{
    repository: string;
    config: unknown;
  }>(
    `select repository.owner || '/' || repository.name as repository,
            profile.config
       from bakery.repositories repository
       join bakery.repository_profiles profile
         on profile.organization_id = repository.organization_id
        and profile.id = repository.active_profile_id
      where repository.organization_id = $1
        and repository.archived_at is null
        and profile.config ? 'toolRequirements'
      order by repository.owner asc, repository.name asc
      limit $2`,
    [organizationId, REPOSITORY_REQUIREMENT_SCAN_LIMIT],
  );
  return rows.rows;
}
