import process from "node:process";
import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { bakeryDataMigrations } from "../../apps/server/src/data-migrations.ts";
import { BAKERY_MIGRATION_SOURCES } from "../../apps/server/src/migration-sources.ts";
import {
  closeDatabase,
  closePgDatabase,
  type Database,
  openDatabase,
  openPgDatabase,
} from "../../apps/server/src/platform/database.ts";
import { migrateData } from "../../apps/server/src/platform/data-migrate.ts";
import {
  loadMigrations,
  migrate,
  migrateProvider,
  resetTestDatabase,
} from "../../apps/server/src/platform/migrate.ts";
import { betterAuthMigrationSource } from "../../apps/server/src/modules/auth/migrations.ts";
import {
  readTestDatabaseConfig,
  readTestDatabaseResetOptions,
} from "../../packages/config/src/env.ts";

const { databaseUrl } = readTestDatabaseConfig(process.env, {
  requireAdmin: true,
});
const SUBSCRIPTION_ADMIN_MIGRATION = "0409_event_subscription_admin";

async function withLegacyDatabase(
  work: (owner: Database, migrateRest: () => Promise<void>) => Promise<void>,
) {
  const owner = openDatabase(databaseUrl);
  const provider = openPgDatabase(databaseUrl);
  try {
    await resetTestDatabase(owner, {
      targetUrl: databaseUrl,
      ...readTestDatabaseResetOptions(),
    });
    await migrateProvider(
      provider,
      await loadMigrations(betterAuthMigrationSource),
    );
    const migrations = (await Promise.all(
      BAKERY_MIGRATION_SOURCES.map((source) => loadMigrations(source)),
    )).flat();
    await migrate(
      owner,
      migrations.filter(({ version }) =>
        version < SUBSCRIPTION_ADMIN_MIGRATION
      ),
    );
    await work(owner, () => migrate(owner, migrations));
  } finally {
    await resetTestDatabase(owner, {
      targetUrl: databaseUrl,
      ...readTestDatabaseResetOptions(),
    });
    await closePgDatabase(provider);
    await closeDatabase(owner);
  }
}

async function seedLegacySubscription(owner: Database) {
  const ids = {
    organization: crypto.randomUUID(),
    creator: crypto.randomUUID(),
    secret: crypto.randomUUID(),
    registration: crypto.randomUUID(),
    installation: crypto.randomUUID(),
    connection: crypto.randomUUID(),
    resource: crypto.randomUUID(),
    destination: crypto.randomUUID(),
    subscription: crypto.randomUUID(),
  };
  await owner`
    insert into bakery.organizations (id, name, slug, created_at, updated_at)
    values (${ids.organization}, 'Backfill', 'subscription-backfill', now(), now())`;
  await owner`
    insert into bakery.principals (id, display_name, principal_type)
    values (${ids.creator}, 'Connection creator', 'service')`;
  await owner`
    insert into bakery.secrets (id, organization_id, name)
    values (${ids.secret}, ${ids.organization}, 'Receiver secret')`;
  await owner`
    insert into bakery.integration_app_registrations (
      id, provider, external_app_id, slug, name, client_id, owner_login,
      owner_id, owner_type, html_url, permissions, events, client_secret_id,
      private_key_secret_id, status, registered_by, created_at, updated_at, version
    ) values (
      ${ids.registration}, 'github', '1', 'backfill', 'Backfill', 'Iv1.backfill',
      'backfill', '1', 'User', 'https://github.com/apps/backfill', '{}', '{}',
      ${ids.secret}, ${ids.secret}, 'active', ${ids.creator}, now(), now(), 1
    )`;
  await owner`
    insert into bakery.integration_installations (
      id, provider, registration_id, external_authorization_id,
      external_account_id, account_login, account_type, repository_selection,
      granted_permissions, status, created_at, updated_at, version
    ) values (${ids.installation}, 'github', ${ids.registration}, 'auth-1',
      'auth-1', 'backfill', 'User', 'all', '[]', 'active', now(), now(), 1)`;
  await owner`
    insert into bakery.integration_connections (
      id, organization_id, provider, installation_id, external_authorization_id,
      external_account_id, label, adapter_version, granted_permissions, status,
      health, created_by, created_at, updated_at, version
    ) values (${ids.connection}, ${ids.organization}, 'github',
      ${ids.installation}, 'auth-1', 'auth-1', 'Backfill', '1', '[]', 'active',
      'healthy', ${ids.creator}, now(), now(), 1)`;
  await owner`
    insert into bakery.integration_resources (
      id, organization_id, connection_id, installation_id, kind, external_id,
      display_name, last_discovery_generation, created_at, updated_at, version
    ) values (${ids.resource}, ${ids.organization}, ${ids.connection},
      ${ids.installation}, 'repository', 'repo-1', 'repo', 1, now(), now(), 1)`;
  await owner`
    insert into bakery.integration_destinations (
      id, organization_id, connection_id, installation_id, kind, origin, path,
      secret_version_id, recovery_identity, status, health,
      acknowledgement_state, created_at, updated_at, version
    ) values (${ids.destination}, ${ids.organization}, ${ids.connection},
      ${ids.installation}, 'https', 'https://receiver.example.com', '/hooks',
      ${ids.secret}, 'recovery-1', 'active', 'healthy', 'pending', now(),
      now(), 1)`;
  await owner`
    insert into bakery.integration_event_subscriptions (
      id, organization_id, connection_id, installation_id, destination_id,
      source_resource_id, event_kinds, authorization_revision, status,
      created_at, updated_at, version
    ) values (${ids.subscription}, ${ids.organization}, ${ids.connection},
      ${ids.installation}, ${ids.destination}, ${ids.resource},
      '{issue.opened}', 1, 'active', now(), now(), 1)`;
  return ids;
}

test("an existing subscription keeps its source and names its creator as sender", () =>
  withLegacyDatabase(async (owner, migrateRest) => {
    const ids = await seedLegacySubscription(owner);
    await migrateRest();
    await migrateData(owner, bakeryDataMigrations, { untilComplete: true });
    await migrateData(owner, bakeryDataMigrations, { untilComplete: true });

    const sources = await owner<{ source_resource_id: string }[]>`
      select source_resource_id from bakery.integration_event_subscription_sources
       where subscription_id = ${ids.subscription}`;
    assertEquals(sources.map((row) => row.source_resource_id), [ids.resource]);
    const [row] = await owner<
      {
        projection_id: string;
        action_id: string;
        action_version: number;
        sender_principal_id: string;
      }[]
    >`
      select projection_id, action_id, action_version, sender_principal_id
        from bakery.integration_event_subscriptions
       where id = ${ids.subscription}`;
    assertEquals(row, {
      projection_id: "default",
      action_id: "webhooks.event.deliver",
      action_version: 1,
      sender_principal_id: ids.creator,
    });
  }));
