import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { openSecretsFixture } from "../helpers/secrets.ts";
import { createDestinationSecretReader } from "../../apps/server/src/modules/integrations/event-export-secret.ts";

test("a signing secret made through the secrets API is never sent to a provider and opens for the export signer", async () => {
  const f = await openSecretsFixture();
  try {
    const value = `${crypto.randomUUID()}${crypto.randomUUID()}`;
    const created = await f.request("/v1/secrets", {
      applicationId: f.applicationId,
      name: "Export signing key",
      provider: "signing",
      value,
    }, crypto.randomUUID());
    assertEquals(created.status, 201, await created.clone().text());
    assertEquals(f.calls(), 0);
    const { id } = await created.json() as { id: string };
    const version = await f.fixture.pgDatabase.query<{ id: string }>(
      `select active_version_id as id from bakery.secrets where id = $1`,
      [id],
    );
    const read = createDestinationSecretReader(f.fixture.pgDatabase, f.key);
    assertEquals(await read(version.rows[0]!.id), value);
    assertEquals(await read(crypto.randomUUID()), "");
  } finally {
    await f.cleanup();
  }
});

async function storedFor(f: Awaited<ReturnType<typeof openSecretsFixture>>) {
  const value = crypto.randomUUID();
  const created = await f.request("/v1/secrets", {
    applicationId: f.applicationId,
    name: `Export signing key ${crypto.randomUUID().slice(0, 8)}`,
    provider: "signing",
    value,
  }, crypto.randomUUID());
  assertEquals(created.status, 201, await created.clone().text());
  const { id } = await created.json() as { id: string };
  const version = await f.fixture.pgDatabase.query<{ id: string }>(
    `select active_version_id as id from bakery.secrets where id = $1`,
    [id],
  );
  return { id, value, pinned: version.rows[0]!.id };
}

test("a rotated secret signs with its new value, not the version a destination pinned", async () => {
  const f = await openSecretsFixture();
  try {
    const stored = await storedFor(f);
    const rotatedValue = crypto.randomUUID();
    const rotated = await f.request(
      `/v1/secrets/${stored.id}/versions`,
      {
        applicationId: f.applicationId,
        value: rotatedValue,
      },
      crypto.randomUUID(),
      f.organizationId,
      { ifMatch: '"v1"' },
    );
    assertEquals(rotated.status, 201, await rotated.clone().text());
    const read = createDestinationSecretReader(f.fixture.pgDatabase, f.key);
    assertEquals(await read(stored.pinned), rotatedValue);
  } finally {
    await f.cleanup();
  }
});

test("a revoked or expired secret no longer opens for the export signer", async () => {
  const f = await openSecretsFixture();
  try {
    const read = createDestinationSecretReader(f.fixture.pgDatabase, f.key);
    const revoked = await storedFor(f);
    const deleted = await f.request(
      `/v1/secrets/${revoked.id}`,
      {
        applicationId: f.applicationId,
      },
      crypto.randomUUID(),
      f.organizationId,
      {
        method: "DELETE",
        ifMatch: '"v1"',
      },
    );
    assertEquals(deleted.status, 204, await deleted.clone().text());
    assertEquals(await read(revoked.pinned), "");

    const expired = await storedFor(f);
    assertEquals(await read(expired.pinned), expired.value);
    await f.fixture.pgDatabase.query(
      `update bakery.secrets set expires_at = now() - interval '1 hour' where id = $1`,
      [expired.id],
    );
    assertEquals(await read(expired.pinned), "");

    const versionExpired = await storedFor(f);
    await f.fixture.pgDatabase.query(
      `update bakery.secret_versions set expires_at = now() - interval '1 hour' where secret_id = $1`,
      [versionExpired.id],
    );
    assertEquals(await read(versionExpired.pinned), "");
  } finally {
    await f.cleanup();
  }
});

test("a signing secret shorter than 32 bytes is refused before anything is stored", async () => {
  const f = await openSecretsFixture();
  try {
    const refused = await f.request("/v1/secrets", {
      applicationId: f.applicationId,
      name: "Short signing key",
      provider: "signing",
      value: "too-short",
    }, crypto.randomUUID());
    assertEquals(refused.status, 422, await refused.clone().text());
    const problem = await refused.json() as { issues?: { code: string }[] };
    assertEquals(problem.issues?.map((issue) => issue.code), [
      "signing_secret_too_short",
    ]);
    assertEquals(f.calls(), 0);
    const stored = await f.fixture.pgDatabase.query(
      `select 1 from bakery.secrets where name = 'Short signing key'`,
    );
    assertEquals(stored.rows.length, 0);
  } finally {
    await f.cleanup();
  }
});

test("a signing secret takes no allowed actions and has its own size limit", async () => {
  const f = await openSecretsFixture();
  try {
    const value = `${crypto.randomUUID()}${crypto.randomUUID()}`;
    for (const action of ["model.inference", "identity.read"]) {
      const refused = await f.request("/v1/secrets", {
        applicationId: f.applicationId,
        name: `Granted ${action}`,
        provider: "signing",
        value,
        allowedPrincipalIds: [f.principalId],
        allowedActions: [action],
      }, crypto.randomUUID());
      assertEquals(refused.status, 422, await refused.clone().text());
      await refused.body?.cancel();
    }
    const stored = await storedFor(f);
    for (const action of ["model.inference", "identity.read"]) {
      const patched = await f.request(
        `/v1/secrets/${stored.id}`,
        {
          applicationId: f.applicationId,
          allowedPrincipalIds: [f.principalId],
          allowedActions: [action],
        },
        crypto.randomUUID(),
        f.organizationId,
        {
          method: "PATCH",
          ifMatch: '"v1"',
        },
      );
      assertEquals(patched.status, 422, await patched.clone().text());
      await patched.body?.cancel();
    }
    const tooLong = await f.request(
      `/v1/secrets/${stored.id}/versions`,
      {
        applicationId: f.applicationId,
        value: "z1".repeat(2500),
      },
      crypto.randomUUID(),
      f.organizationId,
      { ifMatch: '"v1"' },
    );
    assertEquals(tooLong.status, 400, await tooLong.clone().text());
    const problem = await tooLong.json() as {
      code?: string;
      issues?: { code: string; path: string[] }[];
    };
    assertEquals(problem.code, "MALFORMED_REQUEST");
    assertEquals(
      problem.issues?.every((issue) => issue.path.join(".") === "value"),
      true,
    );
    assertEquals(
      problem.issues?.some((issue) => issue.code === "too_big"),
      true,
    );
    assertEquals(f.calls(), 0);
  } finally {
    await f.cleanup();
  }
});
