import type { PgDatabase } from "../../apps/server/src/platform/database.ts";

export async function pinTaskToStartBranch(
  database: Pick<PgDatabase, "query">,
  pin: {
    organizationId: string;
    repositoryId: string;
    taskId: string;
    createdBy: string;
    branch: string;
  },
): Promise<string> {
  const profileId = crypto.randomUUID();
  const digest = "d".repeat(64);
  await database.query(
    `insert into bakery.repository_profiles (
       id, organization_id, repository_id, revision, config, digest, created_by, version
     ) values ($1, $2, $3, 1, $4::jsonb, $5, $6, 1)`,
    [
      profileId,
      pin.organizationId,
      pin.repositoryId,
      JSON.stringify({ branches: { base: pin.branch } }),
      digest,
      pin.createdBy,
    ],
  );
  await database.query(
    `update bakery.tasks
        set repository_id = $3, repository_profile_id = $4,
            repository_profile_revision = 1, repository_profile_digest = $5
      where organization_id = $1 and id = $2`,
    [pin.organizationId, pin.taskId, pin.repositoryId, profileId, digest],
  );
  return profileId;
}
