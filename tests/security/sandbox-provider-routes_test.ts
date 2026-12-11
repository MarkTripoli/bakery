import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  registrySandboxDependencies,
  type SandboxDependencies,
} from "../../apps/server/src/modules/execution/sandbox-ledger.ts";
import { SERVER_POOL_MAX } from "../../apps/server/src/platform/database.ts";
import { authTestOrigin } from "../helpers/auth.ts";
import {
  call,
  type InstallationFixture,
  openInstallationFixture,
} from "../helpers/installation-settings.ts";
import { makeTempFile } from "../helpers/temp.ts";
import { rm, writeFile } from "node:fs/promises";

const providersPath = "/v1/installation/sandbox-providers";
const testsPath = "/v1/installation/sandbox-provider-tests";
const firstKey = "sk-sandbox-route-first-0123456789";
const secondKey = "sk-sandbox-route-second-9876543210";

function slowToStart(
  dependencies: SandboxDependencies,
  createDelayMs: number,
): SandboxDependencies {
  return {
    ...dependencies,
    ports: (request) => {
      const port = dependencies.ports(request);
      return port && {
        ...port,
        async create(creation) {
          await new Promise((resolve) => setTimeout(resolve, createDelayMs));
          return await port.create(creation);
        },
      };
    },
  };
}

async function withSandboxRoutes(
  work: (fixture: InstallationFixture) => Promise<void>,
  createDelayMs = 0,
  now?: () => Date,
): Promise<void> {
  const keyFile = await makeTempFile({ prefix: "bakery-sandbox-key-" });
  await writeFile(keyFile, crypto.getRandomValues(new Uint8Array(32)));
  const fixture = await openInstallationFixture(true, {
    sandboxes: slowToStart(
      {
        ...registrySandboxDependencies(
          { file: keyFile, keyId: "sandbox-routes-v1" },
          "local_development",
        ),
        now,
      },
      createDelayMs,
    ),
  });
  try {
    await work(fixture);
  } finally {
    await deleteProviders(fixture);
    await fixture.finish();
    await rm(keyFile);
  }
}

async function deleteProviders(fixture: InstallationFixture): Promise<void> {
  const removed = await fixture.pgDatabase.query<{ secret_id: string | null }>(
    `delete from bakery.sandbox_providers where organization_id = $1
     returning secret_id`,
    [fixture.organizationId],
  );
  const secretIds = removed.rows.flatMap((row) =>
    row.secret_id === null ? [] : [row.secret_id]
  );
  await fixture.pgDatabase.query(
    "update bakery.secrets set active_version_id = null where id = any($1::uuid[])",
    [secretIds],
  );
  await fixture.pgDatabase.query(
    "delete from bakery.secret_versions where secret_id = any($1::uuid[])",
    [secretIds],
  );
  await fixture.pgDatabase.query(
    "delete from bakery.secrets where id = any($1::uuid[])",
    [secretIds],
  );
}

function listProviders(fixture: InstallationFixture, cookie: string) {
  return call(
    fixture,
    "GET",
    `${providersPath}?organizationId=${fixture.organizationId}`,
    cookie,
  );
}

function createProvider(fixture: InstallationFixture, cookie: string) {
  return call(fixture, "POST", providersPath, cookie, {
    body: {
      organizationId: fixture.organizationId,
      provider: "local-fake",
      timeLimitHours: 2,
      spendCapUsdCents: 500,
      apiKey: firstKey,
    },
    headers: { "Idempotency-Key": crypto.randomUUID() },
  });
}

function replaceKey(
  fixture: InstallationFixture,
  cookie: string,
  id: string,
  version: number,
) {
  return call(fixture, "PATCH", `${providersPath}/${id}`, cookie, {
    body: { apiKey: secondKey },
    headers: {
      "Idempotency-Key": crypto.randomUUID(),
      "If-Match": `"v${version}"`,
    },
  });
}

function testProvider(
  fixture: InstallationFixture,
  cookie: string,
  id: string,
  key: string = crypto.randomUUID(),
) {
  return call(fixture, "POST", testsPath, cookie, {
    body: { id },
    headers: { "Idempotency-Key": key },
  });
}

async function startedSandboxes(
  fixture: InstallationFixture,
  providerId: string,
): Promise<number> {
  const rows = await fixture.pgDatabase.query<{ started: number }>(
    `select count(*)::int as started from bakery.sandbox_environments
      where sandbox_provider_id = $1`,
    [providerId],
  );
  return rows.rows[0].started;
}

async function sandboxStarted(
  fixture: InstallationFixture,
  providerId: string,
): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (await startedSandboxes(fixture, providerId) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("The connection test never started a sandbox.");
}

async function storedProviders(fixture: InstallationFixture) {
  return (await fixture.pgDatabase.query(
    `select id, status, version, secret_id from bakery.sandbox_providers
      where organization_id = $1`,
    [fixture.organizationId],
  )).rows;
}

test("only an installation administrator reaches the sandbox provider routes (#866)", async () => {
  await withSandboxRoutes(async (fixture) => {
    const created = await createProvider(fixture, fixture.adminCookie);
    assertEquals(created.status, 201, await created.clone().text());
    const { id, version } = await created.json() as {
      id: string;
      version: number;
    };
    const before = await storedProviders(fixture);
    for (
      const response of [
        await listProviders(fixture, fixture.developerCookie!),
        await createProvider(fixture, fixture.developerCookie!),
        await replaceKey(fixture, fixture.developerCookie!, id, version),
        await testProvider(fixture, fixture.developerCookie!, id),
      ]
    ) assertEquals(response.status, 403, await response.clone().text());
    const anonymous = await fixture.app.fetch(
      new Request(
        `${authTestOrigin}${providersPath}?organizationId=${fixture.organizationId}`,
      ),
    );
    assertEquals(anonymous.status, 401);
    assertEquals(await storedProviders(fixture), before);
  });
});

test("a saved sandbox key is in no response, audit row or plaintext column (#866)", async () => {
  await withSandboxRoutes(async (fixture) => {
    const bodies: string[] = [];
    const read = async (response: Response, status: number) => {
      const text = await response.text();
      assertEquals(response.status, status, text);
      bodies.push(text);
      return JSON.parse(text);
    };
    const created = await read(
      await createProvider(fixture, fixture.adminCookie),
      201,
    );
    const updated = await read(
      await replaceKey(
        fixture,
        fixture.adminCookie,
        created.id,
        created.version,
      ),
      200,
    );
    const tested = await read(
      await testProvider(fixture, fixture.adminCookie, created.id),
      200,
    );
    assertEquals(tested.ok, true);
    assertEquals(tested.status, "ready");
    const listed = await read(
      await listProviders(fixture, fixture.adminCookie),
      200,
    );
    assertEquals(updated.apiKeySet, true);
    assertEquals(listed.items[0].apiKeySet, true);
    assertEquals(
      listed.choices.map((choice: { slug: string }) => choice.slug),
      [
        "local-fake",
      ],
    );
    const stored = await fixture.pgDatabase.query<{ text: string }>(
      `select row_to_json(entry)::text as text from bakery.audit_events as entry
        where entry.resource_type = 'sandbox_provider'
       union all
       select row_to_json(saved)::text from bakery.sandbox_providers as saved
       union all
       select row_to_json(sealed)::text from bakery.secret_versions as sealed`,
    );
    assert(stored.rows.length >= 5);
    for (const text of [...bodies, ...stored.rows.map((row) => row.text)]) {
      assert(!text.includes(firstKey), text);
      assert(!text.includes(secondKey), text);
    }
  });
});

test("as many connection tests at once as database connections all answer (#866)", async () => {
  await withSandboxRoutes(async (fixture) => {
    const created = await createProvider(fixture, fixture.adminCookie);
    assertEquals(created.status, 201, await created.clone().text());
    const { id } = await created.json() as { id: string };

    const answers = await Promise.all(
      Array.from(
        { length: SERVER_POOL_MAX },
        () => testProvider(fixture, fixture.adminCookie, id),
      ),
    );

    const bodies = await Promise.all(answers.map((answer) => answer.text()));
    assertEquals(
      bodies.map((body) => JSON.parse(body).ok),
      answers.map(() => true),
      bodies.join("\n"),
    );
  }, 1_000);
});

test("a provider slower than the usual request deadline still gets its test answered (#866)", async () => {
  await withSandboxRoutes(async (fixture) => {
    const created = await createProvider(fixture, fixture.adminCookie);
    assertEquals(created.status, 201, await created.clone().text());
    const { id } = await created.json() as { id: string };

    const tested = await testProvider(fixture, fixture.adminCookie, id);

    assertEquals(tested.status, 200, await tested.clone().text());
    assertEquals((await tested.json()).status, "ready");
  }, 11_000);
});

test("the same key sent again while its connection test runs starts no second sandbox (#866)", async () => {
  await withSandboxRoutes(async (fixture) => {
    const created = await createProvider(fixture, fixture.adminCookie);
    assertEquals(created.status, 201, await created.clone().text());
    const { id } = await created.json() as { id: string };
    const key = crypto.randomUUID();

    const running = testProvider(fixture, fixture.adminCookie, id, key);
    await sandboxStarted(fixture, id);
    const repeated = await testProvider(fixture, fixture.adminCookie, id, key);
    const first = await running;

    assertEquals(repeated.status, 409, await repeated.clone().text());
    assertEquals((await repeated.json()).code, "IDEMPOTENCY_IN_FLIGHT");
    assertEquals(first.status, 200, await first.clone().text());
    const answer = await first.text();
    const replayed = await testProvider(fixture, fixture.adminCookie, id, key);
    assertEquals(replayed.status, 200);
    assertEquals(await replayed.text(), answer);
    assertEquals(await startedSandboxes(fixture, id), 1);
  }, 4_000);
});

test("a connection test that fails partway frees its key for a retry (#866)", async () => {
  let breakNextStart = false;
  await withSandboxRoutes(
    async (fixture) => {
      const created = await createProvider(fixture, fixture.adminCookie);
      assertEquals(created.status, 201, await created.clone().text());
      const { id } = await created.json() as { id: string };
      const key = crypto.randomUUID();
      breakNextStart = true;

      const broken = await testProvider(fixture, fixture.adminCookie, id, key);
      const retried = await testProvider(fixture, fixture.adminCookie, id, key);

      assertEquals(broken.status, 500, await broken.clone().text());
      assertEquals(retried.status, 200, await retried.clone().text());
      assertEquals(await startedSandboxes(fixture, id), 1);
    },
    0,
    () => {
      if (!breakNextStart) return new Date();
      breakNextStart = false;
      throw new Error("The clock is unavailable.");
    },
  );
});
