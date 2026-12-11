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

async function withFixture(run: (f: GitHubAppFixture) => Promise<void>) {
  const f = await openGitHubAppFixture();
  try {
    await run(f);
  } finally {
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

test("an Admin creates, lists, renames, disables and archives an export destination", async () => {
  await withFixture(async (f) => {
    const { connectionId } = await pendingConnection(f);
    const path = `${connectionsPath}/${connectionId}/destinations`;
    const headers = (extra: Record<string, string> = {}) => ({
      "Bakery-Organization-Id": f.organizationId,
      "Idempotency-Key": crypto.randomUUID(),
      ...extra,
    });
    const secretId = await storedSecret(f, f.organizationId);
    const body = {
      displayName: "Audit receiver",
      url: "https://receiver.example.com/hooks/bakery",
      secretId,
    };

    const forbidden = await call(f, "POST", path, f.developerCookie, {
      body,
      headers: headers(),
    });
    assertEquals(forbidden.status, 403, await forbidden.clone().text());

    const created = await call(f, "POST", path, f.adminCookie, {
      body,
      headers: headers(),
    });
    assertEquals(created.status, 201, await created.clone().text());
    const destination = await created.json();
    assertEquals(destination.kind, "webhook_endpoint");
    assertEquals(destination.displayName, "Audit receiver");
    assertEquals(destination.enabled, true);
    assertEquals(JSON.stringify(destination).includes(secretId), false);

    const stored = await f.pgDatabase.query<
      { origin: string; path: string; status: string }
    >(
      "select origin, path, status from bakery.integration_destinations where id = $1",
      [destination.id],
    );
    assertEquals(stored.rows[0], {
      origin: "https://receiver.example.com",
      path: "/hooks/bakery",
      status: "active",
    });

    const duplicate = await call(f, "POST", path, f.adminCookie, {
      body,
      headers: headers(),
    });
    assertEquals(duplicate.status, 409, await duplicate.clone().text());

    const listed = await call(f, "GET", path, f.developerCookie, {
      headers: { "Bakery-Organization-Id": f.organizationId },
    });
    assertEquals(listed.status, 200, await listed.clone().text());
    assertEquals(
      (await listed.json()).items.map((item: { id: string }) => item.id),
      [destination.id],
    );

    const patch = (version: number, change: Record<string, unknown>) =>
      call(f, "PATCH", `${path}/${destination.id}`, f.adminCookie, {
        body: change,
        headers: headers({ "If-Match": versionTag(version) }),
      });
    const stale = await patch(destination.version + 3, { enabled: false });
    assertEquals(stale.status, 412, await stale.clone().text());
    const disabled = await patch(destination.version, {
      displayName: "Audit receiver (paused)",
      enabled: false,
    });
    assertEquals(disabled.status, 200, await disabled.clone().text());
    const paused = await disabled.json();
    assertEquals(paused.displayName, "Audit receiver (paused)");
    assertEquals(paused.enabled, false);
    const pausedRow = await f.pgDatabase.query<{ status: string }>(
      "select status from bakery.integration_destinations where id = $1",
      [destination.id],
    );
    assertEquals(pausedRow.rows[0]!.status, "disabled");

    const archived = await patch(paused.version, { archived: true });
    assertEquals(archived.status, 200, await archived.clone().text());
    const tombstone = await f.pgDatabase.query<
      { status: string; tombstoned: boolean }
    >(
      "select status, tombstoned_at is not null as tombstoned from bakery.integration_destinations where id = $1",
      [destination.id],
    );
    assertEquals(tombstone.rows[0], { status: "tombstoned", tombstoned: true });
    const again = await patch((await archived.json()).version, {
      enabled: true,
    });
    assertEquals(again.status, 409, await again.clone().text());

    const readded = await call(f, "POST", path, f.adminCookie, {
      body,
      headers: headers(),
    });
    assertEquals(readded.status, 201, await readded.clone().text());
    const replacement = await readded.json();
    assertEquals(replacement.enabled, true);
    assertEquals(replacement.id === destination.id, false);

    const developerPatch = await call(
      f,
      "PATCH",
      `${path}/${replacement.id}`,
      f.developerCookie,
      {
        body: { enabled: false },
        headers: headers({ "If-Match": versionTag(replacement.version) }),
      },
    );
    assertEquals(
      developerPatch.status,
      403,
      await developerPatch.clone().text(),
    );
  });
});

test("a destination address that is not a fixed public https endpoint is refused", async () => {
  await withFixture(async (f) => {
    const { connectionId } = await pendingConnection(f);
    const path = `${connectionsPath}/${connectionId}/destinations`;
    const secretId = await storedSecret(f, f.organizationId);
    for (
      const url of [
        "http://receiver.example.com/hook",
        "https://user:pass@receiver.example.com/hook",
        "https://receiver.example.com/hook#part",
        "https://receiver.example.com:8443/hook",
        "https://receiver.example.com/hook?token=1",
        "https://receiver.example.com/hook?",
        "https://receiver.example.com/hook#",
        "https://receiver.example.com/100%",
        "https://receiver.example.com/%E0%A4%A",
        "https://receiver.example.com/%7Bevent%7D",
        "https://receiver.example.com/{event}",
        "https://127.0.0.1/hook",
        "https://10.1.2.3/hook",
        "https://[::1]/hook",
        "https://169.254.169.254/latest",
        "not a url",
      ]
    ) {
      const refused = await call(f, "POST", path, f.adminCookie, {
        body: { displayName: "Bad", url, secretId },
        headers: {
          "Bakery-Organization-Id": f.organizationId,
          "Idempotency-Key": crypto.randomUUID(),
        },
      });
      assertEquals(refused.status, 422, `${url}: ${await refused.text()}`);
    }
    const rows = await f.pgDatabase.query<{ count: number }>(
      "select count(*)::int as count from bakery.integration_destinations where connection_id = $1",
      [connectionId],
    );
    assertEquals(rows.rows[0]!.count, 0);
  });
});

test("a removed connection takes no new destination", async () => {
  await withFixture(async (f) => {
    const { connectionId } = await pendingConnection(f);
    const secretId = await storedSecret(f, f.organizationId);
    await f.pgDatabase.query(
      "update bakery.integration_connections set status = 'revoked' where id = $1",
      [connectionId],
    );
    const refused = await call(
      f,
      "POST",
      `${connectionsPath}/${connectionId}/destinations`,
      f.adminCookie,
      {
        body: {
          displayName: "Receiver",
          url: "https://receiver.example.com/hook",
          secretId,
        },
        headers: {
          "Bakery-Organization-Id": f.organizationId,
          "Idempotency-Key": crypto.randomUUID(),
        },
      },
    );
    assertEquals(refused.status, 404, await refused.clone().text());
  });
});

test("a revoked or expired secret cannot back a new destination", async () => {
  await withFixture(async (f) => {
    const { connectionId } = await pendingConnection(f);
    const path = `${connectionsPath}/${connectionId}/destinations`;
    const create = (secretId: string) =>
      call(f, "POST", path, f.adminCookie, {
        body: {
          displayName: "Receiver",
          url: "https://receiver.example.com/hook",
          secretId,
        },
        headers: {
          "Bakery-Organization-Id": f.organizationId,
          "Idempotency-Key": crypto.randomUUID(),
        },
      });
    const revoked = await storedSecret(f, f.organizationId);
    await f.pgDatabase.query(
      "update bakery.secrets set revoked_at = now() where id = $1",
      [revoked],
    );
    const refusedRevoked = await create(revoked);
    assertEquals(
      refusedRevoked.status,
      422,
      await refusedRevoked.clone().text(),
    );
    const expired = await storedSecret(f, f.organizationId);
    await f.pgDatabase.query(
      "update bakery.secrets set expires_at = now() - interval '1 hour' where id = $1",
      [expired],
    );
    const refusedExpired = await create(expired);
    assertEquals(
      refusedExpired.status,
      422,
      await refusedExpired.clone().text(),
    );
    const current = await storedSecret(f, f.organizationId);
    const accepted = await create(current);
    assertEquals(accepted.status, 201, await accepted.clone().text());
  });
});

test("only a signing secret can back a destination", async () => {
  await withFixture(async (f) => {
    const { connectionId } = await pendingConnection(f);
    const path = `${connectionsPath}/${connectionId}/destinations`;
    const credential = await storedSecret(f, f.organizationId, "github");
    const refused = await call(f, "POST", path, f.adminCookie, {
      body: {
        displayName: "Receiver",
        url: "https://receiver.example.com/hook",
        secretId: credential,
      },
      headers: {
        "Bakery-Organization-Id": f.organizationId,
        "Idempotency-Key": crypto.randomUUID(),
      },
    });
    assertEquals(refused.status, 422, await refused.clone().text());
    const signing = await storedSecret(f, f.organizationId);
    const accepted = await call(f, "POST", path, f.adminCookie, {
      body: {
        displayName: "Receiver",
        url: "https://receiver.example.com/hook",
        secretId: signing,
      },
      headers: {
        "Bakery-Organization-Id": f.organizationId,
        "Idempotency-Key": crypto.randomUUID(),
      },
    });
    assertEquals(accepted.status, 201, await accepted.clone().text());
  });
});

test("another organization's secret or connection cannot back a destination", async () => {
  await withFixture(async (f) => {
    const { connectionId } = await pendingConnection(f);
    const path = `${connectionsPath}/${connectionId}/destinations`;
    const other = await secondOrganization(f);
    const foreignSecret = await storedSecret(f, other);
    const withForeignSecret = await call(f, "POST", path, f.adminCookie, {
      body: {
        displayName: "Receiver",
        url: "https://receiver.example.com/hook",
        secretId: foreignSecret,
      },
      headers: {
        "Bakery-Organization-Id": f.organizationId,
        "Idempotency-Key": crypto.randomUUID(),
      },
    });
    assertEquals(
      withForeignSecret.status,
      422,
      await withForeignSecret.clone().text(),
    );

    const ownSecret = await storedSecret(f, other);
    const foreignConnection = await call(f, "POST", path, f.adminCookie, {
      body: {
        displayName: "Receiver",
        url: "https://receiver.example.com/hook",
        secretId: ownSecret,
      },
      headers: {
        "Bakery-Organization-Id": other,
        "Idempotency-Key": crypto.randomUUID(),
      },
    });
    assertEquals(
      foreignConnection.status,
      404,
      await foreignConnection.clone().text(),
    );
    const listed = await call(f, "GET", path, f.adminCookie, {
      headers: { "Bakery-Organization-Id": other },
    });
    assertEquals(listed.status, 404, await listed.clone().text());
  });
});
