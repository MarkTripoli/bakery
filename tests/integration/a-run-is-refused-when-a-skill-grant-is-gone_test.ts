import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  readTestDatabaseConfig,
  readTestDatabaseResetOptions,
} from "../../packages/config/src/env.ts";
import { resetToMigratedBaseline } from "../helpers/migrated-database.ts";
import {
  closeDatabase,
  closePgDatabase,
  openDatabase,
  openPgDatabase,
  withPgTransaction,
} from "../../apps/server/src/platform/database.ts";
import {
  canonicalJson,
  sha256Hex,
} from "../../apps/server/src/platform/canonical-json.ts";
import { createRunCommand } from "../../apps/server/src/modules/work/run-command.ts";
import { internalContext } from "../../apps/server/src/modules/workflows/automations/start.ts";
import { resolveOrganizationActor } from "../../apps/server/src/modules/auth/adapters/authority-postgres.ts";
import type {
  OrganizationId,
  PrincipalId,
} from "../../packages/contracts/src/contracts.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";

const { databaseUrl } = readTestDatabaseConfig();
const resetOptions = {
  targetUrl: databaseUrl,
  ...readTestDatabaseResetOptions(),
};
const now = new Date("2026-11-23T00:00:00.000Z");

async function digest(value: unknown): Promise<string> {
  return await sha256Hex(canonicalJson(value));
}

test("a run is refused when a step's skill grant is gone", async () => {
  const owner = openPgDatabase(databaseUrl);
  const authDb = openPgDatabase(databaseUrl);
  const sql = openDatabase(databaseUrl);
  try {
    await resetToMigratedBaseline(sql, authDb, resetOptions);

    const organizationId = crypto.randomUUID();
    const userId = crypto.randomUUID();
    const principalId = crypto.randomUUID();
    const applicationId = crypto.randomUUID();
    const workflowId = crypto.randomUUID();
    const workflowVersionId = crypto.randomUUID();
    const personalSkillId = crypto.randomUUID();
    const personalVersionId = crypto.randomUUID();
    const sharedSkillId = crypto.randomUUID();
    const sharedVersionId = crypto.randomUUID();
    const taskId = crypto.randomUUID();
    const conversationId = crypto.randomUUID();
    const versionDigest = `sha256:${"c".repeat(64)}`;

    await sql`
      insert into public."user" (
        id, name, email, "emailVerified", "createdAt", "updatedAt"
      ) values (
        ${userId}, 'Grant Owner', ${`grant-${userId}@example.test`}, true,
        ${now}, ${now}
      )`;
    await sql`
      insert into bakery.principals (
        id, provider_user_id, display_name, principal_type
      ) values (${principalId}, ${userId}, 'Grant Owner', 'human')`;
    await sql`
      insert into bakery.organizations (
        id, name, slug, metadata, created_at, updated_at, version
      ) values (
        ${organizationId}, 'Grant Org', ${`grant-${organizationId}`},
        '{}'::jsonb, ${now}, ${now}, 1
      )`;
    await sql`
      insert into bakery.organization_memberships (
        id, organization_id, principal_id, role, status, joined_at,
        created_at, updated_at, version
      ) values (
        ${crypto.randomUUID()}, ${organizationId}, ${principalId}, 'developer',
        'active', ${now}, ${now}, ${now}, 1
      )`;
    await sql`
      insert into bakery.applications (
        id, organization_id, slug, name, description
      ) values (
        ${applicationId}, ${organizationId}, ${`grant-${applicationId}`},
        'Grant App', ''
      )`;
    const sourceId = crypto.randomUUID();
    await sql`
      insert into bakery.skill_sources (
        id, organization_id, source_type, locator, display_name
      ) values (
        ${sourceId}, ${organizationId}, 'local_bundle',
        ${`local://${sourceId}`}, 'Local source'
      )`;
    await sql`
      insert into bakery.skills (
        id, organization_id, source_id, slug, name, scope, owner_principal_id
      ) values (
        ${personalSkillId}, ${organizationId}, ${sourceId}, 'my-notes',
        'My notes', 'personal', ${principalId}
      )`;
    await sql`
      insert into bakery.skills (
        id, organization_id, source_id, slug, name, scope
      ) values (
        ${sharedSkillId}, ${organizationId}, ${sourceId}, 'team-notes',
        'Team notes', 'organization'
      )`;
    for (
      const [skillId, id] of [
        [personalSkillId, personalVersionId],
        [sharedSkillId, sharedVersionId],
      ] as const
    ) {
      await sql`
        insert into bakery.skill_versions (
          id, organization_id, skill_id, revision, source_revision, digest,
          entry_path, manifest, status, created_by
        ) values (
          ${id}, ${organizationId}, ${skillId}, 1, 'rev-1', ${versionDigest},
          'SKILL.md', '{}'::jsonb, 'published', ${principalId}
        )`;
    }

    const definition = {
      apiVersion: "bakery.dev/v1",
      kind: "workflow",
      name: "grant-admission",
      inputs: { taskId: { type: "uuid", required: true } },
      steps: [{
        id: "flow",
        steps: [{
          id: "write",
          uses: "workflow.noop",
          with: {},
          skills: [personalVersionId, sharedVersionId],
        }],
      }],
    };
    await sql`
      insert into bakery.workflow_definitions (
        id, organization_id, slug, name, enabled, version
      ) values (
        ${workflowId}, ${organizationId}, 'grant-admission', 'Grant admission',
        true, 1
      )`;
    await sql`
      insert into bakery.workflow_versions (
        id, organization_id, workflow_id, revision, source_yaml,
        normalized_spec, digest, status, created_by, version
      ) values (
        ${workflowVersionId}, ${organizationId}, ${workflowId}, 1, '',
        ${sql.json(definition)}, ${await digest(definition)}, 'published',
        ${principalId}, 1
      )`;
    await sql`
      update bakery.workflow_definitions
         set active_version_id = ${workflowVersionId}, updated_at = ${now}
       where organization_id = ${organizationId} and id = ${workflowId}`;
    await sql`
      insert into bakery.conversations (
        id, organization_id, application_id, repository_id, title,
        created_by, created_at, updated_at, version
      ) values (
        ${conversationId}, ${organizationId}, ${applicationId}, null,
        'Grant task', ${principalId}, ${now}, ${now}, 1
      )`;
    await sql`
      insert into bakery.tasks (
        id, organization_id, application_id, repository_id, conversation_id,
        title, description, task_type, status, priority, created_by,
        created_at, updated_at, version
      ) values (
        ${taskId}, ${organizationId}, ${applicationId}, null,
        ${conversationId}, 'Grant task', '', 'feature', 'draft', 50,
        ${principalId}, ${now}, ${now}, 1
      )`;

    const setTaskStatus = async (status: string) => {
      await sql`
        update bakery.tasks
           set status = ${status}, current_run_id = null, updated_at = ${now},
               version = version + 1
         where organization_id = ${organizationId} and id = ${taskId}`;
    };
    const startRun = async (key: string) =>
      await withPgTransaction(owner, async (transaction) => {
        const actor = await resolveOrganizationActor(
          transaction,
          principalId as PrincipalId,
          organizationId as OrganizationId,
        );
        return await createRunCommand(
          internalContext(
            transaction,
            actor,
            { requestId: crypto.randomUUID(), traceId: crypto.randomUUID() },
            { id: taskId },
            {
              operation: "runs.create",
              idempotencyKey: key,
              target: `/v1/tasks/${taskId}/runs`,
            },
          ),
          {
            workflowVersionId,
            executionMode: "cloud_only",
            budgetLimitUsd: "0.005000",
            inputs: { taskId },
          },
        );
      });
    const runCount = async (): Promise<number> => {
      const result = await owner.query<{ n: number }>(
        `select count(*)::int as n from bakery.workflow_runs
          where organization_id = $1`,
        [organizationId],
      );
      return result.rows[0].n;
    };

    const unconfirmed = await startRun("grant-unconfirmed").then(
      () => null,
      (error: unknown) => error,
    );
    assert(
      unconfirmed instanceof StandardError,
      `a run started with no grant: ${unconfirmed}`,
    );
    assertEquals(unconfirmed.code, "STATE_CONFLICT");
    assertEquals(unconfirmed.params?.reason, "step_skill_stopped");
    assertEquals(unconfirmed.params?.step, "/steps/0/steps/0");
    assertEquals(unconfirmed.params?.skillVersionId, personalVersionId);
    assertEquals(await runCount(), 0, "a refused run left a row behind");

    await sql`
      insert into bakery.skill_use_grants (
        id, organization_id, workflow_id, step_path, skill_id,
        skill_version_id, granted_by, revision, revision_digest
      ) values (
        ${crypto.randomUUID()}, ${organizationId}, ${workflowId},
        '/steps/0/steps/0', ${personalSkillId}, ${personalVersionId},
        ${principalId}, 1, ${versionDigest}
      )`;
    const admitted = await startRun("grant-confirmed") as { status: string };
    assertEquals(admitted.status, "queued");
    assertEquals(await runCount(), 1);
    const frozen = await owner.query<{ pins: unknown }>(
      `select snapshot->'stepSkills' as pins from bakery.workflow_runs
        where organization_id = $1`,
      [organizationId],
    );
    assertEquals(frozen.rows[0].pins, {
      "flow.write": [
        { versionId: personalVersionId, digest: versionDigest },
        { versionId: sharedVersionId, digest: versionDigest },
      ].sort((left, right) => left.versionId < right.versionId ? -1 : 1),
    });
    await setTaskStatus("draft");

    await sql`
      update bakery.skills set enabled = false
       where organization_id = ${organizationId} and id = ${sharedSkillId}`;
    const disabled = await startRun("skill-disabled").then(
      () => null,
      (error: unknown) => error,
    );
    assert(
      disabled instanceof StandardError,
      `a run started with a disabled skill: ${disabled}`,
    );
    assertEquals(disabled.params?.reason, "step_skill_unavailable");
    assertEquals(disabled.params?.step, "flow.write");
    assertEquals(await runCount(), 1, "a refused run left a row behind");
    await sql`
      update bakery.skills set enabled = true
       where organization_id = ${organizationId} and id = ${sharedSkillId}`;

    await sql`
      delete from bakery.skill_use_grants
       where organization_id = ${organizationId} and workflow_id = ${workflowId}`;
    const stopped = await startRun("grant-stopped").then(
      () => null,
      (error: unknown) => error,
    );
    assert(
      stopped instanceof StandardError,
      `a run started after the grant was stopped: ${stopped}`,
    );
    assertEquals(stopped.code, "STATE_CONFLICT");
    assertEquals(stopped.params?.reason, "step_skill_stopped");
    assertEquals(await runCount(), 1, "a refused run left a row behind");
  } finally {
    try {
      await resetToMigratedBaseline(sql, authDb, resetOptions);
    } finally {
      await closeDatabase(sql);
      await closePgDatabase(authDb);
      await closePgDatabase(owner);
    }
  }
});
