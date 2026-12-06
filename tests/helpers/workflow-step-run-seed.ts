import type { openGitHubAppFixture } from "./github-app-registration.ts";
import type { seedTaskAndRepository } from "./github-intake/seed.ts";

export type Fixture = Awaited<ReturnType<typeof openGitHubAppFixture>>;
export type Seed = Awaited<ReturnType<typeof seedTaskAndRepository>>;

export async function seedRun(fixture: Fixture, seed: Seed): Promise<string> {
  const ids = {
    workflow: crypto.randomUUID(),
    version: crypto.randomUUID(),
    run: crypto.randomUUID(),
  };
  const db = fixture.pgDatabase;
  await db.query(
    `insert into bakery.workflow_definitions (id, organization_id, slug, name)
     values ($1, $2, $3, 'Open a pull request')`,
    [ids.workflow, seed.organizationId, `open-pr-${ids.workflow}`],
  );
  await db.query(
    `insert into bakery.workflow_versions (id, organization_id, workflow_id,
       revision, source_yaml, normalized_spec, digest, status, created_by)
     values ($1, $2, $3, 1, 'name: open-pr', '{"name":"open-pr"}', $4,
       'published', $5)`,
    [
      ids.version,
      seed.organizationId,
      ids.workflow,
      `open-pr-${ids.version}`,
      fixture.adminId,
    ],
  );
  const profileId = crypto.randomUUID();
  const digest = "a".repeat(64);
  await db.query(
    `insert into bakery.repository_profiles (
       id, organization_id, application_id, repository_id, revision, config,
       digest, created_by)
     select $1, repository.organization_id, repository.application_id,
            repository.id, 1, '{}'::jsonb, $2, $3
       from bakery.repositories as repository
      where repository.organization_id = $4 and repository.id = $5`,
    [
      profileId,
      digest,
      fixture.adminId,
      seed.organizationId,
      seed.repositoryId,
    ],
  );
  await db.query(
    `insert into bakery.workflow_runs (id, organization_id, task_id,
       workflow_version_id, requested_by, status, snapshot, budget_limit_usd,
       application_id, repository_id, repository_profile_id,
       repository_profile_revision, repository_profile_digest)
     select $1, task.organization_id, task.id, $2, $3, 'running',
            '{"name":"open-pr"}', 0, task.application_id, $4, $7, 1, $8
       from bakery.tasks as task
      where task.organization_id = $5 and task.id = $6`,
    [
      ids.run,
      ids.version,
      fixture.adminId,
      seed.repositoryId,
      seed.organizationId,
      seed.taskId,
      profileId,
      digest,
    ],
  );
  return ids.run;
}

export async function seedViewer(
  fixture: Fixture,
  organizationId: string,
): Promise<string> {
  const principalId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into public."user" (id, name, email, "emailVerified", "createdAt",
       "updatedAt")
     values ($1, 'Viewer', $2, true, now(), now())`,
    [userId, `viewer-${userId}@example.test`],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.principals (id, provider_user_id, display_name,
       principal_type)
     values ($1, $2, 'Viewer', 'human')`,
    [principalId, userId],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.organization_memberships (id, organization_id,
       principal_id, role, status, joined_at, created_at, updated_at, version)
     values ($1, $2, $3, 'viewer', 'active', now(), now(), now(), 1)`,
    [crypto.randomUUID(), organizationId, principalId],
  );
  return principalId;
}

export async function removeRunSeed(
  fixture: Fixture,
  organizationId: string,
): Promise<void> {
  const db = fixture.pgDatabase;
  for (
    const table of [
      "pull_requests",
      "artifact_versions",
      "artifacts",
      "workflow_runs",
      "workflow_versions",
      "workflow_definitions",
    ]
  ) {
    await db.query(
      `delete from bakery.${table} where organization_id = $1`,
      [organizationId],
    );
  }
  await db.query(
    "update bakery.repositories set active_profile_id = null where organization_id = $1",
    [organizationId],
  );
  await db.query(
    "delete from bakery.repository_profiles where organization_id = $1",
    [organizationId],
  );
  const viewers = await db.query<
    { principal_id: string; provider_user_id: string }
  >(
    `delete from bakery.organization_memberships membership
      using bakery.principals principal
      where membership.organization_id = $1 and membership.role = 'viewer'
        and principal.id = membership.principal_id
      returning membership.principal_id, principal.provider_user_id`,
    [organizationId],
  );
  for (const viewer of viewers.rows) {
    await db.query("delete from bakery.principals where id = $1", [
      viewer.principal_id,
    ]);
    await db.query('delete from public."user" where id = $1', [
      viewer.provider_user_id,
    ]);
  }
}
