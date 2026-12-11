import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { call } from "../helpers/installation-settings.ts";
import { postSlackEvent } from "../helpers/slack-events.ts";
import {
  APP_ID,
  BOT_TOKEN,
  connectOnce,
  fakeSlack,
  open,
  outcome,
  slackCallback,
  startAttempt,
} from "../helpers/slack-connect.ts";

async function slackRows(o: Awaited<ReturnType<typeof open>>) {
  return (await o.fixture.pgDatabase.query<
    { connections: number; installations: number; secrets: number }
  >(
    `select
       (select count(*)::int from bakery.integration_connections
         where provider = 'slack') as connections,
       (select count(*)::int from bakery.integration_installations
         where provider = 'slack') as installations,
       (select count(*)::int from bakery.slack_installations) as secrets`,
  )).rows[0]!;
}

async function connectAttempt(o: Awaited<ReturnType<typeof open>>) {
  const attempt = await startAttempt(o.fixture);
  return await slackCallback(o.fixture, {
    code: "slack-code-refused",
    state: attempt.url.searchParams.get("state")!,
  });
}

test("an install for a whole Enterprise Grid organization is refused and stores nothing", async () => {
  const slack = fakeSlack({
    tokenResponse: {
      is_enterprise_install: true,
      team: null,
      enterprise: { id: "E0TESTGRID", name: "Test Grid" },
    },
  });
  const o = await open(slack);
  try {
    assertEquals(outcome(await connectAttempt(o)), "enterprise_install");
    assertEquals(
      slack.calls
        .filter((c) => c.url === "https://slack.com/api/auth.revoke")
        .map((c) => c.authorization),
      [`Bearer ${BOT_TOKEN}`],
    );
    assertEquals(await slackRows(o), {
      connections: 0,
      installations: 0,
      secrets: 0,
    });
  } finally {
    await o.finish();
  }
});

test("a workspace still connected through another Slack app refuses a second app and stores nothing", async () => {
  const slack = fakeSlack();
  const o = await open(slack);
  try {
    await connectOnce(o);
    const before = await slackRows(o);
    slack.answers.tokenResponse = { app_id: "A0OTHERAPP" };
    assertEquals(outcome(await connectAttempt(o)), "wrong_app");
    assertEquals(await slackRows(o), before);
  } finally {
    await o.finish();
  }
});

test("after its connection is removed, the workspace connects through a replacement Slack app", async () => {
  const slack = fakeSlack();
  const o = await open(slack);
  try {
    const connectionId = await connectOnce(o);
    const headers = { "Bakery-Organization-Id": o.fixture.organizationId };
    const current = await call(
      o.fixture,
      "GET",
      `/v1/integration-connections/${connectionId}`,
      o.fixture.adminCookie,
      { headers },
    );
    const { version } = await current.json() as { version: number };
    const removed = await call(
      o.fixture,
      "POST",
      `/v1/integration-connections/${connectionId}/removal`,
      o.fixture.adminCookie,
      {
        headers: {
          ...headers,
          "If-Match": `"${version}"`,
          "Idempotency-Key": crypto.randomUUID(),
        },
      },
    );
    assertEquals(removed.status, 200, await removed.clone().text());
    slack.answers.tokenResponse = { app_id: "A0OTHERAPP" };
    assertEquals(outcome(await connectAttempt(o)), "refreshed");
  } finally {
    await o.finish();
  }
});

test("after an administrator saves a different Slack app, Reconnect binds the workspace through the new app", async () => {
  const slack = fakeSlack();
  const o = await open(slack);
  try {
    const connectionId = await connectOnce(o);
    const headers = { "Bakery-Organization-Id": o.fixture.organizationId };
    const current = await call(
      o.fixture,
      "GET",
      "/v1/integration-client-credentials/slack",
      o.fixture.adminCookie,
      { headers },
    );
    const { version } = await current.json() as { version: number };
    const saved = await call(
      o.fixture,
      "PUT",
      "/v1/integration-client-credentials/slack",
      o.fixture.adminCookie,
      {
        body: {
          clientId: "9999.8888",
          clientSecret: "slack-client-secret-two",
        },
        headers: {
          ...headers,
          "If-Match": `"${version}"`,
          "Idempotency-Key": crypto.randomUUID(),
        },
      },
    );
    assertEquals(saved.status, 200, await saved.clone().text());
    slack.answers.tokenResponse = { app_id: "A0OTHERAPP" };
    const attempt = await call(
      o.fixture,
      "POST",
      "/v1/integration-auth-attempts",
      o.fixture.adminCookie,
      {
        body: { provider: "slack", reconnectConnectionId: connectionId },
        headers: { ...headers, "Idempotency-Key": crypto.randomUUID() },
      },
    );
    assertEquals(attempt.status, 201, await attempt.clone().text());
    const created = await attempt.json() as { authorizationUrl: string };
    const reconnected = await slackCallback(o.fixture, {
      code: "slack-code-new-app",
      state: new URL(created.authorizationUrl).searchParams.get("state")!,
    });
    assertEquals(outcome(reconnected), "refreshed");
  } finally {
    await o.finish();
  }
});

const OTHER_TOKEN = "xoxb-other-workspace-token";

function answerForOtherWorkspace(slack: ReturnType<typeof fakeSlack>) {
  slack.answers.tokenResponse = {
    access_token: OTHER_TOKEN,
    team: { id: "T0OTHERTEAM", name: "Other Workspace" },
  };
  slack.answers.authTest = () =>
    Response.json({
      ok: true,
      team_id: "T0OTHERTEAM",
      team: "Other Workspace",
      bot_id: "B0TESTBOT",
    });
}

function revokedTokens(slack: ReturnType<typeof fakeSlack>) {
  return slack.calls
    .filter((c) => c.url === "https://slack.com/api/auth.revoke")
    .map((c) => c.authorization);
}

test("Reconnect that picks a different workspace is refused and changes nothing", async () => {
  const slack = fakeSlack();
  const o = await open(slack);
  try {
    const connectionId = await connectOnce(o);
    const before = await slackRows(o);
    answerForOtherWorkspace(slack);
    const headers = { "Bakery-Organization-Id": o.fixture.organizationId };
    const attempt = await call(
      o.fixture,
      "POST",
      "/v1/integration-auth-attempts",
      o.fixture.adminCookie,
      {
        body: { provider: "slack", reconnectConnectionId: connectionId },
        headers: { ...headers, "Idempotency-Key": crypto.randomUUID() },
      },
    );
    assertEquals(attempt.status, 201, await attempt.clone().text());
    const created = await attempt.json() as { authorizationUrl: string };
    const reconnected = await slackCallback(o.fixture, {
      code: "slack-code-other-workspace",
      state: new URL(created.authorizationUrl).searchParams.get("state")!,
    });
    assertEquals(outcome(reconnected), "reconnect_other_account");
    assertEquals(await slackRows(o), before);
    assertEquals(revokedTokens(slack), [`Bearer ${OTHER_TOKEN}`]);
  } finally {
    await o.finish();
  }
});

test("an organization with a Slack connection cannot connect a second workspace", async () => {
  const slack = fakeSlack();
  const o = await open(slack);
  try {
    await connectOnce(o);
    const before = await slackRows(o);
    answerForOtherWorkspace(slack);
    assertEquals(outcome(await connectAttempt(o)), "already_connected");
    assertEquals(await slackRows(o), before);
    assertEquals(revokedTokens(slack), [`Bearer ${OTHER_TOKEN}`]);
  } finally {
    await o.finish();
  }
});

test("two workspaces connected at the same moment leave one connection", async () => {
  const slack = fakeSlack();
  slack.answers.workspacesByCode = {
    "code-first": { teamId: "T0FIRSTTEAM", token: "xoxb-first-token" },
    "code-second": { teamId: "T0SECONDTEAM", token: "xoxb-second-token" },
  };
  const o = await open(slack);
  try {
    const [first, second] = await Promise.all([
      startAttempt(o.fixture),
      startAttempt(o.fixture),
    ]);
    const outcomes = await Promise.all([
      slackCallback(o.fixture, {
        code: "code-first",
        state: first.url.searchParams.get("state")!,
      }),
      slackCallback(o.fixture, {
        code: "code-second",
        state: second.url.searchParams.get("state")!,
      }),
    ]);
    assertEquals(outcomes.map(outcome).sort(), [
      "already_connected",
      "connected",
    ]);
    assertEquals((await slackRows(o)).connections, 1);
    assertEquals(revokedTokens(slack).length, 1);
  } finally {
    await o.finish();
  }
});

async function saveSlackDetails(
  o: Awaited<ReturnType<typeof open>>,
  clientId: string,
) {
  const headers = { "Bakery-Organization-Id": o.fixture.organizationId };
  const current = await call(
    o.fixture,
    "GET",
    "/v1/integration-client-credentials/slack",
    o.fixture.adminCookie,
    { headers },
  );
  const { version } = await current.json() as { version: number };
  const saved = await call(
    o.fixture,
    "PUT",
    "/v1/integration-client-credentials/slack",
    o.fixture.adminCookie,
    {
      body: { clientId, clientSecret: "slack-client-secret-two" },
      headers: {
        ...headers,
        "If-Match": `"${version}"`,
        "Idempotency-Key": crypto.randomUUID(),
      },
    },
  );
  assertEquals(saved.status, 200, await saved.clone().text());
}

test("a mistyped then corrected client id leaves the connected Slack app receiving signed events", async () => {
  const signingSecret = "slack-signing-secret-one";
  const slack = fakeSlack();
  const o = await open(slack, { signingSecret });
  try {
    await connectOnce(o);
    const challenge = () =>
      postSlackEvent(o.fixture, signingSecret, {
        type: "url_verification",
        api_app_id: APP_ID,
        challenge: "still-connected",
      });
    const before = await challenge();
    assertEquals(before.status, 200, await before.clone().text());
    await before.body?.cancel();
    await saveSlackDetails(o, "1234.0000");
    await saveSlackDetails(o, "1234.5678");
    const after = await challenge();
    assertEquals(after.status, 200, await after.clone().text());
    await after.body?.cancel();
  } finally {
    await o.finish();
  }
});
