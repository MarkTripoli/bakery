import { assert, assertEquals } from "@std/assert";
import { Hono } from "hono";
import { problemResponse } from "../../packages/contracts/src/http.ts";
import { withPgTransaction } from "../../packages/persistence/src/postgres.ts";
import type { AuthVariables } from "../../apps/server/src/modules/auth/middleware.ts";
import { linkSlackIdentity } from "../../apps/server/src/modules/integrations/slack-identity-links.ts";
import {
  mountSlackCommandRoute,
  mountSlackInteractionRoute,
  SLACK_COMMANDS_PATH,
  SLACK_INTERACTIONS_PATH,
} from "../../apps/server/src/modules/integrations/slack-intake-routes.ts";
import {
  SLACK_COMMAND_CHANNEL_NOT_TICKED,
  SLACK_COMMAND_NOT_LINKED,
} from "../../apps/server/src/modules/integrations/slack-commands.ts";
import { processSlackInteraction } from "../../apps/server/src/modules/integrations/slack-interactions.ts";
import {
  encodeSlackAnswerValue,
  encodeSlackStopValue,
  SLACK_QUESTION_ANSWER_ACTION,
  SLACK_TURN_STOP_ACTION,
} from "../../apps/server/src/modules/integrations/slack-question-buttons.ts";
import { SLACK_QUESTION_NOT_LINKED } from "../../apps/server/src/modules/integrations/slack-question-presses.ts";
import {
  APP_ID,
  connectOnce,
  fakeSlack,
  open,
  outcome,
  type SentSlackRequest,
  slackCallback,
  slackGateDeps,
  startAttempt,
  TEAM_ID,
} from "../helpers/slack-connect.ts";
import {
  attemptRow,
  completeLink,
  connectWorkspace,
  identityCallback,
  identityClaims,
  linkResult,
  linkRows,
  openLinking,
  signIdToken,
  SLACK_USER,
  startedLink,
  unlink,
} from "../helpers/slack-identity-link.ts";

const SIGNING_SECRET = "slack-signing-secret-hostile";
const BASE_URL = "https://bakery.example.test";
const TICKED = "C0TICKED";
const MEMBER_SLACK_USER = "U0DEVELOPER";
const encoder = new TextEncoder();

type Opened = Awaited<ReturnType<typeof open>>;
type Linking = Awaited<ReturnType<typeof openLinking>>;

async function sign(timestamp: string, body: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(SIGNING_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      encoder.encode(`v0:${timestamp}:${body}`),
    ),
  );
  return `v0=${
    [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("")
  }`;
}

async function signedPost(
  app: Hono<{ Variables: AuthVariables }>,
  path: string,
  body: string,
) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  return await app.fetch(
    new Request(`${BASE_URL}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": await sign(timestamp, body),
      },
      body,
    }),
  );
}

function intakeApp() {
  const app = new Hono<{ Variables: AuthVariables }>();
  app.onError((error, context) =>
    problemResponse(context, error, { publicBaseUrl: BASE_URL })
  );
  return app;
}

function linkMember(o: Opened, principalId: string, userId: string) {
  return withPgTransaction(
    o.fixture.runtimePgDatabase,
    (transaction) =>
      linkSlackIdentity(transaction, {
        organizationId: o.fixture.organizationId,
        principalId,
        identity: { appId: APP_ID, teamId: TEAM_ID, userId },
        verifiedAt: new Date(),
      }),
  );
}

async function endMembership(o: Opened, principalId: string) {
  const ended = await o.fixture.pgDatabase.query(
    `update bakery.organization_memberships set status = 'inactive'
      where organization_id = $1 and principal_id = $2`,
    [o.fixture.organizationId, principalId],
  );
  assertEquals(ended.rowCount, 1);
}

async function withSignedSlack(
  run: (o: Opened, connectionId: string) => Promise<void>,
) {
  const o = await open(fakeSlack(), { signingSecret: SIGNING_SECRET });
  const pg = o.fixture.pgDatabase;
  try {
    await run(o, await connectOnce(o));
  } finally {
    try {
      await pg.query(
        `delete from bakery.external_effects where integration_connection_id in
           (select id from bakery.integration_connections
             where provider = 'slack')`,
      );
      for (
        const table of [
          "external_identity_links",
          "slack_interaction_receipts",
        ]
      ) {
        await pg.query(
          `delete from bakery.${table} where organization_id = $1`,
          [o.fixture.organizationId],
        );
      }
      await pg.query(
        `delete from bakery.integration_resources where connection_id in
           (select id from bakery.integration_connections
             where provider = 'slack')`,
      );
    } finally {
      await o.finish();
    }
  }
}

async function addChannel(
  o: Opened,
  connectionId: string,
  externalId: string,
  facts: { selected: boolean; available: boolean; archived: boolean },
) {
  await o.fixture.pgDatabase.query(
    `insert into bakery.integration_resources (
       id, organization_id, connection_id, installation_id, kind,
       external_id, display_name, selected, available, capability_snapshot,
       last_discovery_generation, archived_at)
     select $1, connection.organization_id, connection.id,
            connection.installation_id, 'channel', $3, $3, $4, $5,
            jsonb_build_object('private', false, 'botMember', true), 1,
            case when $6 then now() else null end
       from bakery.integration_connections connection
      where connection.id = $2`,
    [
      crypto.randomUUID(),
      connectionId,
      externalId,
      facts.selected,
      facts.available,
      facts.archived,
    ],
  );
}

function commandPoster(o: Opened) {
  const app = intakeApp();
  mountSlackCommandRoute(app, {
    database: o.fixture.runtimePgDatabase,
    secretsKey: o.secretsKey,
    publicBaseUrl: BASE_URL,
  });
  return async (channelId: string, userId: string) => {
    const response = await signedPost(
      app,
      SLACK_COMMANDS_PATH,
      new URLSearchParams({
        token: "unused",
        api_app_id: APP_ID,
        team_id: TEAM_ID,
        channel_id: channelId,
        user_id: userId,
        command: "/bakery",
        text: "plan the release",
        response_url: "https://hooks.slack.com/commands/T0TESTTEAM/1/abc",
        trigger_id: "1.2.abc",
      }).toString(),
    );
    return response;
  };
}

function commandSender(o: Opened) {
  const post = commandPoster(o);
  return async (channelId: string, userId: string) => {
    const response = await post(channelId, userId);
    assertEquals(response.status, 200, await response.clone().text());
    const text = await response.text();
    return text === "" ? null : JSON.parse(text) as { text: string };
  };
}

async function slackRows(o: Opened) {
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

async function withLinking(run: (o: Linking) => Promise<void>) {
  const o = await openLinking();
  try {
    await connectWorkspace(o);
    await run(o);
  } finally {
    await o.finish();
  }
}

async function callbackFor(
  o: Linking,
  cookie: string,
  claims: Record<string, unknown>,
) {
  const started = await startedLink(o.fixture, cookie);
  o.slack.state.idToken = await signIdToken(
    o.key,
    identityClaims(started.nonce, claims),
  );
  return {
    started,
    result: linkResult(
      await identityCallback(o.fixture, cookie, {
        code: "identity-code",
        state: started.state,
      }),
    ),
  };
}

async function seedQuestionAndTurn(o: Opened, recipientId: string) {
  const pg = o.fixture.pgDatabase;
  const organizationId = o.fixture.organizationId;
  const applicationId = crypto.randomUUID();
  const conversationId = crypto.randomUUID();
  const taskId = crypto.randomUUID();
  const questionId = crypto.randomUUID();
  const messageId = crypto.randomUUID();
  const turnId = crypto.randomUUID();
  await pg.query(
    `insert into bakery.applications (id, organization_id, slug, name)
     values ($1::uuid, $2, $1::text, 'Hostile presses')`,
    [applicationId, organizationId],
  );
  await pg.query(
    `insert into bakery.conversations
       (id, organization_id, application_id, title, created_by)
     values ($1, $2, $3, 'Hostile presses', $4)`,
    [conversationId, organizationId, applicationId, o.fixture.adminId],
  );
  await pg.query(
    `insert into bakery.tasks (id, organization_id, application_id,
       conversation_id, title, task_type, created_by)
     values ($1, $2, $3, $4, 'Pick a branch', 'feature', $5)`,
    [taskId, organizationId, applicationId, conversationId, o.fixture.adminId],
  );
  await pg.query(
    `insert into bakery.questions (
       id, organization_id, kind, conversation_id, task_id, generation,
       prompt, options, audience, status, version, expires_at)
     values ($1, $2, 'question', $3, $4, 1, 'Which branch?', $5::jsonb,
             $6::jsonb, 'open', 1, now() + interval '1 day')`,
    [
      questionId,
      organizationId,
      conversationId,
      taskId,
      JSON.stringify([
        { id: "main", label: "Main branch" },
        { id: "release", label: "Release branch" },
      ]),
      JSON.stringify({ type: "principals", principalIds: [recipientId] }),
    ],
  );
  await pg.query(
    `insert into bakery.messages (
       id, organization_id, conversation_id, author_id, message_type, body,
       client_message_id, sequence, intent
     ) values ($1, $2, $3, $4, 'user', 'plan it', $5, 1, 'agent_request')`,
    [
      messageId,
      organizationId,
      conversationId,
      recipientId,
      crypto.randomUUID(),
    ],
  );
  await pg.query(
    `insert into bakery.conversation_turns (
       id, organization_id, conversation_id, trigger_message_id, status,
       context_through_sequence
     ) values ($1, $2, $3, $4, 'queued', 1)`,
    [turnId, organizationId, conversationId, messageId],
  );
  return { questionId, turnId };
}

function presser(o: Opened) {
  const gate = slackGateDeps(
    o.fixture.runtimePgDatabase,
    (request: SentSlackRequest) =>
      request.path === "/api/chat.postEphemeral"
        ? { ok: true, message_ts: "1700000099.1" }
        : { ok: false, error: "unknown_method" },
  );
  const deps = {
    database: o.fixture.runtimePgDatabase,
    publicBaseUrl: BASE_URL,
    registry: gate.deps.registry,
    providerRequests: gate.deps.providerRequests!,
  };
  const app = intakeApp();
  mountSlackInteractionRoute(app, {
    database: deps.database,
    secretsKey: o.secretsKey,
  });
  const press = async (actionId: string, value: string, userId: string) => {
    const response = await signedPost(
      app,
      SLACK_INTERACTIONS_PATH,
      new URLSearchParams({
        payload: JSON.stringify({
          type: "block_actions",
          api_app_id: APP_ID,
          team: { id: TEAM_ID },
          user: { id: userId },
          channel: { id: TICKED },
          container: { message_ts: "1700000000.1" },
          actions: [{
            action_id: actionId,
            block_id: "question",
            type: "button",
            value,
            action_ts: `17000000${Math.floor(Math.random() * 1e6)}.1`,
          }],
        }),
      }).toString(),
    );
    await response.body?.cancel();
    const pending = await o.fixture.pgDatabase.query<{ id: string }>(
      `select id from bakery.slack_interaction_receipts
        where organization_id = $1 and status = 'pending'
        order by received_at, id`,
      [o.fixture.organizationId],
    );
    for (const row of pending.rows) await processSlackInteraction(deps, row.id);
    return response.status;
  };
  const notes = () =>
    gate.sent.filter((request) => request.path === "/api/chat.postEphemeral")
      .map((request) => (request.body as { user: string; text: string }));
  return { press, notes };
}

Deno.test("a slash command from a linked Slack user whose Bakery membership ended is answered as not linked and does no work", async () => {
  await withSignedSlack(async (o, connectionId) => {
    await addChannel(o, connectionId, TICKED, {
      selected: true,
      available: true,
      archived: false,
    });
    assert((await linkMember(o, o.fixture.developerId!, MEMBER_SLACK_USER)).ok);
    const send = commandSender(o);
    assertEquals(await send(TICKED, MEMBER_SLACK_USER), null);

    await endMembership(o, o.fixture.developerId!);
    assertEquals(
      (await send(TICKED, MEMBER_SLACK_USER))?.text,
      SLACK_COMMAND_NOT_LINKED,
    );
    assertEquals(
      (await send(TICKED, "U0NEVERLINKED"))?.text,
      SLACK_COMMAND_NOT_LINKED,
    );
  });
});

Deno.test("a button press from a linked Slack user whose Bakery membership ended answers no question and stops no turn", async () => {
  await withSignedSlack(async (o) => {
    const recipientId = o.fixture.developerId!;
    assert((await linkMember(o, recipientId, MEMBER_SLACK_USER)).ok);
    const { questionId, turnId } = await seedQuestionAndTurn(o, recipientId);
    await endMembership(o, recipientId);
    const { press, notes } = presser(o);

    assertEquals(
      await press(
        SLACK_QUESTION_ANSWER_ACTION,
        encodeSlackAnswerValue({ questionId, version: 1, optionIndex: 1 }),
        MEMBER_SLACK_USER,
      ),
      200,
    );
    assertEquals(
      await press(
        SLACK_TURN_STOP_ACTION,
        encodeSlackStopValue({ turnId, version: 1 }),
        MEMBER_SLACK_USER,
      ),
      200,
    );
    const question = (await o.fixture.pgDatabase.query<
      { status: string; answered_by: string | null; version: number }
    >(
      "select status, answered_by, version from bakery.questions where id = $1",
      [questionId],
    )).rows[0]!;
    assertEquals(question, { status: "open", answered_by: null, version: 1 });
    const turn = (await o.fixture.pgDatabase.query<
      { status: string; version: number }
    >(
      "select status, version from bakery.conversation_turns where id = $1",
      [turnId],
    )).rows[0]!;
    assertEquals(turn, { status: "queued", version: 1 });
    assertEquals(
      notes().map((note) => [note.user, note.text]),
      [
        [MEMBER_SLACK_USER, SLACK_QUESTION_NOT_LINKED],
        [MEMBER_SLACK_USER, SLACK_QUESTION_NOT_LINKED],
      ],
    );
  });
});

Deno.test("a link callback replayed after the member unlinked does not restore the link", async () => {
  await withLinking(async (o) => {
    const cookie = o.fixture.developerCookie;
    const { started, result } = await callbackFor(o, cookie, {});
    assertEquals(result, "linked");
    const unlinked = await unlink(o.fixture, cookie);
    assertEquals(unlinked.status, 200, await unlinked.clone().text());
    await unlinked.body?.cancel();

    assertEquals(
      linkResult(
        await identityCallback(o.fixture, cookie, {
          code: "identity-code",
          state: started.state,
        }),
      ),
      "expired",
    );
    assertEquals(
      (await linkRows(o.fixture)).map((row) => [row.state, row.revoke_reason]),
      [["revoked", "unlinked_by_member"]],
    );
  });
});

Deno.test("an identity token whose user claim names another Slack user than its subject links nobody", async () => {
  await withLinking(async (o) => {
    const { started, result } = await callbackFor(
      o,
      o.fixture.developerCookie,
      {
        sub: SLACK_USER,
        "https://slack.com/user_id": "U0SOMEONEELSE",
      },
    );
    assert(result !== "linked" && result !== "relinked", String(result));
    assertEquals(
      (await attemptRow(o.fixture, started.state))?.status,
      "failed",
    );
    assertEquals(await linkRows(o.fixture), []);
  });
});

Deno.test("an identity token naming an Enterprise Grid the connected workspace is not part of links nobody", async () => {
  await withLinking(async (o) => {
    const { started, result } = await callbackFor(
      o,
      o.fixture.developerCookie,
      {
        "https://slack.com/enterprise_id": "E0OTHERGRID",
      },
    );
    assertEquals(result, "wrong_workspace");
    assertEquals(
      (await attemptRow(o.fixture, started.state))?.failure_code,
      "wrong_workspace",
    );
    assertEquals(await linkRows(o.fixture), []);
  });
});

Deno.test("a link completing after the member was removed from the organization links nobody", async () => {
  await withLinking(async (o) => {
    const cookie = o.fixture.developerCookie;
    const started = await startedLink(o.fixture, cookie);
    o.slack.state.idToken = await signIdToken(
      o.key,
      identityClaims(started.nonce),
    );
    await o.fixture.pgDatabase.query(
      `delete from bakery.organization_memberships
        where organization_id = $1 and principal_id = $2`,
      [o.fixture.organizationId, o.fixture.developerId],
    );
    const response = await identityCallback(o.fixture, cookie, {
      code: "identity-code",
      state: started.state,
    });
    if (response.status === 303) {
      const result = linkResult(response);
      assert(result !== "linked" && result !== "relinked", String(result));
    } else {
      assert(
        response.status >= 400 && response.status < 500,
        String(response.status),
      );
      await response.body?.cancel();
    }
    assertEquals(await linkRows(o.fixture), []);
    assertEquals(await completeLink(o, o.fixture.adminCookie), "linked");
    assertEquals(
      (await linkRows(o.fixture)).map((row) => row.principal_id),
      [o.fixture.adminId],
    );
  });
});

Deno.test("an organization-wide install that also names a workspace is refused and leaves no usable connection", async () => {
  const slack = fakeSlack({
    tokenResponse: {
      is_enterprise_install: true,
      enterprise: { id: "E0TESTGRID", name: "Test Grid" },
    },
  });
  const o = await open(slack, { signingSecret: SIGNING_SECRET });
  try {
    const attempt = await startAttempt(o.fixture);
    assertEquals(
      outcome(
        await slackCallback(o.fixture, {
          code: "slack-code-grid",
          state: attempt.url.searchParams.get("state")!,
        }),
      ),
      "enterprise_install",
    );
    assertEquals(await slackRows(o), {
      connections: 0,
      installations: 0,
      secrets: 0,
    });
    const refused = await commandPoster(o)(TICKED, MEMBER_SLACK_USER);
    assertEquals(refused.status, 401, await refused.clone().text());
    assertEquals(
      (await refused.json() as { code: string }).code,
      "AUTH_INVALID",
    );
  } finally {
    await o.finish();
  }
});

Deno.test("a slash command from a channel that was unticked, vanished from Slack or was archived is refused", async () => {
  await withSignedSlack(async (o, connectionId) => {
    assert((await linkMember(o, o.fixture.developerId!, MEMBER_SLACK_USER)).ok);
    const channels = {
      C0UNTICKED: { selected: true, available: true, archived: false },
      C0VANISHED: { selected: true, available: false, archived: false },
      C0ARCHIVED: { selected: true, available: true, archived: true },
    };
    for (const [id, facts] of Object.entries(channels)) {
      await addChannel(o, connectionId, id, facts);
    }
    const send = commandSender(o);
    assertEquals(await send("C0UNTICKED", MEMBER_SLACK_USER), null);
    await o.fixture.pgDatabase.query(
      `update bakery.integration_resources set selected = false
        where connection_id = $1 and external_id = 'C0UNTICKED'`,
      [connectionId],
    );
    for (const id of Object.keys(channels)) {
      assertEquals(
        (await send(id, MEMBER_SLACK_USER))?.text,
        SLACK_COMMAND_CHANNEL_NOT_TICKED,
        id,
      );
    }
  });
});
