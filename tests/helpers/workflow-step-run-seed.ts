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

export async function seedAttempt(
  fixture: Fixture,
  organizationId: string,
  runId: string,
): Promise<string> {
  const ids = {
    step: crypto.randomUUID(),
    job: crypto.randomUUID(),
    worker: crypto.randomUUID(),
    host: crypto.randomUUID(),
    attempt: crypto.randomUUID(),
  };
  const db = fixture.pgDatabase;
  await db.query(
    `insert into bakery.run_steps (id, organization_id, run_id, step_key,
       position, iteration, status, input)
     values ($1, $2, $3, 'implement', 1, 0, 'running', '{}')`,
    [ids.step, organizationId, runId],
  );
  await db.query(
    `insert into bakery.jobs (id, organization_id, run_step_id, action, status,
       current_fence)
     values ($1, $2, $3, 'harness.implement', 'running', 1)`,
    [ids.job, organizationId, ids.step],
  );
  await db.query(
    `insert into bakery.principals (id, display_name, principal_type)
     values ($1, 'Run branch worker', 'worker')`,
    [ids.worker],
  );
  await db.query(
    `insert into bakery.worker_hosts (id, organization_id, principal_id,
       principal_type, name, os, architecture, capabilities, slots,
       credential_hash, worker_session_id, worker_session_generation,
       adapter_capabilities)
     values ($1, $2, $3, 'worker', 'Run branch host', 'linux', 'x64', '[]', 1,
       $4, $5, 0, '[]')`,
    [
      ids.host,
      organizationId,
      ids.worker,
      `run-branch-${ids.host}`,
      crypto.randomUUID(),
    ],
  );
  await db.query(
    `insert into bakery.job_attempts (id, organization_id, job_id,
       worker_host_id, worker_session_id, worker_session_generation,
       attempt_no, fence, lease_token_hash, lease_expires_at, status)
     values ($1, $2, $3, $4, $5, 0, 1, 1, $6,
       clock_timestamp() + interval '5 minutes', 'running')`,
    [
      ids.attempt,
      organizationId,
      ids.job,
      ids.host,
      crypto.randomUUID(),
      `lease-${ids.attempt}`,
    ],
  );
  return ids.attempt;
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
  const hosts = await db.query<{ principal_id: string }>(
    `delete from bakery.worker_hosts
      where organization_id = $1 and name = 'Run branch host'
      returning principal_id`,
    [organizationId],
  );
  for (const host of hosts.rows) {
    await db.query("delete from bakery.principals where id = $1", [
      host.principal_id,
    ]);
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
