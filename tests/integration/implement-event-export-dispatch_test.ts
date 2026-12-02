import { assert, assertEquals } from "@std/assert";
import { openPgDatabase } from "../../apps/server/src/platform/database.ts";
import { openAuthFixture } from "../helpers/auth.ts";
import type { AuthoritySnapshot } from "../../apps/server/src/modules/catalog/integration-gate.ts";
import {
  deliveryIdentity,
  type DeliveryLedger,
  type DeliveryOutcome,
  type DeliveryTransport,
  dispatchEventExport,
} from "../../apps/server/src/modules/integrations/event-export-dispatch.ts";
import type {
  ExportDestination,
  ExportSubscription,
} from "../../apps/server/src/modules/integrations/event-export-authorization.ts";
import {
  exportPendingIntakeEvents,
  exportSourceEvent,
  retryDueUncertainAttempts,
} from "../../apps/server/src/modules/integrations/event-export-worker.ts";

/**
 * Slice 3 of issue #21, AC2, proved at the seam that matters.
 *
 * A predicate with no caller proves nothing about AC2, which is a statement
 * about what reaches the wire and the ledger. So these tests drive the real
 * dispatch path against a real database and a recording transport, and assert
 * the two things a refusal must leave behind: no delivery row, and no outbound
 * request.
 *
 * The authorized baseline runs alongside every refusal, in the same test file,
 * so "nothing was sent" cannot be satisfied by a path that never sends at all.
 */

/**
 * Applies migrations before any test touches the database.
 *
 * This used to depend on whatever ran first: on a fresh database the suite failed
 * with "relation bakery.integration_deliveries does not exist", which means a
 * file that passes only because another file migrated first is not evidence. QA
 * found it by running the file alone on an empty PG16.
 *
 * `openAuthFixture` already applies every module's migrations plus data
 * migrations, so this reuses that path instead of a second one, and closes the
 * fixture immediately - only the schema is wanted here, not an app instance.
 */
let migrated: Promise<void> | undefined;
function ensureMigrated(): Promise<void> {
  migrated ??= (async () => {
    const fixture = await openAuthFixture();
    await fixture.close();
  })().catch((error) => {
    migrated = undefined;
    throw error;
  });
  return migrated;
}

function required(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`${name}_REQUIRED`);
  return value;
}

type Db = ReturnType<typeof openPgDatabase>;

async function q<T = Record<string, unknown>>(
  db: Db,
  text: string,
  values: readonly unknown[] = [],
): Promise<T[]> {
  const result = await db.query(text, values as unknown[]);
  return result.rows as T[];
}

const adminUrl = required("BAKERY_ADMIN_DATABASE_URL");
const appUrl = required("BAKERY_APP_DATABASE_URL");

const organizationId = crypto.randomUUID();
const principalId = crypto.randomUUID();
const secretId = crypto.randomUUID();
const registrationId = crypto.randomUUID();
const installationId = crypto.randomUUID();
const connectionId = crypto.randomUUID();
const resourceId = crypto.randomUUID();
const destinationId = crypto.randomUUID();
const subscriptionId = crypto.randomUUID();

const now = (): Date => new Date("2026-01-01T00:00:00Z");

const subscription: ExportSubscription & { id: string } = {
  id: subscriptionId,
  status: "active",
  revokedAt: null,
  eventKinds: ["issue.opened"],
};

const destination: ExportDestination & {
  id: string;
  origin: string;
  path: string;
} = {
  id: destinationId,
  status: "active",
  tombstonedAt: null,
  origin: "https://receiver.example.test",
  path: "/events",
};

function snapshot(
  overrides: {
    scopes?: readonly string[];
    selected?: boolean;
    available?: boolean;
    connectionState?: "active" | "reconnect_required" | "disabled";
  } = {},
): AuthoritySnapshot {
  return {
    organizationId,
    actor: { principalId, subjectType: "principal", active: true },
    install: {
      id: "install-1",
      providerId: "github",
      manifestDigest: "digest-1",
      enabled: true,
      approvedScopes: overrides.scopes ?? ["events:subscribe"],
    },
    connection: {
      id: connectionId,
      installId: "install-1",
      state: overrides.connectionState ?? "active",
      providerPermissions: {},
    },
    resource: {
      id: resourceId,
      kind: "repository",
      selected: overrides.selected ?? true,
      available: overrides.available ?? true,
      binding: {},
      repositoryId: "1",
    },
    grants: [],
    policyRevision: 1,
  } as unknown as AuthoritySnapshot;
}

/** Records every attempt to write a delivery row, so a refusal is observable. */
function recordingLedger(db: Db): DeliveryLedger & { records: number } {
  const state = { records: 0 };
  return {
    get records() {
      return state.records;
    },
    async record(input) {
      state.records += 1;
      const id = crypto.randomUUID();
      const status = input.attempt === 1 ? "prepared" : "prepared";
      await q(
        db,
        `insert into bakery.integration_deliveries (
           id, organization_id, subscription_id, destination_id, source_event_id,
           event_kind, attempt, delivery_identity, payload_digest, status,
           acknowledgement_state, created_at, updated_at, version
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending', now(), now(), 1)`,
        [
          id,
          input.organizationId,
          input.subscriptionId,
          input.destinationId,
          input.sourceEventId,
          input.eventKind,
          input.attempt,
          input.deliveryIdentity,
          input.payloadDigest,
          status,
        ],
      );
      return { deliveryId: id };
    },
    async settle(input) {
      await q(
        db,
        `update bakery.integration_deliveries
           set status = $2, acknowledgement_state = $3, response_status = $4,
               outcome_code = $5, not_before = $6, updated_at = now(), version = version + 1
         where id = $1`,
        [
          input.deliveryId,
          input.status,
          input.acknowledgementState,
          input.responseStatus,
          input.outcomeCode,
          input.notBefore,
        ],
      );
    },
  };
}

/** Records every outbound request, so a refusal is observable on the wire too. */
function recordingTransport(
  outcome: DeliveryOutcome = { kind: "acknowledged", status: 202 },
): DeliveryTransport & { sent: number; addresses: readonly string[] } {
  const state = { sent: 0, addresses: [] as readonly string[] };
  return {
    get sent() {
      return state.sent;
    },
    get addresses() {
      return state.addresses;
    },
    send(input) {
      state.sent += 1;
      state.addresses = input.addresses;
      return Promise.resolve(outcome);
    },
  };
}

async function grantSender(admin: Db, destination: string): Promise<void> {
  await q(
    admin,
    `insert into bakery.integration_resources (
       id, organization_id, connection_id, installation_id, kind, external_id,
       display_name, last_discovery_generation, created_at, updated_at, version
     ) values ($1::uuid, $2, $3, $4, 'webhook_endpoint', $1::text, 'receiver', 0,
       now(), now(), 1)`,
    [destination, organizationId, connectionId, installationId],
  );
  await q(
    admin,
    `insert into bakery.integration_grants (
       id, organization_id, connection_id, subject_type, subject_principal_id,
       direction, capability, action_version, resource_id, granted_by
     ) values ($1, $2, $3, 'principal', $4, 'out_of_bakery',
       'webhooks.event.deliver', 1, $5, $4)`,
    [
      crypto.randomUUID(),
      organizationId,
      connectionId,
      principalId,
      destination,
    ],
  );
}

async function seed(admin: Db): Promise<void> {
  await q(
    admin,
    "insert into bakery.organizations (id, name, slug, created_at, updated_at) values ($1, 'Event export', $2, now(), now())",
    [organizationId, `probe-${organizationId}`],
  );
  await q(
    admin,
    "insert into bakery.principals (id, display_name, principal_type) values ($1, 'Event export', 'service')",
    [principalId],
  );
  await q(
    admin,
    `insert into bakery.organization_memberships (
       id, organization_id, principal_id, role, status, joined_at, created_at,
       updated_at
     ) values ($1, $2, $3, 'admin', 'active', now(), now(), now())`,
    [crypto.randomUUID(), organizationId, principalId],
  );
  await q(
    admin,
    "insert into bakery.secrets (id, organization_id, name) values ($1, $2, 'Event export secret')",
    [secretId, organizationId],
  );

  // Exactly one GitHub registration may exist per deployment.
  const existing = await q<{ id: string }>(
    admin,
    "select id from bakery.integration_app_registrations where provider = 'github' limit 1",
  );
  let registration = existing[0]?.id ?? null;
  if (registration === null) {
    registration = registrationId;
    await q(
      admin,
      `insert into bakery.integration_app_registrations (
         id, provider, external_app_id, slug, name, client_id, owner_login,
         owner_id, owner_type, html_url, permissions, events, client_secret_id,
         private_key_secret_id, status, registered_by, created_at, updated_at, version
       ) values (
         $1, 'github', $2, $3, 'Event export', 'Iv1.probe', 'probe', '1', 'User',
         'https://github.com/apps/probe', '{}', '{}', $4, $4, 'active', $5,
         now(), now(), 1
       )`,
      [
        registration,
        String(Math.floor(Math.random() * 1_000_000_000)),
        `probe-${registration}`,
        secretId,
        principalId,
      ],
    );
  }

  const token = crypto.randomUUID();
  await q(
    admin,
    `insert into bakery.integration_installations (
       id, provider, registration_id, external_authorization_id,
       external_account_id, account_login, account_type, repository_selection,
       granted_permissions, status, created_at, updated_at, version
     ) values ($1, 'github', $2, $3, $3, 'probe', 'User', 'all', '[]',
       'active', now(), now(), 1)`,
    [installationId, registration, `probe-${token}`],
  );
  await q(
    admin,
    `insert into bakery.integration_connections (
       id, organization_id, provider, installation_id, external_authorization_id,
       external_account_id, label, adapter_version, granted_permissions, status,
       health, created_by, created_at, updated_at, version
     ) values ($1, $2, 'github', $3, $4, $4, 'Event export', '1', '[]',
       'active', 'healthy', $5, now(), now(), 1)`,
    [
      connectionId,
      organizationId,
      installationId,
      `probe-${token}`,
      principalId,
    ],
  );
  await q(
    admin,
    `insert into bakery.integration_resources (
       id, organization_id, connection_id, installation_id, kind, external_id,
       display_name, last_discovery_generation, created_at, updated_at, version
     ) values ($1, $2, $3, $4, 'repository', $5, 'repo', 1, now(), now(), 1)`,
    [
      resourceId,
      organizationId,
      connectionId,
      installationId,
      `probe-${token}`,
    ],
  );
  await q(
    admin,
    `insert into bakery.integration_destinations (
       id, organization_id, connection_id, installation_id, kind, origin, path,
       secret_version_id, recovery_identity, status, health,
       acknowledgement_state, created_at, updated_at, version
     ) values ($1, $2, $3, $4, 'https', $5, $6, $7, $8, 'active', 'healthy',
       'pending', now(), now(), 1)`,
    [
      destinationId,
      organizationId,
      connectionId,
      installationId,
      destination.origin,
      destination.path,
      secretId,
      `probe-${token}`,
    ],
  );
  await grantSender(admin, destinationId);
  await q(
    admin,
    `with subscription as (
       insert into bakery.integration_event_subscriptions (
         id, organization_id, connection_id, installation_id, destination_id,
         event_kinds, authorization_revision, status, projection_id,
         action_id, action_version, sender_principal_id,
         created_at, updated_at, version
       ) select $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '{issue.opened}', 1,
         'active', 'default', 'webhooks.event.deliver', 1, connection.created_by,
         now(), now(), 1
           from bakery.integration_connections as connection
          where connection.organization_id = $2::uuid and connection.id = $3::uuid
       returning organization_id, id, connection_id
     )
     insert into bakery.integration_event_subscription_sources (
       organization_id, subscription_id, connection_id, source_resource_id
     ) select organization_id, id, connection_id, $6::uuid from subscription`,
    [
      subscriptionId,
      organizationId,
      connectionId,
      installationId,
      destinationId,
      resourceId,
    ],
  );
}

const recordedEvents: string[] = [];

async function recordEvent(
  admin: Db,
  route: { resourceId: string | null; status: string } | null = {
    resourceId,
    status: "accepted",
  },
): Promise<string> {
  const eventId = crypto.randomUUID();
  recordedEvents.push(eventId);
  const registration = await q<{ id: string }>(
    admin,
    "select id from bakery.integration_app_registrations limit 1",
  );
  await q(
    admin,
    `insert into bakery.inbound_events (
       id, provider, registration_id, external_delivery_id, payload_digest,
       event_kind, normalized_projection, status, received_at, expires_at
     ) values ($1, 'github', $2, $3, 'digest', 'issue.opened',
       '{"event":"issue.opened"}'::jsonb, 'accepted', now(), now() + interval '1 day')`,
    [eventId, registration[0]!.id, `delivery-${eventId}`],
  );
  if (route !== null) {
    await q(
      admin,
      `insert into bakery.inbound_event_routes (
         id, inbound_event_id, organization_id, connection_id, installation_id,
         resource_id, purpose, status, created_at, updated_at, version
       ) values ($1, $2, $3, $4, $5, $6, 'route', $7, now(), now(), 1)`,
      [
        crypto.randomUUID(),
        eventId,
        organizationId,
        connectionId,
        installationId,
        route.resourceId,
        route.status,
      ],
    );
  }
  return eventId;
}

async function cleanup(admin: Db): Promise<void> {
  await q(
    admin,
    "delete from bakery.inbound_events where id = any($1::uuid[])",
    [
      recordedEvents.splice(0),
    ],
  );
  await q(
    admin,
    "delete from bakery.integration_deliveries where organization_id = $1",
    [
      organizationId,
    ],
  );
  await q(
    admin,
    "delete from bakery.integration_event_subscriptions where organization_id = $1",
    [organizationId],
  );
  await q(
    admin,
    "delete from bakery.integration_destinations where organization_id = $1",
    [
      organizationId,
    ],
  );
  await q(
    admin,
    "delete from bakery.integration_resources where organization_id = $1",
    [
      organizationId,
    ],
  );
  await q(
    admin,
    "delete from bakery.integration_connections where organization_id = $1",
    [
      organizationId,
    ],
  );
  await q(
    admin,
    "delete from bakery.integration_installations where id = $1",
    [installationId],
  );
  await q(
    admin,
    "delete from bakery.integration_app_registrations where id = $1",
    [registrationId],
  );
  await q(admin, "delete from bakery.secrets where id = $1", [secretId]);
  await q(
    admin,
    "delete from bakery.organization_memberships where organization_id = $1",
    [organizationId],
  );
  await q(admin, "delete from bakery.principals where id = $1", [principalId]);
  await q(admin, "delete from bakery.organizations where id = $1", [
    organizationId,
  ]);
}

async function deliveryRows(db: Db): Promise<number> {
  const rows = await q<{ count: number }>(
    db,
    "select count(*)::int as count from bakery.integration_deliveries where organization_id = $1",
    [organizationId],
  );
  return rows[0]!.count;
}

const raw = new TextEncoder().encode('{"event":"issue.opened"}');
const sign = (identity: string) =>
  Promise.resolve({ "x-bakery-delivery": identity });

async function dispatch(
  db: Db,
  options: {
    snapshot?: Parameters<typeof snapshot>[0];
    subscription?: Partial<typeof subscription>;
    destination?: Partial<typeof destination>;
    eventKind?: string;
    transportOutcome?: DeliveryOutcome;
    attempt?: number;
    sourceEventId?: string;
    addresses?: readonly string[];
  } = {},
) {
  const ledger = recordingLedger(db);
  const transport = recordingTransport(options.transportOutcome);
  const result = await dispatchEventExport({
    snapshot: snapshot(options.snapshot),
    subscription: { ...subscription, ...options.subscription },
    destination: { ...destination, ...options.destination },
    eventKind: options.eventKind ?? "issue.opened",
    sourceEventId: options.sourceEventId ?? `event-${crypto.randomUUID()}`,
    attempt: options.attempt ?? 1,
    raw,
    payloadDigest: "digest-1",
    sign,
    reloadAuthority: () => Promise.resolve(snapshot(options.snapshot)),
    senderAuthorized: () => Promise.resolve(true),
    resolve: () => Promise.resolve(options.addresses ?? ["93.184.216.34"]),
    ledger,
    transport,
    now,
  });
  return { result, ledger, transport };
}

Deno.test("an authorized export writes one delivery row and sends one request", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);

    // The baseline must send, or every "nothing was sent" below is vacuous.
    const { result, ledger, transport } = await dispatch(app);
    assertEquals(result.ok, true);
    assertEquals(ledger.records, 1);
    assertEquals(transport.sent, 1);
    assertEquals(await deliveryRows(app), 1);

    // Acknowledged, not left pending.
    const rows = await q<{ status: string; acknowledgement_state: string }>(
      app,
      "select status, acknowledgement_state from bakery.integration_deliveries where organization_id = $1",
      [organizationId],
    );
    assertEquals(rows[0]!.status, "delivered");
    assertEquals(rows[0]!.acknowledgement_state, "acknowledged");
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

Deno.test("a revoked subscription sends nothing and writes no delivery row", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);

    const { result, ledger, transport } = await dispatch(app, {
      subscription: { status: "revoked" },
    });
    assertEquals(result, { ok: false, reason: "subscription_revoked" });
    assertEquals(ledger.records, 0);
    assertEquals(transport.sent, 0);
    assertEquals(await deliveryRows(app), 0);

    // And the same database still sends when the subscription is live, so the
    // zero above is the refusal and not a broken fixture.
    const second = await dispatch(app);
    assertEquals(second.transport.sent, 1);
    assertEquals(await deliveryRows(app), 1);
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

Deno.test("a private source resource sends nothing and writes no delivery row", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);

    for (const overrides of [{ selected: false }, { available: false }]) {
      const { result, ledger, transport } = await dispatch(app, {
        snapshot: overrides,
      });
      assertEquals(result, { ok: false, reason: "source_not_exportable" });
      assertEquals(ledger.records, 0);
      assertEquals(transport.sent, 0);
    }
    assertEquals(await deliveryRows(app), 0);
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

Deno.test("an install re-approved without events:subscribe sends nothing", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);

    const { result, ledger, transport } = await dispatch(app, {
      snapshot: { scopes: [] },
    });
    assertEquals(result, { ok: false, reason: "scope_not_granted" });
    assertEquals(ledger.records, 0);
    assertEquals(transport.sent, 0);
    assertEquals(await deliveryRows(app), 0);
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

Deno.test("an uncertain acknowledgement keeps the delivery and retries under the same identity", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  const eventId = `event-${crypto.randomUUID()}`;
  try {
    await seed(admin);

    const { result, transport } = await dispatch(app, {
      transportOutcome: { kind: "uncertain", reason: "timeout" },
      sourceEventId: eventId,
    });
    assertEquals(result.ok, true);
    assertEquals(transport.sent, 1);

    const rows = await q<{
      status: string;
      acknowledgement_state: string;
      not_before: Date | null;
      delivery_identity: string;
    }>(
      app,
      "select status, acknowledgement_state, not_before, delivery_identity from bakery.integration_deliveries where organization_id = $1",
      [organizationId],
    );
    assertEquals(rows[0]!.status, "uncertain");
    assertEquals(rows[0]!.acknowledgement_state, "uncertain");
    assert(
      rows[0]!.not_before !== null,
      "an uncertain attempt must be scheduled for retry rather than left due now",
    );

    // Asserted through the real function, not a shape check: `startsWith` would
    // have passed the very bug this test exists for, where the identity carried
    // the attempt number and so differed on every retry.
    assertEquals(
      rows[0]!.delivery_identity,
      await deliveryIdentity({ subscriptionId, sourceEventId: eventId }),
    );

    // The property that actually matters: attempt 2 is the same delivery.
    const retry = await dispatchEventExport({
      snapshot: snapshot(),
      subscription,
      destination,
      eventKind: "issue.opened",
      sourceEventId: eventId,
      attempt: 2,
      raw,
      payloadDigest: "digest-1",
      sign,
      reloadAuthority: () => Promise.resolve(snapshot()),
      senderAuthorized: () => Promise.resolve(true),
      resolve: () => Promise.resolve(["93.184.216.34"]),
      ledger: recordingLedger(app),
      transport: recordingTransport({
        kind: "acknowledged",
        status: 202,
      }),
      now,
    });
    assertEquals(retry.ok, true);
    if (!retry.ok) throw new Error("unreachable");
    assertEquals(
      retry.deliveryIdentity,
      rows[0]!.delivery_identity,
      "a retry must present the same delivery identity, or the receiver stores one event twice",
    );

    // Both attempts must be recorded. A stable identity made the old
    // `unique (delivery_identity)` collide on the second attempt, so an uncertain
    // delivery could not be retried at all - the constraint had to move to
    // (identity, attempt), which 0191 does. Asserting the rows rather than the
    // constraint name is what proves the retry is actually possible.
    const attempts = await q<{ attempt: number; delivery_identity: string }>(
      app,
      "select attempt, delivery_identity from bakery.integration_deliveries where organization_id = $1 order by attempt",
      [organizationId],
    );
    assertEquals(attempts.length, 2);
    assertEquals(attempts.map((row) => row.attempt), [1, 2]);
    assertEquals(
      attempts[0]!.delivery_identity,
      attempts[1]!.delivery_identity,
      "both attempts must carry the same receiver-facing identity",
    );
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

Deno.test("a destination resolving to a private address sends nothing", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);

    for (
      const addresses of [
        ["127.0.0.1"],
        ["169.254.169.254"],
        ["10.0.0.1"],
        ["93.184.216.34", "127.0.0.1"],
        [],
      ]
    ) {
      const { result, ledger, transport } = await dispatch(app, { addresses });
      assertEquals(result, {
        ok: false,
        reason: addresses.length === 0
          ? "unresolved"
          : "resolves_to_private_address",
      });
      assertEquals(ledger.records, 0);
      assertEquals(transport.sent, 0);
    }
    assertEquals(await deliveryRows(app), 0);

    const allowed = await dispatch(app, { addresses: ["93.184.216.34"] });
    assertEquals(allowed.transport.sent, 1);
    assertEquals(await deliveryRows(app), 1);
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

Deno.test("the transport is told the addresses that were checked", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);

    const { transport } = await dispatch(app, {
      addresses: ["93.184.216.34", "93.184.216.35"],
    });
    assertEquals(transport.addresses, ["93.184.216.34", "93.184.216.35"]);
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

Deno.test("a non-https destination sends nothing", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);

    const { result, ledger, transport } = await dispatch(app, {
      destination: { origin: "http://receiver.example.test" },
    });
    assertEquals(result, { ok: false, reason: "not_https" });
    assertEquals(ledger.records, 0);
    assertEquals(transport.sent, 0);
    assertEquals(await deliveryRows(app), 0);
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

Deno.test("the worker dispatches a recorded event to its subscriber", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);

    const transport = recordingTransport();
    const result = await exportSourceEvent(
      {
        database: app,
        authority: {
          load: () => Promise.resolve(snapshot()),
        },
        registry: {} as never,
        transport,
        resolve: () => Promise.resolve(["93.184.216.34"]),
        secretFor: () => Promise.resolve("a".repeat(32)),
      },
      {
        organizationId,
        sourceEventId: "evt-worker-1",
        eventKind: "issue.opened",
        sourceResourceId: resourceId,
        payload: '{"event": "issue.opened"}',
      },
    );

    assertEquals(result.offered, 1);
    assertEquals(result.dispatched, 1);
    assertEquals(result.refused, 0);

    assertEquals(transport.sent, 1);
    assertEquals(transport.addresses, ["93.184.216.34"]);

    const rows = await q<{ attempt: number; status: string }>(
      app,
      `select attempt, status from bakery.integration_deliveries
        where organization_id = $1 and source_event_id = 'evt-worker-1'`,
      [organizationId],
    );
    assertEquals(rows.length, 1);
    assertEquals(rows[0]!.attempt, 1);
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

Deno.test("a second run of the same event is a new attempt, not a new delivery", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);
    const run = (options?: { retrySubscriptionId?: string }) =>
      exportSourceEvent(
        {
          database: app,
          authority: { load: () => Promise.resolve(snapshot()) },
          registry: {} as never,
          transport: recordingTransport(),
          resolve: () => Promise.resolve(["93.184.216.34"]),
          secretFor: () => Promise.resolve("a".repeat(32)),
        },
        {
          organizationId,
          sourceEventId: "evt-worker-2",
          eventKind: "issue.opened",
          sourceResourceId: resourceId,
          payload: '{"event": "issue.opened"}',
        },
        options,
      );

    await run();
    await run({ retrySubscriptionId: subscriptionId });

    const rows = await q<{ attempt: number; delivery_identity: string }>(
      app,
      `select attempt, delivery_identity from bakery.integration_deliveries
        where organization_id = $1 and source_event_id = 'evt-worker-2'
        order by attempt`,
      [organizationId],
    );
    assertEquals(rows.length, 2);
    assertEquals(rows[0]!.attempt, 1);
    assertEquals(rows[1]!.attempt, 2);
    assertEquals(rows[0]!.delivery_identity, rows[1]!.delivery_identity);
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

Deno.test("the worker refuses a subscription whose authority lapsed", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);
    const transport = recordingTransport();
    const result = await exportSourceEvent(
      {
        database: app,
        authority: {
          load: () =>
            Promise.resolve(snapshot({ connectionState: "disabled" })),
        },
        registry: {} as never,
        transport,
        resolve: () => Promise.resolve(["93.184.216.34"]),
        secretFor: () => Promise.resolve("a".repeat(32)),
      },
      {
        organizationId,
        sourceEventId: "evt-worker-3",
        eventKind: "issue.opened",
        sourceResourceId: resourceId,
        payload: '{"event": "issue.opened"}',
      },
    );

    assertEquals(result.offered, 1);
    assertEquals(result.refused, 1);
    assertEquals(result.dispatched, 0);
    assertEquals(transport.sent, 0);
    assertEquals(await settledRefusals(app, "evt-worker-3"), [
      "connection_not_active",
    ]);
    assertEquals(Object.keys(result.reasons), ["connection_not_active"]);
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

Deno.test("the worker does not send to a private address either", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);
    const transport = recordingTransport();
    const result = await exportSourceEvent(
      {
        database: app,
        authority: { load: () => Promise.resolve(snapshot()) },
        registry: {} as never,
        transport,
        resolve: () => Promise.resolve(["169.254.169.254"]),
        secretFor: () => Promise.resolve("a".repeat(32)),
      },
      {
        organizationId,
        sourceEventId: "evt-worker-4",
        eventKind: "issue.opened",
        sourceResourceId: resourceId,
        payload: '{"event": "issue.opened"}',
      },
    );

    assertEquals(result.refused, 1);
    assertEquals(transport.sent, 0);
    assertEquals(await settledRefusals(app, "evt-worker-4"), [
      "resolves_to_private_address",
    ]);
    assertEquals(Object.keys(result.reasons), ["resolves_to_private_address"]);
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

Deno.test("the sweep does not export the same event twice", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);

    const transport = recordingTransport();
    const dependencies = {
      database: app,
      authority: { load: () => Promise.resolve(snapshot()) },
      registry: {} as never,
      transport,
      resolve: () => Promise.resolve(["93.184.216.34"]),
      secretFor: () => Promise.resolve("a".repeat(32)),
    };
    const event = {
      organizationId,
      sourceEventId: "evt-sweep-1",
      eventKind: "issue.opened",
      sourceResourceId: resourceId,
      payload: '{"event": "issue.opened"}',
    };

    const first = await exportSourceEvent(dependencies, event);
    assertEquals(first.offered, 1);
    assertEquals(transport.sent, 1);

    const second = await exportSourceEvent(dependencies, event);
    assertEquals(second.offered, 0);
    assertEquals(second.dispatched, 0);
    assertEquals(transport.sent, 1);
    assertEquals(await deliveryRows(app), 1);
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

Deno.test("an uncertain attempt is retried, but not before its backoff", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);
    const eventId = await recordEvent(admin);

    await q(
      admin,
      `update bakery.integration_deliveries
          set status = 'failed', not_before = null
        where status = 'uncertain' and source_event_id <> $1`,
      [eventId],
    );

    const deps = (transport: DeliveryTransport) => ({
      database: app,
      authority: { load: () => Promise.resolve(snapshot()) },
      registry: {} as never,
      transport,
      resolve: () => Promise.resolve(["93.184.216.34"]),
      secretFor: () => Promise.resolve("a".repeat(32)),
    });
    const event = {
      organizationId,
      sourceEventId: eventId,
      eventKind: "issue.opened",
      sourceResourceId: resourceId,
      payload: '{"event": "issue.opened"}',
    };

    const first = await exportSourceEvent(
      deps(recordingTransport({ kind: "uncertain", reason: "no_response" })),
      event,
    );
    assertEquals(first.offered, 1);

    const settled = await q<{ status: string; not_before: string | null }>(
      admin,
      `select status, not_before::text from bakery.integration_deliveries
        where organization_id = $1 and source_event_id = $2`,
      [organizationId, eventId],
    );
    assertEquals(settled[0]!.status, "uncertain");
    assert(
      settled[0]!.not_before !== null,
      "an uncertain attempt needs a backoff",
    );

    const transport = recordingTransport();
    const early = await retryDueUncertainAttempts(deps(transport), 10);
    assertEquals(early.retried, 0);
    assertEquals(transport.sent, 0);

    await q(
      admin,
      `update bakery.integration_deliveries
          set not_before = now() - interval '1 minute'
        where organization_id = $1 and source_event_id = $2`,
      [organizationId, eventId],
    );
    const due = await retryDueUncertainAttempts(deps(transport), 10);
    assertEquals(due.retried, 1);
    assertEquals(transport.sent, 1);

    const attempts = await q<{ attempt: number; delivery_identity: string }>(
      admin,
      `select attempt, delivery_identity from bakery.integration_deliveries
        where organization_id = $1 and source_event_id = $2
        order by attempt`,
      [organizationId, eventId],
    );
    assertEquals(attempts.length, 2);
    assertEquals(attempts[1]!.attempt, 2);
    assertEquals(
      attempts[1]!.delivery_identity,
      attempts[0]!.delivery_identity,
    );
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

type DependencyOverrides = {
  resolve?: (host: string) => Promise<readonly string[]>;
  secretFor?: (secretVersionId: string) => Promise<string>;
  authority?: { load: () => Promise<never> };
};

async function withRetryHarness(
  body: (harness: {
    admin: Db;
    eventId: string;
    exportOnce: (
      outcome: DeliveryOutcome,
      overrides?: DependencyOverrides,
    ) => Promise<void>;
    makeDue: () => Promise<void>;
    retry: (
      authority?: "lapsed",
      overrides?: DependencyOverrides,
    ) => Promise<{ retried: number; sent: number }>;
    rows: () => Promise<
      {
        subscription_id: string;
        attempt: number;
        status: string;
        outcome_code: string | null;
      }[]
    >;
  }) => Promise<void>,
  route: { resourceId: string | null; status: string } | null = {
    resourceId,
    status: "accepted",
  },
): Promise<void> {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);
    const eventId = await recordEvent(admin, route);
    await q(
      admin,
      `update bakery.integration_deliveries
          set status = 'failed', not_before = null
        where status = 'uncertain' and source_event_id <> $1`,
      [eventId],
    );
    const deps = (
      transport: DeliveryTransport,
      authority?: "lapsed",
      overrides: DependencyOverrides = {},
    ) => ({
      database: app,
      authority: {
        load: () =>
          Promise.resolve(
            authority === "lapsed"
              ? snapshot({ connectionState: "disabled" })
              : snapshot(),
          ),
      },
      registry: {} as never,
      transport,
      resolve: () => Promise.resolve(["93.184.216.34"]),
      secretFor: () => Promise.resolve("a".repeat(32)),
      ...overrides,
    });
    await body({
      admin,
      eventId,
      exportOnce: async (outcome, overrides) => {
        await exportSourceEvent(
          deps(recordingTransport(outcome), undefined, overrides),
          {
            organizationId,
            sourceEventId: eventId,
            eventKind: "issue.opened",
            sourceResourceId: resourceId,
            payload: '{"event": "issue.opened"}',
          },
        );
      },
      makeDue: async () => {
        await q(
          admin,
          `update bakery.integration_deliveries
              set not_before = now() - interval '1 minute'
            where organization_id = $1 and source_event_id = $2
              and not_before is not null`,
          [organizationId, eventId],
        );
      },
      retry: async (authority, overrides) => {
        const transport = recordingTransport();
        const result = await retryDueUncertainAttempts(
          deps(transport, authority, overrides),
          10,
        );
        return { retried: result.retried, sent: transport.sent };
      },
      rows: () =>
        q(
          admin,
          `select subscription_id::text, attempt, status, outcome_code
             from bakery.integration_deliveries
            where organization_id = $1 and source_event_id = $2
            order by subscription_id, attempt`,
          [organizationId, eventId],
        ),
    });
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
}

Deno.test("an uncertain attempt is not resent once a later attempt is acknowledged", async () => {
  await withRetryHarness(async (h) => {
    await h.exportOnce({ kind: "uncertain", reason: "no_response" });
    await h.makeDue();
    assertEquals(await h.retry(), { retried: 1, sent: 1 });
    await h.makeDue();
    assertEquals(await h.retry(), { retried: 0, sent: 0 });
    assertEquals((await h.rows()).map((row) => row.status), [
      "superseded",
      "delivered",
    ]);
  });
});

Deno.test("a retry goes only to the subscription whose attempt is uncertain", async () => {
  await withRetryHarness(async (h) => {
    const other = crypto.randomUUID();
    await q(
      h.admin,
      `with subscription as (
       insert into bakery.integration_event_subscriptions (
         id, organization_id, connection_id, installation_id, destination_id,
         event_kinds, authorization_revision, status, projection_id,
         action_id, action_version, sender_principal_id,
         created_at, updated_at, version
       ) select $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '{issue.opened}', 1,
         'active', 'default', 'webhooks.event.deliver', 1, connection.created_by,
         now(), now(), 1
           from bakery.integration_connections as connection
          where connection.organization_id = $2::uuid and connection.id = $3::uuid
       returning organization_id, id, connection_id
     )
     insert into bakery.integration_event_subscription_sources (
       organization_id, subscription_id, connection_id, source_resource_id
     ) select organization_id, id, connection_id, $6::uuid from subscription`,
      [
        other,
        organizationId,
        connectionId,
        installationId,
        destinationId,
        resourceId,
      ],
    );
    await h.exportOnce({ kind: "uncertain", reason: "no_response" });
    await q(
      h.admin,
      `update bakery.integration_deliveries
          set status = 'delivered', acknowledgement_state = 'acknowledged',
              not_before = null
        where subscription_id = $1 and source_event_id = $2`,
      [other, h.eventId],
    );
    await h.makeDue();
    assertEquals(await h.retry(), { retried: 1, sent: 1 });
    const rows = await h.rows();
    assertEquals(rows.filter((row) => row.subscription_id === other).length, 1);
    assertEquals(
      rows.filter((row) => row.subscription_id === subscriptionId).length,
      2,
    );
  });
});

Deno.test("a changed payload is never resent under the old delivery identity", async () => {
  await withRetryHarness(async (h) => {
    await h.exportOnce({ kind: "uncertain", reason: "no_response" });
    await q(
      h.admin,
      `update bakery.inbound_events
          set normalized_projection = '{"event":"issue.edited"}'::jsonb
        where id = $1`,
      [h.eventId],
    );
    await h.makeDue();
    assertEquals(await h.retry(), { retried: 0, sent: 0 });
    const rows = await h.rows();
    assertEquals(rows.length, 1);
    assertEquals(rows[0]!.status, "failed");
    assertEquals(rows[0]!.outcome_code, "payload_changed");
  });
});

Deno.test("an event routed to no resource of this subscription is not retried", async () => {
  await withRetryHarness(
    async (h) => {
      await h.exportOnce({ kind: "uncertain", reason: "no_response" });
      await h.makeDue();
      assertEquals(await h.retry(), { retried: 0, sent: 0 });
    },
    { resourceId: null, status: "accepted" },
  );
});

Deno.test("a recorded source event becomes exactly one delivery through the sweep", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);
    const eventId = await recordEvent(admin, null);
    const connection = await q<{ id: string; installation_id: string }>(
      admin,
      `select connection_id as id, installation_id
         from bakery.integration_event_subscriptions
        where organization_id = $1 and id = $2`,
      [organizationId, subscriptionId],
    );
    await q(
      admin,
      `insert into bakery.inbound_event_routes (
         id, inbound_event_id, organization_id, connection_id, installation_id,
         resource_id, purpose, status, created_at, updated_at, version
       ) values ($1, $2, $3, $4, $5, $6, 'route', 'completed', now(), now(), 1)`,
      [
        crypto.randomUUID(),
        eventId,
        organizationId,
        connection[0]!.id,
        connection[0]!.installation_id,
        resourceId,
      ],
    );

    const transport = recordingTransport();
    const dependencies = {
      database: app,
      authority: { load: () => Promise.resolve(snapshot()) },
      registry: {} as never,
      transport,
      resolve: () => Promise.resolve(["93.184.216.34"]),
      secretFor: () => Promise.resolve("a".repeat(32)),
    };

    const first = await exportPendingIntakeEvents(dependencies, 10);
    assertEquals(first.events >= 1, true);
    assertEquals(transport.sent, 1);
    assertEquals(await deliveryRowsFor(app, eventId), 1);

    const second = await exportPendingIntakeEvents(dependencies, 10);
    assertEquals(second.events, 0);
    assertEquals(transport.sent, 1);
    assertEquals(await deliveryRowsFor(app, eventId), 1);
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

async function settledRefusals(
  database: Db,
  sourceEventId: string,
): Promise<string[]> {
  const rows = await q<{ status: string; outcome_code: string }>(
    database,
    `select status, outcome_code from bakery.integration_deliveries
      where organization_id = $1 and source_event_id = $2`,
    [organizationId, sourceEventId],
  );
  assertEquals(rows.every((row) => row.status === "failed"), true);
  return rows.map((row) => row.outcome_code);
}

Deno.test("a retry whose authority lapsed settles instead of staying due", async () => {
  await withRetryHarness(async (h) => {
    await h.exportOnce({ kind: "uncertain", reason: "no_response" });
    await h.makeDue();
    assertEquals(await h.retry("lapsed"), { retried: 0, sent: 0 });
    assertEquals(await h.retry(), { retried: 0, sent: 0 });
    const rows = await h.rows();
    assertEquals(rows.length, 1);
    assertEquals(rows[0]!.status, "failed");
    assertEquals(rows[0]!.outcome_code, "connection_not_active");
  });
});

Deno.test("a send interrupted before it settled is retried under the same delivery", async () => {
  await withRetryHarness(async (h) => {
    await h.exportOnce({ kind: "uncertain", reason: "no_response" });
    await q(
      h.admin,
      `update bakery.integration_deliveries
          set status = 'pending', not_before = null, settled_at = null,
              attempted_at = now() - interval '1 hour'
        where organization_id = $1 and source_event_id = $2`,
      [organizationId, h.eventId],
    );
    assertEquals(await h.retry(), { retried: 1, sent: 1 });
    assertEquals((await h.rows()).map((row) => row.status), [
      "superseded",
      "delivered",
    ]);
  });
});

Deno.test("a destination that does not resolve once is deferred and then delivered", async () => {
  await withRetryHarness(async (h) => {
    await h.exportOnce({ kind: "acknowledged", status: 202 }, {
      resolve: () => Promise.resolve([]),
    });
    const deferred = await h.rows();
    assertEquals(deferred.map((row) => [row.status, row.outcome_code]), [[
      "deferred",
      "unresolved",
    ]]);
    assertEquals(await h.retry(), { retried: 0, sent: 0 });
    await h.makeDue();
    assertEquals(await h.retry(), { retried: 1, sent: 1 });
    assertEquals((await h.rows()).map((row) => row.status), [
      "superseded",
      "delivered",
    ]);
  });
});

Deno.test("a secret that cannot sign once is deferred and then delivered", async () => {
  await withRetryHarness(async (h) => {
    await h.exportOnce({ kind: "acknowledged", status: 202 }, {
      secretFor: () => Promise.resolve(""),
    });
    assertEquals((await h.rows()).map((row) => row.outcome_code), [
      "signing_failed",
    ]);
    await h.makeDue();
    assertEquals(await h.retry(), { retried: 1, sent: 1 });
    assertEquals((await h.rows()).map((row) => row.status), [
      "superseded",
      "delivered",
    ]);
  });
});

Deno.test("a retry that throws after its claim is deferred, not orphaned", async () => {
  await withRetryHarness(async (h) => {
    await h.exportOnce({ kind: "uncertain", reason: "no_response" });
    await h.makeDue();
    assertEquals(
      await h.retry(undefined, {
        authority: { load: () => Promise.reject(new Error("down")) },
      }),
      { retried: 0, sent: 0 },
    );
    assertEquals(
      (await h.rows()).map((row) => [row.status, row.outcome_code]),
      [
        ["superseded", "no_response"],
        ["deferred", "dispatch_error"],
      ],
    );
    await h.makeDue();
    assertEquals(await h.retry(), { retried: 1, sent: 1 });
    assertEquals((await h.rows()).map((row) => row.status), [
      "superseded",
      "superseded",
      "delivered",
    ]);
  });
});

Deno.test("a claim left behind by a crashed retry is picked up again", async () => {
  await withRetryHarness(async (h) => {
    await h.exportOnce({ kind: "uncertain", reason: "no_response" });
    await q(
      h.admin,
      `update bakery.integration_deliveries
          set status = 'superseded', updated_at = now() - interval '1 hour'
        where organization_id = $1 and source_event_id = $2`,
      [organizationId, h.eventId],
    );
    assertEquals(await h.retry(), { retried: 1, sent: 1 });
    assertEquals((await h.rows()).map((row) => row.status), [
      "superseded",
      "delivered",
    ]);
  });
});

Deno.test("two overlapping retry passes send a due delivery once", async () => {
  await withRetryHarness(async (h) => {
    await h.exportOnce({ kind: "uncertain", reason: "no_response" });
    await h.makeDue();
    const [first, second] = await Promise.all([h.retry(), h.retry()]);
    assertEquals(first.sent + second.sent, 1);
    assertEquals((await h.rows()).map((row) => row.status), [
      "superseded",
      "delivered",
    ]);
  });
});

Deno.test("refused deliveries leave the due set, so a later event still goes out", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);
    const route = { resourceId, status: "completed" };
    const refusedEvents = [
      await recordEvent(admin, route),
      await recordEvent(admin, route),
      await recordEvent(admin, route),
    ];
    const transport = recordingTransport();
    const dependencies = (address: string) => ({
      database: app,
      authority: { load: () => Promise.resolve(snapshot()) },
      registry: {} as never,
      transport,
      resolve: () => Promise.resolve([address]),
      secretFor: () => Promise.resolve("a".repeat(32)),
    });
    const refusedTick = await exportPendingIntakeEvents(
      dependencies("10.0.0.1"),
      3,
    );
    assertEquals(refusedTick.events, 3);
    assertEquals(transport.sent, 0);

    const healthy = await recordEvent(admin, route);
    const tick = await exportPendingIntakeEvents(
      dependencies("93.184.216.34"),
      3,
    );
    assertEquals(tick.events, 1);
    assertEquals(transport.sent, 1);
    assertEquals(await deliveryRowsFor(app, healthy), 1);
    for (const eventId of refusedEvents) {
      assertEquals(await settledRefusals(app, eventId), [
        "resolves_to_private_address",
      ]);
    }
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

async function secondDestination(admin: Db): Promise<string> {
  const otherDestination = crypto.randomUUID();
  const otherSubscription = crypto.randomUUID();
  await q(
    admin,
    `insert into bakery.integration_destinations (
       id, organization_id, connection_id, installation_id, kind, origin, path,
       secret_version_id, recovery_identity, status, health,
       acknowledgement_state, created_at, updated_at, version
     ) values ($1, $2, $3, $4, 'https', $5, '/other', $6, $7, 'active',
       'healthy', 'pending', now(), now(), 1)`,
    [
      otherDestination,
      organizationId,
      connectionId,
      installationId,
      destination.origin,
      secretId,
      `other-${otherDestination}`,
    ],
  );
  await grantSender(admin, otherDestination);
  await q(
    admin,
    `with subscription as (
       insert into bakery.integration_event_subscriptions (
         id, organization_id, connection_id, installation_id, destination_id,
         event_kinds, authorization_revision, status, projection_id,
         action_id, action_version, sender_principal_id,
         created_at, updated_at, version
       ) select $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '{issue.closed}', 1,
         'active', 'default', 'webhooks.event.deliver', 1, connection.created_by,
         now(), now(), 1
           from bakery.integration_connections as connection
          where connection.organization_id = $2::uuid and connection.id = $3::uuid
       returning organization_id, id, connection_id
     )
     insert into bakery.integration_event_subscription_sources (
       organization_id, subscription_id, connection_id, source_resource_id
     ) select organization_id, id, connection_id, $6::uuid from subscription`,
    [
      otherSubscription,
      organizationId,
      connectionId,
      installationId,
      otherDestination,
      resourceId,
    ],
  );
  return otherSubscription;
}

async function eventsWithLastForOther(admin: Db, count: number) {
  const route = { resourceId, status: "completed" };
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    ids.push(await recordEvent(admin, route));
  }
  ids.sort();
  const other = ids.pop()!;
  await q(
    admin,
    "update bakery.inbound_events set event_kind = 'issue.closed', received_at = now() where id = $1",
    [other],
  );
  await q(
    admin,
    "update bakery.inbound_events set received_at = now() - interval '1 hour' where id = any($1::uuid[])",
    [ids],
  );
  return { busy: ids, other };
}

Deno.test("first sends take the oldest events first and no destination fills the batch", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);
    const otherSubscription = await secondDestination(admin);
    const { other } = await eventsWithLastForOther(admin, 6);
    const transport = recordingTransport();
    const tick = await exportPendingIntakeEvents(
      {
        database: app,
        authority: { load: () => Promise.resolve(snapshot()) },
        registry: {} as never,
        transport,
        resolve: () => Promise.resolve(["93.184.216.34"]),
        secretFor: () => Promise.resolve("a".repeat(32)),
      },
      3,
      2,
    );
    assertEquals(tick.events, 3);
    const sent = await q<{ subscription_id: string }>(
      app,
      `select subscription_id from bakery.integration_deliveries
        where organization_id = $1 and source_event_id = $2`,
      [organizationId, other],
    );
    assertEquals(sent.map((row) => row.subscription_id), [otherSubscription]);
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

Deno.test("retries take the oldest due first and no destination fills the batch", async () => {
  const admin = openPgDatabase(adminUrl);
  const app = openPgDatabase(appUrl);
  await ensureMigrated();
  try {
    await seed(admin);
    const otherSubscription = await secondDestination(admin);
    const { busy, other } = await eventsWithLastForOther(admin, 6);
    const dependencies = (transport: DeliveryTransport) => ({
      database: app,
      authority: { load: () => Promise.resolve(snapshot()) },
      registry: {} as never,
      transport,
      resolve: () => Promise.resolve(["93.184.216.34"]),
      secretFor: () => Promise.resolve("a".repeat(32)),
    });
    const uncertain = recordingTransport({
      kind: "uncertain",
      reason: "no_response",
    });
    for (const eventId of busy) {
      await exportSourceEvent(dependencies(uncertain), {
        organizationId,
        sourceEventId: eventId,
        eventKind: "issue.opened",
        sourceResourceId: resourceId,
        payload: '{"event": "issue.opened"}',
      });
    }
    await exportSourceEvent(dependencies(uncertain), {
      organizationId,
      sourceEventId: other,
      eventKind: "issue.closed",
      sourceResourceId: resourceId,
      payload: '{"event": "issue.opened"}',
    });
    await q(
      admin,
      `update bakery.integration_deliveries
          set not_before = case when subscription_id = $2
                then now() - interval '1 minute'
                else now() - interval '10 minutes' end
        where organization_id = $1`,
      [organizationId, otherSubscription],
    );
    const result = await retryDueUncertainAttempts(
      dependencies(recordingTransport()),
      3,
      2,
    );
    assertEquals(result.retried, 3);
    const statuses = await q<{ status: string }>(
      app,
      `select status from bakery.integration_deliveries
        where subscription_id = $1 order by attempt`,
      [otherSubscription],
    );
    assertEquals(statuses.map((row) => row.status), [
      "superseded",
      "delivered",
    ]);
  } finally {
    await cleanup(admin);
    await admin.end();
    await app.end();
  }
});

async function deliveryRowsFor(database: Db, sourceEventId: string) {
  const rows = await q<{ count: string }>(
    database,
    `select count(*)::text as count from bakery.integration_deliveries
      where organization_id = $1 and source_event_id = $2`,
    [organizationId, sourceEventId],
  );
  return Number(rows[0]!.count);
}

async function eventsOldestLastById(admin: Db, count: number) {
  const route = { resourceId, status: "completed" };
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    ids.push(await recordEvent(admin, route));
  }
  const oldestFirst = ids.sort().reverse();
  for (const [age, id] of oldestFirst.entries()) {
    await q(
      admin,
      "update bakery.inbound_events set received_at = now() - make_interval(hours => $2) where id = $1",
      [id, count - age],
    );
  }
  return oldestFirst;
}

function exportDependencies(app: Db, transport: DeliveryTransport) {
  return {
    database: app,
    authority: { load: () => Promise.resolve(snapshot()) },
    registry: {} as never,
    transport,
    resolve: () => Promise.resolve(["93.184.216.34"]),
    secretFor: () => Promise.resolve("a".repeat(32)),
  };
}

async function sentEventIds(app: Db, status: string): Promise<string[]> {
  const rows = await q<{ source_event_id: string }>(
    app,
    `select distinct source_event_id from bakery.integration_deliveries
      where organization_id = $1 and status = $2
      order by source_event_id`,
    [organizationId, status],
  );
  return rows.map((row) => row.source_event_id);
}

const oldestFirstBounds = [
  { bound: "the batch limit", limit: 2, perDestination: 10 },
  { bound: "the destination share", limit: 10, perDestination: 2 },
];

for (const { bound, limit, perDestination } of oldestFirstBounds) {
  Deno.test(`first sends cut at ${bound} keep the oldest events, not the lowest ids`, async () => {
    const admin = openPgDatabase(adminUrl);
    const app = openPgDatabase(appUrl);
    await ensureMigrated();
    try {
      await seed(admin);
      const oldestFirst = await eventsOldestLastById(admin, 4);
      const tick = await exportPendingIntakeEvents(
        exportDependencies(app, recordingTransport()),
        limit,
        perDestination,
      );
      assertEquals(tick.events, 2);
      assertEquals(
        await sentEventIds(app, "delivered"),
        oldestFirst.slice(0, 2).sort(),
      );
    } finally {
      await cleanup(admin);
      await admin.end();
      await app.end();
    }
  });

  Deno.test(`retries cut at ${bound} keep the oldest due, not the lowest ids`, async () => {
    const admin = openPgDatabase(adminUrl);
    const app = openPgDatabase(appUrl);
    await ensureMigrated();
    try {
      await seed(admin);
      const oldestFirst = await eventsOldestLastById(admin, 4);
      const uncertain = recordingTransport({
        kind: "uncertain",
        reason: "no_response",
      });
      for (const eventId of oldestFirst) {
        await exportSourceEvent(exportDependencies(app, uncertain), {
          organizationId,
          sourceEventId: eventId,
          eventKind: "issue.opened",
          sourceResourceId: resourceId,
          payload: '{"event": "issue.opened"}',
        });
      }
      const oldestDueFirst = await q<{ id: string; source_event_id: string }>(
        admin,
        `select id, source_event_id from bakery.integration_deliveries
          where organization_id = $1 order by id desc`,
        [organizationId],
      );
      for (const [age, delivery] of oldestDueFirst.entries()) {
        await q(
          admin,
          `update bakery.integration_deliveries
              set not_before = now() - make_interval(mins => $2)
            where id = $1`,
          [delivery.id, 10 * (4 - age)],
        );
      }
      const result = await retryDueUncertainAttempts(
        exportDependencies(app, recordingTransport()),
        limit,
        perDestination,
      );
      assertEquals(result.retried, 2);
      assertEquals(
        await sentEventIds(app, "delivered"),
        oldestDueFirst.slice(0, 2).map((row) => row.source_event_id).sort(),
      );
    } finally {
      await cleanup(admin);
      await admin.end();
      await app.end();
    }
  });
}

async function workerRun(sourceEventId: string) {
  const app = openPgDatabase(appUrl);
  const transport = recordingTransport();
  try {
    const result = await exportSourceEvent(
      {
        database: app,
        authority: { load: () => Promise.resolve(snapshot()) },
        registry: {} as never,
        transport,
        resolve: () => Promise.resolve(["93.184.216.34"]),
        secretFor: () => Promise.resolve("a".repeat(32)),
      },
      {
        organizationId,
        sourceEventId,
        eventKind: "issue.opened",
        sourceResourceId: resourceId,
        payload: '{"event": "issue.opened"}',
      },
    );
    return { result, sent: transport.sent };
  } finally {
    await app.end();
  }
}

Deno.test("the worker sends nothing once the sender's grant is revoked", async () => {
  const admin = openPgDatabase(adminUrl);
  await ensureMigrated();
  try {
    await seed(admin);
    const granted = await workerRun("evt-sender-granted");
    assertEquals(granted.sent, 1);
    await q(
      admin,
      "update bakery.integration_grants set revoked_at = now(), revoked_by = $2 where organization_id = $1",
      [organizationId, principalId],
    );
    const revoked = await workerRun("evt-sender-revoked");
    assertEquals(revoked.sent, 0);
    assertEquals(Object.keys(revoked.result.reasons), [
      "sender_not_authorized",
    ]);
    assertEquals(await settledRefusals(admin, "evt-sender-revoked"), [
      "sender_not_authorized",
    ]);
  } finally {
    await cleanup(admin);
    await admin.end();
  }
});

Deno.test("the worker sends nothing once the sender is no longer an active member", async () => {
  const admin = openPgDatabase(adminUrl);
  await ensureMigrated();
  try {
    await seed(admin);
    await q(
      admin,
      "update bakery.organization_memberships set status = 'inactive' where organization_id = $1",
      [organizationId],
    );
    const inactive = await workerRun("evt-sender-inactive");
    assertEquals(inactive.sent, 0);
    assertEquals(Object.keys(inactive.result.reasons), [
      "sender_not_authorized",
    ]);
  } finally {
    await cleanup(admin);
    await admin.end();
  }
});

Deno.test("the worker sends nothing for a grant on another action version", async () => {
  const admin = openPgDatabase(adminUrl);
  await ensureMigrated();
  try {
    await seed(admin);
    await q(
      admin,
      "update bakery.integration_event_subscriptions set action_version = 7 where organization_id = $1",
      [organizationId],
    );
    const other = await workerRun("evt-sender-version");
    assertEquals(other.sent, 0);
    assertEquals(Object.keys(other.result.reasons), ["sender_not_authorized"]);
  } finally {
    await cleanup(admin);
    await admin.end();
  }
});

Deno.test("a retry after the sender's grant is revoked settles and sends nothing", async () => {
  await withRetryHarness(async (h) => {
    await h.exportOnce({ kind: "uncertain", reason: "no_response" });
    await h.makeDue();
    await q(
      h.admin,
      "update bakery.integration_grants set revoked_at = now(), revoked_by = $2 where organization_id = $1",
      [organizationId, principalId],
    );
    assertEquals(await h.retry(), { retried: 0, sent: 0 });
    const rows = await h.rows();
    assertEquals(rows.length, 1);
    assertEquals(rows[0]!.status, "failed");
    assertEquals(rows[0]!.outcome_code, "sender_not_authorized");
  });
});
