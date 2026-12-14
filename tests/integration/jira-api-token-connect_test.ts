import { makeTempDir } from "../helpers/temp.ts";
import { writeFile } from "node:fs/promises";
import { test } from "node:test";
import { assert, assertEquals, assertFalse } from "../helpers/assert.ts";
import {
  call,
  openInstallationFixture,
} from "../helpers/installation-settings.ts";
import { JIRA_PROVIDER_IDENTITY } from "../../apps/server/src/modules/integrations/registry.ts";
import { openInstallationSecret } from "../../apps/server/src/modules/secrets/installation-secrets.ts";

const SITE = "https://acme.atlassian.net";
const HOST = "acme.atlassian.net";
const EMAIL = "ada@example.com";
const TOKEN = "ATATT-first-secret-token";
const NEW_TOKEN = "ATATT-second-secret-token";
const basic = (token: string) => `Basic ${btoa(`${EMAIL}:${token}`)}`;

type JiraCall = { url: string; authorization: string | null };

function fakeJira() {
  const calls: JiraCall[] = [];
  const state = { accepted: [TOKEN], status: 200 };
  const fetcher = (input: URL, init: RequestInit) => {
    const authorization = new Headers(init.headers).get("authorization");
    calls.push({ url: input.href, authorization });
    if (input.host !== HOST) {
      return Promise.resolve(new Response("", { status: 404 }));
    }
    if (state.status !== 200) {
      return Promise.resolve(new Response("{}", { status: state.status }));
    }
    const ok = state.accepted.some((token) => authorization === basic(token));
    return Promise.resolve(
      ok
        ? Response.json({ displayName: "Ada Lovelace", accountId: "5b10" })
        : new Response("{}", { status: 401 }),
    );
  };
  return { calls, state, fetcher };
}

async function open(jira: ReturnType<typeof fakeJira>) {
  const directory = await makeTempDir({ prefix: "bakery-jira-connect-" });
  const file = `${directory}/key`;
  await writeFile(file, crypto.getRandomValues(new Uint8Array(32)), {
    mode: 0o600,
  });
  const secretsKey = { file, keyId: "jira-connect-key-v1" };
  const fixture = await openInstallationFixture(true, {
    secretsKey,
    oauth2Fetch: jira.fetcher,
  });
  await clear(fixture);
  return { fixture, secretsKey };
}

type Opened = Awaited<ReturnType<typeof open>>;

async function clear(fixture: Opened["fixture"]) {
  const pg = fixture.pgDatabase;
  await pg.query(
    "delete from bakery.integration_connections where provider = 'jira'",
  );
  await pg.query(
    "delete from bakery.integration_installations where provider = 'jira'",
  );
  await pg.query(
    "delete from bakery.integration_app_registrations where provider = 'jira'",
  );
  await pg.query(
    "update bakery.secrets set active_version_id = null where provider = 'jira'",
  );
  await pg.query(
    "delete from bakery.secret_versions where secret_id in (select id from bakery.secrets where provider = 'jira')",
  );
  await pg.query("delete from bakery.secrets where provider = 'jira'");
}

const headers = (o: Opened, extra: Record<string, string> = {}) => ({
  "Bakery-Organization-Id": o.fixture.organizationId,
  ...extra,
});

function connect(
  o: Opened,
  credentials: Record<string, string>,
  cookie = o.fixture.adminCookie,
  key: string = crypto.randomUUID(),
) {
  return call(o.fixture, "POST", "/v1/integration-connections", cookie, {
    body: {
      providerId: JIRA_PROVIDER_IDENTITY.uuid,
      name: "Acme Jira",
      settings: {},
      credentials,
    },
    headers: headers(o, { "Idempotency-Key": key }),
  });
}

const good = { site: SITE, email: EMAIL, api_token: TOKEN };

type Connection = {
  id: string;
  provider: string;
  status: string;
  health: string;
  version: number;
  externalAccountId: string;
  config: Record<string, unknown>;
};

async function read(o: Opened, id: string) {
  const response = await call(
    o.fixture,
    "GET",
    `/v1/integration-connections/${id}`,
    o.fixture.adminCookie,
    { headers: headers(o) },
  );
  assertEquals(response.status, 200);
  return await response.json() as Connection;
}

async function sealed(o: Opened, connectionId: string) {
  const row = (await o.fixture.pgDatabase.query<
    { secretId: string | null; login: string; revision: number }
  >(
    `select installation.credential_secret_id as "secretId",
       installation.account_login as login,
       installation.authorization_revision as revision
       from bakery.integration_installations installation
       join bakery.integration_connections connection
         on connection.installation_id = installation.id
      where connection.id = $1`,
    [connectionId],
  )).rows[0]!;
  return row;
}

async function reason(response: Response) {
  const body = await response.json() as {
    code: string;
    reason?: string;
    issues?: { path: string[]; code: string }[];
  };
  const issue = body.issues?.[0];
  return [
    response.status,
    body.code,
    issue === undefined
      ? body.reason ?? null
      : issue.path.join(".") + ":" + issue.code,
  ];
}

test("an admin connects a Jira site with an API token, and only the sealed slots hold the secret", async () => {
  const jira = fakeJira();
  const o = await open(jira);
  try {
    const response = await connect(o, good);
    assertEquals(response.status, 201, await response.clone().text());
    const text = await response.text();
    assertFalse(text.includes(TOKEN));
    const created = JSON.parse(text) as Connection;
    assertEquals(created.provider, "jira");
    assertEquals(created.status, "enabled");
    assertEquals(created.health, "healthy");
    assertEquals(created.externalAccountId, HOST);
    assertEquals(created.config, {
      site: SITE,
      email: EMAIL,
      connectedAs: "Ada Lovelace",
    });
    assertEquals(jira.calls.length, 1);
    assertEquals(jira.calls[0]!.url, `${SITE}/rest/api/3/myself`);
    assertEquals(jira.calls[0]!.authorization, basic(TOKEN));

    const stored = await sealed(o, created.id);
    assertEquals(stored.login, HOST);
    assert(stored.secretId !== null);
    const opened = JSON.parse(
      await openInstallationSecret(
        o.fixture.pgDatabase,
        o.secretsKey,
        stored.secretId,
      ),
    ) as Record<string, string>;
    assertEquals(atob(opened.email!), EMAIL);
    assertEquals(atob(opened.api_token!), TOKEN);

    const everything = await o.fixture.pgDatabase.query(
      `select to_jsonb(c)::text as a from bakery.integration_connections c where c.id = $1
       union all select to_jsonb(i)::text from bakery.integration_installations i where i.provider = 'jira'
       union all select to_jsonb(a)::text from bakery.audit_events a where a.resource_id = $1::text
       union all select to_jsonb(r)::text from bakery.idempotency_records r
       union all select to_jsonb(d)::text from bakery.domain_events d where d.aggregate_id::text = $1::text`,
      [created.id],
    );
    assertFalse(JSON.stringify(everything.rows).includes(TOKEN));
  } finally {
    await clear(o.fixture);
    await o.fixture.finish();
  }
});

test("a rejected token, a wrong site and a throttled site each save nothing and say why", async () => {
  const jira = fakeJira();
  const o = await open(jira);
  try {
    assertEquals(
      await reason(await connect(o, { ...good, api_token: "wrong" })),
      [422, "UNPROCESSABLE", "credentials:credentials_rejected"],
    );
    assertEquals(
      await reason(
        await connect(o, { ...good, site: "https://other.atlassian.net" }),
      ),
      [422, "UNPROCESSABLE", "credentials.site:site_not_found"],
    );
    assertEquals(
      await reason(
        await connect(o, { ...good, site: "http://acme.atlassian.net" }),
      ),
      [422, "UNPROCESSABLE", "credentials.site:field_invalid"],
    );
    jira.state.status = 403;
    assertEquals(
      await reason(await connect(o, good)),
      [422, "UNPROCESSABLE", "credentials:access_forbidden"],
    );
    jira.state.status = 429;
    const throttled = await connect(o, good);
    assertEquals(throttled.status, 429);
    jira.state.status = 503;
    const down = await connect(o, good);
    assertEquals(down.status, 503);
    const rows = await o.fixture.pgDatabase.query(
      "select (select count(*) from bakery.integration_connections where provider = 'jira')::int as connections, (select count(*) from bakery.integration_installations where provider = 'jira')::int as installations",
    );
    assertEquals(rows.rows[0], { connections: 0, installations: 0 });
  } finally {
    await clear(o.fixture);
    await o.fixture.finish();
  }
});

test("only an admin connects, one site per organization, and a replayed key repeats without calling Jira again", async () => {
  const jira = fakeJira();
  const o = await open(jira);
  try {
    const member = await connect(o, good, o.fixture.developerCookie);
    assertEquals(member.status, 403);
    assertEquals(jira.calls.length, 0);

    const key = crypto.randomUUID();
    const first = await connect(o, good, o.fixture.adminCookie, key);
    assertEquals(first.status, 201);
    const created = await first.json() as Connection;
    const replay = await connect(o, good, o.fixture.adminCookie, key);
    assertEquals(replay.status, 201);
    assertEquals((await replay.json() as Connection).id, created.id);
    assertEquals(jira.calls.length, 1);

    const again = await connect(o, good);
    assertEquals(await reason(again), [
      409,
      "STATE_CONFLICT",
      "already_connected",
    ]);

    const other = await connect(o, {
      ...good,
      site: "https://other.atlassian.net",
    });
    assertEquals(other.status, 422);
  } finally {
    await clear(o.fixture);
    await o.fixture.finish();
  }
});

test("Check again reads Jira with the stored token and records a rejected one as needing a new token", async () => {
  const jira = fakeJira();
  const o = await open(jira);
  try {
    const created = await (await connect(o, good)).json() as Connection;
    const check = () =>
      call(
        o.fixture,
        "POST",
        `/v1/integration-connections/${created.id}/checks`,
        o.fixture.adminCookie,
        {
          body: {},
          headers: headers(o, { "Idempotency-Key": crypto.randomUUID() }),
        },
      );
    const healthy = await check();
    assertEquals(healthy.status, 200, await healthy.clone().text());
    assertEquals(
      (await healthy.json() as { health: string }).health,
      "healthy",
    );
    assertEquals(jira.calls.at(-1)!.authorization, basic(TOKEN));

    jira.state.accepted = [];
    const rejected = await check();
    assertEquals(rejected.status, 200, await rejected.clone().text());
    assertEquals(
      (await rejected.json() as { health: string }).health,
      "auth_required",
    );
    const current = await read(o, created.id);
    assertEquals(current.status, "degraded");

    jira.state.accepted = [TOKEN];
    jira.state.status = 429;
    assertEquals((await check()).status, 429);
  } finally {
    await clear(o.fixture);
    await o.fixture.finish();
  }
});

test("Replace token verifies the new token first, keeps the site, and heals the connection", async () => {
  const jira = fakeJira();
  const o = await open(jira);
  try {
    const created = await (await connect(o, good)).json() as Connection;
    const before = await sealed(o, created.id);
    const replace = (credentials: Record<string, string>, version: number) =>
      call(
        o.fixture,
        "PATCH",
        `/v1/integration-connections/${created.id}`,
        o.fixture.adminCookie,
        {
          body: { credentials },
          headers: headers(o, {
            "Idempotency-Key": crypto.randomUUID(),
            "If-Match": `"${version}"`,
          }),
        },
      );

    const refused = await replace(
      { ...good, api_token: "wrong" },
      created.version,
    );
    assertEquals(await reason(refused), [
      422,
      "UNPROCESSABLE",
      "credentials:credentials_rejected",
    ]);
    assertEquals((await sealed(o, created.id)).revision, before.revision);

    const moved = await replace(
      { ...good, site: "https://other.atlassian.net", api_token: NEW_TOKEN },
      created.version,
    );
    assertEquals(moved.status, 422);

    jira.state.accepted = [TOKEN, NEW_TOKEN];
    const swapped = await replace(
      { ...good, api_token: NEW_TOKEN },
      created.version,
    );
    assertEquals(swapped.status, 200, await swapped.clone().text());
    const text = await swapped.text();
    assertFalse(text.includes(NEW_TOKEN));
    const after = await sealed(o, created.id);
    assertEquals(after.revision, before.revision + 1);
    const opened = JSON.parse(
      await openInstallationSecret(
        o.fixture.pgDatabase,
        o.secretsKey,
        after.secretId!,
      ),
    ) as Record<string, string>;
    assertEquals(atob(opened.api_token!), NEW_TOKEN);
    const healed = await read(o, created.id);
    assertEquals(healed.health, "healthy");
    assertEquals(healed.status, "enabled");
  } finally {
    await clear(o.fixture);
    await o.fixture.finish();
  }
});

test("Remove drops the sealed token, and connecting the same site again restores the connection", async () => {
  const jira = fakeJira();
  const o = await open(jira);
  try {
    const created = await (await connect(o, good)).json() as Connection;
    const removed = await call(
      o.fixture,
      "POST",
      `/v1/integration-connections/${created.id}/removal`,
      o.fixture.adminCookie,
      {
        headers: headers(o, {
          "Idempotency-Key": crypto.randomUUID(),
          "If-Match": `"${created.version}"`,
        }),
      },
    );
    assertEquals(removed.status, 200, await removed.clone().text());
    assertEquals((await sealed(o, created.id)).secretId, null);

    jira.state.accepted = [NEW_TOKEN];
    const restored = await connect(o, { ...good, api_token: NEW_TOKEN });
    assertEquals(restored.status, 201, await restored.clone().text());
    const back = await restored.json() as Connection;
    assertEquals(back.id, created.id);
    assertEquals(back.status, "enabled");
    assertEquals(back.health, "healthy");
    const stored = await sealed(o, created.id);
    assert(stored.secretId !== null);
  } finally {
    await clear(o.fixture);
    await o.fixture.finish();
  }
});
