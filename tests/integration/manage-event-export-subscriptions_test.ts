import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { call } from "../helpers/installation-settings.ts";
import {
  connectionsPath,
  type GitHubAppFixture,
  openGitHubAppFixture,
  pendingConnection,
  secondOrganization,
  versionTag,
} from "../helpers/github-app-registration.ts";

const storedSecrets: string[] = [];

const connections: string[] = [];

async function withFixture(run: (f: GitHubAppFixture) => Promise<void>) {
  const f = await openGitHubAppFixture();
  try {
    await run(f);
  } finally {
    const owned = connections.splice(0);
    await f.pgDatabase.query(
      `delete from bakery.integration_deliveries where subscription_id in (
         select id from bakery.integration_event_subscriptions
          where connection_id = any($1::uuid[]))`,
      [owned],
    );
    for (
      const table of [
        "integration_event_subscription_sources",
        "integration_event_subscriptions",
        "integration_grants",
      ]
    ) {
      await f.pgDatabase.query(
        `delete from bakery.${table} where connection_id = any($1::uuid[])`,
        [owned],
      );
    }
    const secrets = storedSecrets.splice(0);
    await f.pgDatabase.query(
      "delete from bakery.integration_destinations where secret_version_id in (select id from bakery.secret_versions where secret_id = any($1::uuid[]))",
      [secrets],
    );
    await f.pgDatabase.query(
      "delete from bakery.integration_resources where secret_id = any($1::uuid[])",
      [secrets],
    );
    await f.pgDatabase.query(
      "update bakery.secrets set active_version_id = null where id = any($1::uuid[])",
      [secrets],
    );
    await f.pgDatabase.query(
      "delete from bakery.secret_versions where secret_id = any($1::uuid[])",
      [secrets],
    );
    await f.pgDatabase.query(
      "delete from bakery.secrets where id = any($1::uuid[])",
      [secrets],
    );
    await f.finish();
  }
}

async function storedSecret(
  f: GitHubAppFixture,
  organizationId: string,
  provider = "signing",
): Promise<string> {
  const secretId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  storedSecrets.push(secretId);
  await f.pgDatabase.query(
    "insert into bakery.secrets (id, organization_id, name, provider) values ($1, $2, $3, $4)",
    [secretId, organizationId, `Export signing ${secretId}`, provider],
  );
  await f.pgDatabase.query(
    `insert into bakery.secret_versions (
       id, organization_id, secret_id, revision, ciphertext, nonce, key_id,
       created_by
     ) values ($1, $2, $3, 1, '\\x00', '\\x00', 'test-key', $4)`,
    [versionId, organizationId, secretId, f.adminId],
  );
  await f.pgDatabase.query(
    "update bakery.secrets set active_version_id = $2 where id = $1",
    [secretId, versionId],
  );
  return secretId;
}

const ACTION = "webhooks.event.deliver";

type Setup = {
  app: Awaited<ReturnType<typeof pendingConnection>>["app"];
  connectionId: string;
  path: string;
  sources: string[];
  destinationId: string;
  headers: (extra?: Record<string, string>) => Record<string, string>;
};

async function setup(
  f: GitHubAppFixture,
  app?: Setup["app"],
): Promise<Setup> {
  const { connectionId, app: registered } = await pendingConnection(f, { app });
  connections.push(connectionId);
  const headers = (extra: Record<string, string> = {}) => ({
    "Bakery-Organization-Id": f.organizationId,
    "Idempotency-Key": crypto.randomUUID(),
    ...extra,
  });
  const secretId = await storedSecret(f, f.organizationId);
  const destination = await call(
    f,
    "POST",
    `${connectionsPath}/${connectionId}/destinations`,
    f.adminCookie,
    {
      body: {
        displayName: "Audit receiver",
        url: "https://receiver.example.com/hooks/bakery",
        secretId,
      },
      headers: headers(),
    },
  );
  assertEquals(destination.status, 201, await destination.clone().text());
  const resources = await f.pgDatabase.query<{ id: string }>(
    `select id from bakery.integration_resources
      where connection_id = $1 and kind <> 'webhook_endpoint'
      order by id limit 2`,
    [connectionId],
  );
  assertEquals(resources.rows.length, 2);
  return {
    app: registered,
    connectionId,
    path: `${connectionsPath}/${connectionId}/subscriptions`,
    sources: resources.rows.map((row) => row.id),
    destinationId: (await destination.json()).id,
    headers,
  };
}

function createBody(s: Setup, senderPrincipalId: string) {
  return {
    sourceResourceIds: s.sources,
    eventTypes: ["issue.opened", "issue.closed"],
    projectionId: "default",
    destinationResourceId: s.destinationId,
    actionId: ACTION,
    actionVersion: 1,
    senderPrincipalId,
  };
}

async function makeExportable(f: GitHubAppFixture, s: Setup) {
  await f.pgDatabase.query(
    "update bakery.integration_connections set status = 'enabled' where id = $1",
    [s.connectionId],
  );
  await f.pgDatabase.query(
    `update bakery.integration_installations set status = 'enabled'
      where id = (select installation_id from bakery.integration_connections where id = $1)`,
    [s.connectionId],
  );
  await f.pgDatabase.query(
    "update bakery.integration_resources set selected = true, available = true where id = any($1::uuid[])",
    [s.sources],
  );
}

async function grantSender(f: GitHubAppFixture, s: Setup) {
  await f.pgDatabase.query(
    `insert into bakery.integration_grants (
       id, organization_id, connection_id, subject_type, subject_principal_id,
       direction, capability, action_version, resource_id, granted_by
     ) values ($1, $2, $3, 'principal', $4, 'out_of_bakery', $5, 1, $6, $4)`,
    [
      crypto.randomUUID(),
      f.organizationId,
      s.connectionId,
      f.adminId,
      ACTION,
      s.destinationId,
    ],
  );
}

test("an Admin creates a disabled subscription over many sources, and members read it", async () => {
  await withFixture(async (f) => {
    const s = await setup(f);
    const body = createBody(s, f.adminId);

    const forbidden = await call(f, "POST", s.path, f.developerCookie, {
      body,
      headers: s.headers(),
    });
    assertEquals(forbidden.status, 403, await forbidden.clone().text());

    const created = await call(f, "POST", s.path, f.adminCookie, {
      body,
      headers: s.headers(),
    });
    assertEquals(created.status, 201, await created.clone().text());
    const subscription = await created.json();
    assertEquals(subscription.enabled, false);
    assertEquals(subscription.sourceResourceIds, [...s.sources].sort());
    assertEquals(subscription.eventTypes, ["issue.opened", "issue.closed"]);
    assertEquals(subscription.destinationResourceId, s.destinationId);
    assertEquals(subscription.senderPrincipalId, f.adminId);
    assertEquals(subscription.lastDeliveryStatus, "none");
    assertEquals(subscription.archivedAt, null);

    const listed = await call(f, "GET", s.path, f.developerCookie, {
      headers: { "Bakery-Organization-Id": f.organizationId },
    });
    assertEquals(listed.status, 200, await listed.clone().text());
    assertEquals(
      (await listed.json()).items.map((item: { id: string }) => item.id),
      [subscription.id],
    );
    const read = await call(
      f,
      "GET",
      `${s.path}/${subscription.id}`,
      f.developerCookie,
      { headers: { "Bakery-Organization-Id": f.organizationId } },
    );
    assertEquals(read.status, 200, await read.clone().text());
    assertEquals(await read.json(), subscription);

    const events = await f.pgDatabase.query<{ count: number }>(
      "select count(*)::int as count from bakery.domain_events where event_type = 'integration.subscription_changed' and aggregate_id = $1",
      [subscription.id],
    );
    assertEquals(events.rows[0]!.count, 1);
  });
});

test("a subscription naming another connection's resources or a non-member sender is refused", async () => {
  await withFixture(async (f) => {
    const s = await setup(f);
    const other = await setup(f, s.app);
    const cases = [
      { ...createBody(s, f.adminId), sourceResourceIds: other.sources },
      {
        ...createBody(s, f.adminId),
        destinationResourceId: other.destinationId,
      },
      { ...createBody(s, f.adminId), sourceResourceIds: [s.destinationId] },
      { ...createBody(s, crypto.randomUUID()) },
    ];
    for (const body of cases) {
      const refused = await call(f, "POST", s.path, f.adminCookie, {
        body,
        headers: s.headers(),
      });
      assertEquals(refused.status, 422, await refused.clone().text());
    }
    const rows = await f.pgDatabase.query<{ count: number }>(
      "select count(*)::int as count from bakery.integration_event_subscriptions where connection_id = $1",
      [s.connectionId],
    );
    assertEquals(rows.rows[0]!.count, 0);
  });
});

test("activation is refused until the sender holds the exact destination grant", async () => {
  await withFixture(async (f) => {
    const s = await setup(f);
    const created = await call(f, "POST", s.path, f.adminCookie, {
      body: createBody(s, f.adminId),
      headers: s.headers(),
    });
    assertEquals(created.status, 201, await created.clone().text());
    const subscription = await created.json();
    const patch = (version: number, change: Record<string, unknown>) =>
      call(f, "PATCH", `${s.path}/${subscription.id}`, f.adminCookie, {
        body: change,
        headers: s.headers({ "If-Match": versionTag(version) }),
      });

    await makeExportable(f, s);
    const ungranted = await patch(subscription.version, { enabled: true });
    assertEquals(ungranted.status, 422, await ungranted.clone().text());

    await grantSender(f, s);
    const stale = await patch(subscription.version + 2, { enabled: true });
    assertEquals(stale.status, 412, await stale.clone().text());
    const active = await patch(subscription.version, { enabled: true });
    assertEquals(active.status, 200, await active.clone().text());
    const enabled = await active.json();
    assertEquals(enabled.enabled, true);
    assertEquals(enabled.policyRevision, subscription.policyRevision + 1);
    const status = await f.pgDatabase.query<{ status: string }>(
      "select status from bakery.integration_event_subscriptions where id = $1",
      [subscription.id],
    );
    assertEquals(status.rows[0]!.status, "active");

    const empty = await patch(enabled.version, {});
    assertEquals(empty.status, 422, await empty.clone().text());

    const narrowed = await patch(enabled.version, {
      sourceResourceIds: [s.sources[0]],
      eventTypes: ["issue.closed"],
    });
    assertEquals(narrowed.status, 200, await narrowed.clone().text());
    const fewer = await narrowed.json();
    assertEquals(fewer.sourceResourceIds, [s.sources[0]]);
    assertEquals(fewer.eventTypes, ["issue.closed"]);
    assertEquals(fewer.policyRevision, enabled.policyRevision + 1);

    const developer = await call(
      f,
      "PATCH",
      `${s.path}/${subscription.id}`,
      f.developerCookie,
      {
        body: { enabled: false },
        headers: s.headers({ "If-Match": versionTag(fewer.version) }),
      },
    );
    assertEquals(developer.status, 403, await developer.clone().text());

    const archived = await patch(fewer.version, { archived: true });
    assertEquals(archived.status, 200, await archived.clone().text());
    const retired = await archived.json();
    assertEquals(retired.enabled, false);
    assertEquals(retired.archivedAt === null, false);
    const again = await patch(retired.version, { enabled: true });
    assertEquals(again.status, 409, await again.clone().text());
  });
});

test("another organization cannot read or change a connection's subscriptions", async () => {
  await withFixture(async (f) => {
    const s = await setup(f);
    const other = await secondOrganization(f);
    const created = await call(f, "POST", s.path, f.adminCookie, {
      body: createBody(s, f.adminId),
      headers: s.headers(),
    });
    assertEquals(created.status, 201, await created.clone().text());
    const subscription = await created.json();
    const listed = await call(f, "GET", s.path, f.adminCookie, {
      headers: { "Bakery-Organization-Id": other },
    });
    assertEquals(listed.status, 404, await listed.clone().text());
    const read = await call(
      f,
      "GET",
      `${s.path}/${subscription.id}`,
      f.adminCookie,
      { headers: { "Bakery-Organization-Id": other } },
    );
    assertEquals(read.status, 404, await read.clone().text());
  });
});

test("activation needs a grant on the subscription's action version", async () => {
  await withFixture(async (f) => {
    const s = await setup(f);
    const created = await call(f, "POST", s.path, f.adminCookie, {
      body: { ...createBody(s, f.adminId), actionVersion: 7 },
      headers: s.headers(),
    });
    assertEquals(created.status, 201, await created.clone().text());
    const subscription = await created.json();
    await makeExportable(f, s);
    await grantSender(f, s);
    const refused = await call(
      f,
      "PATCH",
      `${s.path}/${subscription.id}`,
      f.adminCookie,
      {
        body: { enabled: true },
        headers: s.headers({ "If-Match": versionTag(subscription.version) }),
      },
    );
    assertEquals(refused.status, 422, await refused.clone().text());
  });
});

test("a subscription with delivery history keeps its destination", async () => {
  await withFixture(async (f) => {
    const s = await setup(f);
    const second = await call(
      f,
      "POST",
      `${connectionsPath}/${s.connectionId}/destinations`,
      f.adminCookie,
      {
        body: {
          displayName: "Second receiver",
          url: "https://second.example.com/hooks/bakery",
          secretId: await storedSecret(f, f.organizationId),
        },
        headers: s.headers(),
      },
    );
    assertEquals(second.status, 201, await second.clone().text());
    const otherDestination = (await second.json()).id;
    const created = await call(f, "POST", s.path, f.adminCookie, {
      body: createBody(s, f.adminId),
      headers: s.headers(),
    });
    const subscription = await created.json();
    const move = (version: number) =>
      call(f, "PATCH", `${s.path}/${subscription.id}`, f.adminCookie, {
        body: { destinationResourceId: otherDestination },
        headers: s.headers({ "If-Match": versionTag(version) }),
      });
    await f.pgDatabase.query(
      `insert into bakery.integration_deliveries (
         id, organization_id, subscription_id, destination_id, source_event_id,
         event_kind, attempt, delivery_identity, payload_digest, status,
         acknowledgement_state, created_at, updated_at, version
       ) values ($1::uuid, $2, $3, $4, 'evt-history', 'issue.opened', 1, $1::text,
         'digest', 'confirmed', 'acknowledged', now(), now(), 1)`,
      [crypto.randomUUID(), f.organizationId, subscription.id, s.destinationId],
    );
    const refused = await move(subscription.version);
    assertEquals(refused.status, 409, await refused.clone().text());
  });
});
