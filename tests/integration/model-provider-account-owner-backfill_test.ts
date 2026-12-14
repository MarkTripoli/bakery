import process from "node:process";
import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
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
const OWNER_SCHEMA_MIGRATION = "0387_model_provider_account_owner";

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
      migrations.filter(({ version }) => version < OWNER_SCHEMA_MIGRATION),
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

async function seedOrganization(owner: Database, slug: string) {
  const id = crypto.randomUUID();
  await owner`
    insert into bakery.organizations (
      id, name, slug, metadata, created_at, updated_at, version
    ) values (${id}, 'Owner backfill', ${slug}, '{}'::jsonb, now(), now(), 1)`;
  return id;
}

async function seedPerson(
  owner: Database,
  organizationId: string,
  role: "admin" | "developer",
  status: "active" | "inactive",
  joinedAt: string,
) {
  const userId = crypto.randomUUID();
  const principalId = crypto.randomUUID();
  await owner`
    insert into public."user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
    values (${userId}, 'Person', ${`person-${userId}@example.test`}, true, now(), now())`;
  await owner`
    insert into bakery.principals (id, provider_user_id, display_name, principal_type)
    values (${principalId}, ${userId}, 'Person', 'human')`;
  await owner`
    insert into bakery.organization_memberships (
      id, organization_id, principal_id, role, status, joined_at,
      created_at, updated_at, version
    ) values (
      ${crypto.randomUUID()}, ${organizationId}, ${principalId}, ${role},
      ${status}, ${joinedAt}, ${joinedAt}, ${joinedAt}, 1
    )`;
  return principalId;
}

async function seedHost(owner: Database, organizationId: string) {
  const principalId = crypto.randomUUID();
  const hostId = crypto.randomUUID();
  await owner`
    insert into bakery.principals (id, display_name, principal_type)
    values (${principalId}, 'Owner backfill worker', 'worker')`;
  await owner`
    insert into bakery.worker_hosts (
      id, organization_id, principal_id, principal_type, name, os,
      architecture, capabilities, slots, credential_hash
    ) values (
      ${hostId}, ${organizationId}, ${principalId}, 'worker', 'owner-backfill',
      'linux', 'x64', '[]'::jsonb, 1, ${`credential-${hostId}`}
    )`;
  return hostId;
}

async function seedAccount(
  owner: Database,
  organizationId: string,
  provider: string,
  billingRoute: string,
) {
  const id = crypto.randomUUID();
  await owner`
    insert into bakery.model_provider_accounts (
      id, organization_id, provider, billing_identity, identity_hash,
      billing_route, display_identity
    ) values (
      ${id}, ${organizationId}, ${provider}, ${`identity-${id}`}, ${`hash-${id}`},
      ${billingRoute}, 'Legacy account'
    )`;
  return id;
}

async function seedBinding(
  owner: Database,
  values: {
    organizationId: string;
    hostId: string;
    componentKey: string;
    provider: string;
    billingRoute: string;
    authMode: "host_native" | "api_secret";
    accountId: string;
  },
) {
  const id = crypto.randomUUID();
  const apiSecret = values.authMode === "api_secret";
  await owner`
    insert into bakery.worker_provider_bindings (
      id, organization_id, worker_host_id, component_key, provider,
      billing_route, auth_mode, credential_location, secret_id,
      model_provider_account_id
    ) values (
      ${id}, ${values.organizationId}, ${values.hostId}, ${values.componentKey},
      ${values.provider}, ${values.billingRoute}, ${values.authMode},
      ${apiSecret ? "bakery_secret" : "harness_host"},
      ${apiSecret ? crypto.randomUUID() : null}, ${values.accountId}
    )`;
  return id;
}

async function seedCompletedAttempt(
  owner: Database,
  values: {
    organizationId: string;
    hostId: string;
    bindingId: string;
    requester: string;
    accountId: string;
    completedAt: string;
  },
) {
  await owner`
    insert into bakery.worker_provider_auth_attempts (
      organization_id, worker_provider_binding_id, worker_host_id,
      host_generation, requesting_principal_id, flow, state, result,
      expires_at, completed_at
    ) values (
      ${values.organizationId}, ${values.bindingId}, ${values.hostId}, 1,
      ${values.requester}, 'remote_device', 'completed',
      jsonb_build_object('accountId', ${values.accountId}::text),
      ${values.completedAt}, ${values.completedAt}
    )`;
}

async function accountOwnership(owner: Database, ids: readonly string[]) {
  const rows = await owner<
    { id: string; owner: string | null; kind: string | null }[]
  >`
    select id, owner_principal_id as owner, kind
    from bakery.model_provider_accounts
    where id in ${owner(ids)}`;
  return Object.fromEntries(
    rows.map((row) => [row.id, { owner: row.owner, kind: row.kind }]),
  );
}

test("existing provider accounts take the Admin who created them, and a kind from how they sign in", () =>
  withLegacyDatabase(async (owner, migrateRest) => {
    const organizationId = await seedOrganization(owner, "owner-backfill");
    await seedPerson(
      owner,
      organizationId,
      "admin",
      "inactive",
      "2025-12-01T00:00:00Z",
    );
    const firstAdmin = await seedPerson(
      owner,
      organizationId,
      "admin",
      "active",
      "2026-01-01T00:00:00Z",
    );
    const creator = await seedPerson(
      owner,
      organizationId,
      "admin",
      "active",
      "2026-02-01T00:00:00Z",
    );
    const developer = await seedPerson(
      owner,
      organizationId,
      "developer",
      "active",
      "2025-11-01T00:00:00Z",
    );
    const hostId = await seedHost(owner, organizationId);

    const signedIn = await seedAccount(
      owner,
      organizationId,
      "anthropic",
      "subscription",
    );
    const signedInBinding = await seedBinding(owner, {
      organizationId,
      hostId,
      componentKey: "harness.claude",
      provider: "anthropic",
      billingRoute: "subscription",
      authMode: "host_native",
      accountId: signedIn,
    });
    await seedCompletedAttempt(owner, {
      organizationId,
      hostId,
      bindingId: signedInBinding,
      requester: developer,
      accountId: signedIn,
      completedAt: "2026-03-02T00:00:00Z",
    });
    await seedCompletedAttempt(owner, {
      organizationId,
      hostId,
      bindingId: signedInBinding,
      requester: creator,
      accountId: signedIn,
      completedAt: "2026-03-01T00:00:00Z",
    });

    const storedKey = await seedAccount(
      owner,
      organizationId,
      "openai",
      "api_metered",
    );
    await seedBinding(owner, {
      organizationId,
      hostId,
      componentKey: "harness.codex",
      provider: "openai",
      billingRoute: "api_metered",
      authMode: "api_secret",
      accountId: storedKey,
    });

    const unplaced = await seedAccount(
      owner,
      organizationId,
      "anthropic",
      "api_metered",
    );

    await migrateRest();
    const accounts = [signedIn, storedKey, unplaced];
    assertEquals(await accountOwnership(owner, accounts), {
      [signedIn]: { owner: null, kind: null },
      [storedKey]: { owner: null, kind: null },
      [unplaced]: { owner: null, kind: null },
    });

    await migrateData(owner, bakeryDataMigrations, { untilComplete: true });
    assertEquals(await accountOwnership(owner, accounts), {
      [signedIn]: { owner: creator, kind: "subscription" },
      [storedKey]: { owner: firstAdmin, kind: "api_key" },
      [unplaced]: { owner: firstAdmin, kind: "subscription" },
    });

    await migrateData(owner, bakeryDataMigrations, { untilComplete: true });
    assertEquals(
      (await accountOwnership(owner, [signedIn]))[signedIn]?.owner,
      creator,
    );
  }));

test("an account with no creator in an organization with no Admin stops the backfill by name", () =>
  withLegacyDatabase(async (owner, migrateRest) => {
    const organizationId = await seedOrganization(owner, "owner-backfill-none");
    await seedPerson(
      owner,
      organizationId,
      "developer",
      "active",
      "2026-01-01T00:00:00Z",
    );
    const orphan = await seedAccount(
      owner,
      organizationId,
      "anthropic",
      "subscription",
    );
    await migrateRest();
    await assertRejects(
      () => migrateData(owner, bakeryDataMigrations, { untilComplete: true }),
      Error,
      `MODEL_PROVIDER_ACCOUNT_OWNER_UNRESOLVED:${orphan}`,
    );
    assertEquals(await accountOwnership(owner, [orphan]), {
      [orphan]: { owner: null, kind: null },
    });
  }));
