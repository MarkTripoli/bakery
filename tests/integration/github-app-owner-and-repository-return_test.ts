import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  callback,
  connectionFlow,
  enabledConnection,
  existingAppBody,
  type GitHubAppFixture,
  githubCallback,
  githubSetup,
  openGitHubAppFixture,
  pendingConnection,
  postDiscovery,
  put,
  readConnection,
  readRegistration,
  registerApp,
  resourceRows,
  started,
} from "../helpers/github-app-registration.ts";
import {
  type FakeInstallation,
  fakeRepositories,
} from "../helpers/fake-github-app.ts";
import {
  issuesPayload,
  receipt,
  receiptRow,
  rowCounts,
} from "../helpers/github-intake/receipts-shared.ts";

async function withFixture(run: (f: GitHubAppFixture) => Promise<void>) {
  const f = await openGitHubAppFixture();
  try {
    await run(f);
  } finally {
    await f.finish();
  }
}

async function registeredWith(
  f: GitHubAppFixture,
  body: Record<string, unknown>,
) {
  const start = await started(f, f.adminCookie, body);
  const { code } = f.github.issueCode();
  const response = await callback(f, { code, state: start.state });
  assertEquals(response.status, 303, await response.clone().text());
  await response.body?.cancel();
  return { start, registration: await readRegistration(f) };
}

test("an App created for any GitHub account reads as public, and the manifest carries the choice", async () => {
  await withFixture(async (f) => {
    const { start, registration } = await registeredWith(f, {
      public: true,
      organizationLogin: "acme-org",
    });
    assertEquals(JSON.parse(start.manifest).public, true);
    assertEquals(registration.public, true);
    const attempt = await f.pgDatabase.query<{ public: boolean | null }>(
      "select public from bakery.integration_app_registration_attempts",
    );
    assertEquals(attempt.rows.map((row) => row.public), [true]);
  });
});

test("an App created for its owner only reads as not public", async () => {
  await withFixture(async (f) => {
    const { start, registration } = await registeredWith(f, {});
    assertEquals(JSON.parse(start.manifest).public, false);
    assertEquals(registration.public, false);
  });
});

test("an App added with existing credentials reads who can install it as unknown", async () => {
  await withFixture(async (f) => {
    assertEquals((await readRegistration(f)).public, null);
    const app = await f.github.createExistingApp();
    const response = await put(f, existingAppBody(app));
    assert(response.ok, await response.clone().text());
    await response.body?.cancel();
    const registration = await readRegistration(f);
    assertEquals(registration.status, "registered");
    assertEquals(registration.public, null);
  });
});

async function connectionRead(f: GitHubAppFixture, id: string) {
  const response = await readConnection(f, id);
  assertEquals(response.status, 200, await response.clone().text());
  return await response.json() as Record<string, unknown>;
}

test("a GitHub connection read links to its installation's settings on GitHub", async () => {
  await withFixture(async (f) => {
    const organization = await pendingConnection(f);
    assertEquals(
      (await connectionRead(f, organization.connectionId))
        .installationSettingsUrl,
      `https://github.com/organizations/${organization.installation.account.login}/settings/installations/${organization.installation.id}`,
    );
    const personal = f.github.addInstallation(organization.app, {
      account: { id: 8_100_001, login: "octo-person", type: "User" },
      repositories: fakeRepositories(1, ["admin"]),
    });
    const user = await pendingConnection(f, {
      app: organization.app,
      existing: personal,
    });
    assertEquals(
      (await connectionRead(f, user.connectionId)).installationSettingsUrl,
      `https://github.com/settings/installations/${personal.id}`,
    );
  });
});

async function reconnectReturn(
  f: GitHubAppFixture,
  app: Awaited<ReturnType<typeof registerApp>>,
  installation: FakeInstallation,
  connectionId: string,
) {
  const flow = await connectionFlow(f, {
    app,
    existing: [installation],
    attempt: {
      body: { provider: "github", reconnectConnectionId: connectionId },
    },
  });
  const setup = await githubSetup(f, {
    installation_id: String(installation.id),
    setup_action: "update",
    state: flow.state,
  });
  await setup.body?.cancel();
  const response = await githubCallback(f, {
    code: flow.code,
    state: flow.state,
  });
  assertEquals(response.status, 303, await response.clone().text());
  await response.body?.cancel();
  return new URL(response.headers.get("location")!, "https://x.invalid")
    .searchParams;
}

test("returning through the reconnect sign-in adds only the newly administered repositories, unticked", async () => {
  await withFixture(async (f) => {
    const connection = await enabledConnection(f, {
      repositories: fakeRepositories(2, ["admin"]),
    });
    const before = await resourceRows(f, connection.connectionId);
    const [administered] = fakeRepositories(1, ["admin"]);
    const [writeOnly] = fakeRepositories(1, ["write"]);
    connection.installation.repositories.push(administered, writeOnly);

    const returned = await reconnectReturn(
      f,
      connection.app,
      connection.installation,
      connection.connectionId,
    );
    assertEquals(returned.get("githubConnection"), "refreshed");
    assertEquals(returned.get("connectionId"), connection.connectionId);
    assertEquals(returned.get("repositoriesAdded"), "1");

    const after = await resourceRows(f, connection.connectionId);
    assertEquals(after.length, before.length + 1);
    const added = after.find((row) =>
      row.external_id === String(administered.id)
    );
    assert(added !== undefined, "the administered repository was added");
    assertEquals(added.selected, false);
    assertEquals(added.available, true);
    assert(
      !after.some((row) => row.external_id === String(writeOnly.id)),
      "a repository nobody proved they administer is never listed",
    );
    for (const row of before) {
      const kept = after.find((candidate) => candidate.id === row.id);
      assertEquals(kept?.selected, row.selected, "existing ticks are kept");
    }

    const again = await reconnectReturn(
      f,
      connection.app,
      connection.installation,
      connection.connectionId,
    );
    assertEquals(again.get("repositoriesAdded"), "0");
    assertEquals(
      (await resourceRows(f, connection.connectionId)).length,
      after.length,
    );
  });
});

test("a discovery with the installation token alone adds no repository", async () => {
  await withFixture(async (f) => {
    const connection = await enabledConnection(f, {
      repositories: fakeRepositories(2, ["admin"]),
    });
    const before = await resourceRows(f, connection.connectionId);
    const [fresh] = fakeRepositories(1, ["admin"]);
    connection.installation.repositories.push(fresh);
    const response = await postDiscovery(f, connection.connectionId);
    const body = await response.text();
    assertEquals(response.status, 202, body);
    const result = await f.discover(JSON.parse(body).discoveryId);
    assert(result.kind === "finished", JSON.stringify(result));
    assertEquals(result.status, "completed");
    const after = await resourceRows(f, connection.connectionId);
    assertEquals(after.map((row) => row.id), before.map((row) => row.id));
    assert(!after.some((row) => row.external_id === String(fresh.id)));
  });
});

test("an installation no Bakery organization connected gets nothing: no repositories and no events", async () => {
  await withFixture(async (f) => {
    const app = await registerApp(f);
    assert(app.webhookSecret !== null, "the App has a webhook secret");
    const stranger = f.github.addInstallation(app, {
      account: { id: 8_200_002, login: "someone-else", type: "User" },
      repositories: fakeRepositories(2, ["admin"]),
    });
    const target = {
      installationId: stranger.id,
      repositoryId: stranger.repositories[0].id,
    };
    const sent = await receipt({ f, secret: app.webhookSecret }, {
      event: "issues",
      payload: issuesPayload(target),
    });
    const row = await receiptRow(f, sent.eventId);
    assertEquals([row.status, row.rejection_reason], [
      "ignored",
      "unknown_installation",
    ]);
    assertEquals(row.installation_id, null);
    const counts = await rowCounts(f);
    assertEquals(counts.routes, 0);
    assertEquals(counts.domainEvents, 0);
    assertEquals(counts.outbox, 0);
    const held = await f.pgDatabase.query<
      { installations: number; resources: number }
    >(
      `select
         (select count(*)::int from bakery.integration_installations
           where external_authorization_id = $1) as installations,
         (select count(*)::int from bakery.integration_resources
           where external_id = any($2::text[])) as resources`,
      [
        String(stranger.id),
        stranger.repositories.map((repository) => String(repository.id)),
      ],
    );
    assertEquals(held.rows[0], { installations: 0, resources: 0 });
  });
});
