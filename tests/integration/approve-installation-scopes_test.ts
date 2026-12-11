import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { activateDeployedIntegrations } from "../../apps/server/src/modules/catalog/integration-gate.ts";
import { deployedIntegrations } from "../../apps/server/src/modules/catalog/integration-gate-registry.ts";
import { createPostgresAuthorityPort } from "../../apps/server/src/modules/catalog/authority-snapshot-postgres.ts";
import { call } from "../helpers/installation-settings.ts";
import {
  enabledConnection,
  type GitHubAppFixture,
  installationsPath,
  openGitHubAppFixture,
  readInstallations,
} from "../helpers/github-app-registration.ts";

async function withFixture(run: (f: GitHubAppFixture) => Promise<void>) {
  const f = await openGitHubAppFixture();
  try {
    await run(f);
  } finally {
    await f.finish();
  }
}

async function connected(f: GitHubAppFixture) {
  const connection = await enabledConnection(f);
  const row = await f.pgDatabase.query<
    { installation_id: string; created_by: string }
  >(
    `select installation_id, created_by from bakery.integration_connections
      where id = $1`,
    [connection.connectionId],
  );
  return { ...connection, ...row.rows[0]! };
}

function approve(
  f: GitHubAppFixture,
  id: string,
  approvedScopes: string[],
  version: number | null,
) {
  return call(f, "PATCH", `${installationsPath}/${id}`, f.adminCookie, {
    body: { approvedScopes },
    headers: {
      "Idempotency-Key": crypto.randomUUID(),
      ...(version === null ? {} : { "If-Match": `"${version}"` }),
    },
  });
}

async function current(f: GitHubAppFixture, id: string) {
  const response = await readInstallations(f, { id });
  assertEquals(response.status, 200, await response.clone().text());
  return await response.json() as { version: number; approvedScopes: string[] };
}

async function snapshotScopes(
  f: GitHubAppFixture,
  c: Awaited<ReturnType<typeof connected>>,
) {
  const port = createPostgresAuthorityPort(
    f.pgDatabase,
    activateDeployedIntegrations(deployedIntegrations),
  );
  const snapshot = await port.load({
    organizationId: f.organizationId,
    actorRef: c.created_by,
    connectionId: c.connectionId,
    resourceId: c.selected[0]!.id,
  });
  return snapshot?.install.approvedScopes;
}

test("an installation administrator approves events:subscribe and the authority snapshot carries it", async () => {
  await withFixture(async (f) => {
    const c = await connected(f);
    const before = await current(f, c.installation_id);
    assertEquals(before.approvedScopes, []);
    assertEquals(await snapshotScopes(f, c), []);

    const approved = await approve(
      f,
      c.installation_id,
      ["events:subscribe"],
      before.version,
    );
    assertEquals(approved.status, 200, await approved.clone().text());
    const body = await approved.json();
    assertEquals(body.approvedScopes, ["events:subscribe"]);
    assertEquals(body.version, before.version + 1);
    assertEquals(await snapshotScopes(f, c), ["events:subscribe"]);

    const withdrawn = await approve(f, c.installation_id, [], body.version);
    assertEquals(withdrawn.status, 200, await withdrawn.clone().text());
    assertEquals((await withdrawn.json()).approvedScopes, []);
    assertEquals(await snapshotScopes(f, c), []);
  });
});

test("a scope the provider does not declare cannot be approved", async () => {
  await withFixture(async (f) => {
    const c = await connected(f);
    const before = await current(f, c.installation_id);
    for (const scope of ["tasks:read", "not-a-scope"]) {
      const refused = await approve(
        f,
        c.installation_id,
        [scope],
        before.version,
      );
      assertEquals(refused.status, 422, await refused.clone().text());
    }
    assertEquals((await current(f, c.installation_id)).approvedScopes, []);
  });
});

test("a scope only another provider declares cannot be approved", async () => {
  await withFixture(async (f) => {
    const c = await connected(f);
    await f.pgDatabase.query(
      "update bakery.integration_installations set provider = 'slack' where id = $1",
      [c.installation_id],
    );
    const before = await current(f, c.installation_id);
    const refused = await approve(
      f,
      c.installation_id,
      ["events:subscribe"],
      before.version,
    );
    assertEquals(refused.status, 422, await refused.clone().text());
    assertEquals((await current(f, c.installation_id)).approvedScopes, []);
  });
});

test("an approval needs the current version", async () => {
  await withFixture(async (f) => {
    const c = await connected(f);
    const before = await current(f, c.installation_id);
    const missing = await approve(
      f,
      c.installation_id,
      ["events:subscribe"],
      null,
    );
    assertEquals(missing.status, 428, await missing.clone().text());
    const stale = await approve(
      f,
      c.installation_id,
      ["events:subscribe"],
      before.version + 5,
    );
    assertEquals(stale.status, 412, await stale.clone().text());
    assertEquals((await current(f, c.installation_id)).approvedScopes, []);
  });
});
