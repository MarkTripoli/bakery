import { assert, assertEquals } from "@std/assert";
import { Hono } from "hono";
import { cleanupAuthFixture } from "../helpers/auth.ts";
import { problemResponse } from "../../packages/contracts/src/http.ts";
import { withPgTransaction } from "../../packages/persistence/src/postgres.ts";
import { linkSlackIdentity } from "../../apps/server/src/modules/integrations/slack-identity-links.ts";
import {
  mountSlackInteractionRoute,
  SLACK_INTERACTIONS_PATH,
} from "../../apps/server/src/modules/integrations/slack-intake-routes.ts";
import { processSlackInteraction } from "../../apps/server/src/modules/integrations/slack-interactions.ts";
import {
  encodeSlackAnswerValue,
  encodeSlackStopValue,
  SLACK_QUESTION_ANSWER_ACTION,
  SLACK_TURN_STOP_ACTION,
} from "../../apps/server/src/modules/integrations/slack-question-buttons.ts";
import {
  SLACK_QUESTION_EXPIRED,
  SLACK_QUESTION_NOT_LINKED,
  SLACK_QUESTION_NOT_YOURS,
  SLACK_QUESTION_STALE,
  SLACK_TURN_STALE,
  SLACK_TURN_STOPPED,
  slackQuestionAlreadyAnswered,
  slackQuestionAnswered,
} from "../../apps/server/src/modules/integrations/slack-question-presses.ts";
import type { AuthVariables } from "../../apps/server/src/modules/auth/middleware.ts";
import { addMember } from "../helpers/run-requests.ts";
import {
  APP_ID,
  connectOnce,
  fakeSlack,
  open,
  type SentSlackRequest,
  slackGateDeps,
  TEAM_ID,
} from "../helpers/slack-connect.ts";

const SIGNING_SECRET = "slack-signing-secret-questions";
const CHANNEL = "C0THREAD";
const RECIPIENT = "U0RECIPIENT";
const STRANGER = "U0STRANGER";
const UNLINKED = "U0UNLINKED";
const VIEWER = "U0VIEWER";
const BASE_URL = "https://bakery.example.test";
const OPTIONS = [
  { id: "main", label: "Main branch" },
  { id: "release", label: "Release branch" },
];
const encoder = new TextEncoder();

function slackAnswer(): (request: SentSlackRequest) => unknown {
  return (request) => {
    if (request.path === "/api/chat.postEphemeral") {
      return { ok: true, message_ts: "1700000099.1" };
    }
    return { ok: false, error: "unknown_method" };
  };
}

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

type Question = Readonly<{
  status: string;
  answer: unknown;
  answered_by: string | null;
  version: number;
}>;

async function world() {
  const o = await open(fakeSlack(), { signingSecret: SIGNING_SECRET });
  try {
    return await worldIn(o);
  } catch (error) {
    await o.finish();
    throw error;
  }
}

async function worldIn(o: Awaited<ReturnType<typeof open>>) {
  await connectOnce(o);
  const f = o.fixture;
  const recipientId = f.developerId!;
  const pg = f.pgDatabase;
  const stranger = await addMember(f, "Stranger Member", "developer");
  const viewer = await addMember(f, "Viewer Member", "viewer");
  const applicationId = crypto.randomUUID();
  const conversationId = crypto.randomUUID();
  const taskId = crypto.randomUUID();
  await pg.query(
    `insert into bakery.applications (id, organization_id, slug, name)
     values ($1::uuid, $2, $1::text, 'Questions')`,
    [applicationId, f.organizationId],
  );
  await pg.query(
    `insert into bakery.conversations
       (id, organization_id, application_id, title, created_by)
     values ($1, $2, $3, 'Questions', $4)`,
    [conversationId, f.organizationId, applicationId, f.adminId],
  );
  await pg.query(
    `insert into bakery.tasks (id, organization_id, application_id,
       conversation_id, title, task_type, created_by)
     values ($1, $2, $3, $4, 'Pick a branch', 'feature', $5)`,
    [taskId, f.organizationId, applicationId, conversationId, f.adminId],
  );
  const gate = slackGateDeps(f.runtimePgDatabase, slackAnswer());
  const deps = {
    database: f.runtimePgDatabase,
    publicBaseUrl: BASE_URL,
    registry: gate.deps.registry,
    providerRequests: gate.deps.providerRequests!,
  };
  const app = new Hono<{ Variables: AuthVariables }>();
  app.onError((error, context) =>
    problemResponse(context, error, { publicBaseUrl: BASE_URL })
  );
  mountSlackInteractionRoute(app, {
    database: deps.database,
    secretsKey: o.secretsKey,
  });
  const link = (principalId: string, userId: string) =>
    withPgTransaction(f.runtimePgDatabase, (tx) =>
      linkSlackIdentity(tx, {
        organizationId: f.organizationId,
        principalId,
        identity: { appId: APP_ID, teamId: TEAM_ID, userId },
        verifiedAt: new Date(),
      }));
  const ask = async (input: { version?: number; expired?: boolean } = {}) => {
    const id = crypto.randomUUID();
    await pg.query(
      `insert into bakery.questions (
         id, organization_id, kind, conversation_id, task_id, generation,
         prompt, options, audience, status, version, expires_at)
       values ($1, $2, 'question', $3, $4, 1, 'Which branch?', $5::jsonb,
               $6::jsonb, 'open', $7,
               case when $8 then now() - interval '1 minute'
                    else now() + interval '1 day' end)`,
      [
        id,
        f.organizationId,
        conversationId,
        taskId,
        JSON.stringify(OPTIONS),
        JSON.stringify({ type: "principals", principalIds: [recipientId] }),
        input.version ?? 1,
        input.expired === true,
      ],
    );
    return id;
  };
  const startTurn = async () => {
    const messageId = crypto.randomUUID();
    await pg.query(
      `insert into bakery.messages (
         id, organization_id, conversation_id, author_id, message_type, body,
         client_message_id, sequence, intent
       ) values ($1, $2, $3, $4, 'user', 'plan it', $5,
         (select coalesce(max(sequence), 0) + 1 from bakery.messages
           where conversation_id = $3), 'agent_request')`,
      [
        messageId,
        f.organizationId,
        conversationId,
        recipientId,
        crypto.randomUUID(),
      ],
    );
    const turnId = crypto.randomUUID();
    await pg.query(
      `insert into bakery.conversation_turns (
         id, organization_id, conversation_id, trigger_message_id, status,
         context_through_sequence
       ) values ($1, $2, $3, $4, 'queued', 1)`,
      [turnId, f.organizationId, conversationId, messageId],
    );
    return turnId;
  };
  const pressValue = async (
    actionId: string,
    value: string,
    userId: string,
  ) => {
    const body = new URLSearchParams({
      payload: JSON.stringify({
        type: "block_actions",
        api_app_id: APP_ID,
        team: { id: TEAM_ID },
        user: { id: userId },
        channel: { id: CHANNEL },
        container: { message_ts: "1700000000.1" },
        actions: [{
          action_id: actionId,
          block_id: "question",
          type: "button",
          value,
          action_ts: `17000000${Math.floor(Math.random() * 1e6)}.1`,
        }],
      }),
    }).toString();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const response = await app.fetch(
      new Request(`${BASE_URL}${SLACK_INTERACTIONS_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-slack-request-timestamp": timestamp,
          "x-slack-signature": await sign(timestamp, body),
        },
        body,
      }),
    );
    await response.body?.cancel();
    const pending = await pg.query<{ id: string }>(
      `select id from bakery.slack_interaction_receipts
        where organization_id = $1 and status = 'pending'
        order by received_at, id`,
      [f.organizationId],
    );
    for (const row of pending.rows) {
      await processSlackInteraction(deps, row.id);
    }
    return response.status;
  };
  const answer = (
    questionId: string,
    userId: string,
    version = 1,
    optionIndex = 1,
  ) =>
    pressValue(
      SLACK_QUESTION_ANSWER_ACTION,
      encodeSlackAnswerValue({ questionId, version, optionIndex }),
      userId,
    );
  const stop = (turnId: string, userId: string, version = 1) =>
    pressValue(
      SLACK_TURN_STOP_ACTION,
      encodeSlackStopValue({ turnId, version }),
      userId,
    );
  const question = async (id: string) =>
    (await pg.query<Question>(
      `select status, answer, answered_by, version from bakery.questions
        where organization_id = $1 and id = $2`,
      [f.organizationId, id],
    )).rows[0]!;
  const turn = async (id: string) =>
    (await pg.query<{ status: string; version: number }>(
      `select status, version from bakery.conversation_turns
        where organization_id = $1 and id = $2`,
      [f.organizationId, id],
    )).rows[0]!;
  const name = async (principalId: string) =>
    (await pg.query<{ name: string }>(
      "select display_name as name from bakery.principals where id = $1",
      [principalId],
    )).rows[0]!.name;
  const notes = () =>
    gate.sent.filter((request) => request.path === "/api/chat.postEphemeral")
      .map((request) =>
        request.body as {
          channel: string;
          user: string;
          text: string;
          blocks?: {
            type: string;
            elements?: { url?: string; text?: { text: string } }[];
          }[];
        }
      );
  return {
    f,
    recipientId,
    strangerId: stranger.principalId,
    viewerId: viewer.principalId,
    link,
    ask,
    startTurn,
    answer,
    stop,
    question,
    turn,
    name,
    notes,
    finish: async () => {
      try {
        for (
          const table of [
            "external_identity_links",
            "slack_interaction_receipts",
          ]
        ) {
          await pg.query(
            `delete from bakery.${table} where organization_id = $1`,
            [f.organizationId],
          );
        }
        await cleanupAuthFixture(pg, [stranger.email, viewer.email]);
      } finally {
        await o.finish();
      }
    },
  };
}

Deno.test("the asked person answers with an option and gets one confirmation", async () => {
  const w = await world();
  try {
    assert((await w.link(w.recipientId, RECIPIENT)).ok);
    const questionId = await w.ask();
    assertEquals(await w.answer(questionId, RECIPIENT), 200);
    const answered = await w.question(questionId);
    assertEquals(answered.status, "answered");
    assertEquals(answered.answer, { optionId: "release" });
    assertEquals(answered.answered_by, w.recipientId);
    assertEquals(
      w.notes().map((note) => [note.channel, note.user, note.text]),
      [
        [CHANNEL, RECIPIENT, slackQuestionAnswered("Release branch")],
      ],
    );
  } finally {
    await w.finish();
  }
});

Deno.test("a second press on an answered question is told who already answered", async () => {
  const w = await world();
  try {
    assert((await w.link(w.recipientId, RECIPIENT)).ok);
    const questionId = await w.ask();
    await w.answer(questionId, RECIPIENT, 1, 1);
    const answeredVersion = (await w.question(questionId)).version;
    assertEquals(await w.answer(questionId, RECIPIENT, 1, 0), 200);
    const after = await w.question(questionId);
    assertEquals(after.answer, { optionId: "release" });
    assertEquals(after.version, answeredVersion);
    assertEquals(w.notes().map((note) => note.text), [
      slackQuestionAnswered("Release branch"),
      slackQuestionAlreadyAnswered(await w.name(w.recipientId)),
    ]);
  } finally {
    await w.finish();
  }
});

Deno.test("a press carrying an old question version is stale and changes nothing", async () => {
  const w = await world();
  try {
    assert((await w.link(w.recipientId, RECIPIENT)).ok);
    const questionId = await w.ask({ version: 2 });
    assertEquals(await w.answer(questionId, RECIPIENT, 1), 200);
    assertEquals(await w.question(questionId), {
      status: "open",
      answer: null,
      answered_by: null,
      version: 2,
    });
    assertEquals(w.notes().map((note) => note.text), [SLACK_QUESTION_STALE]);
  } finally {
    await w.finish();
  }
});

Deno.test("a press on an expired question gets the expired notice", async () => {
  const w = await world();
  try {
    assert((await w.link(w.recipientId, RECIPIENT)).ok);
    const questionId = await w.ask({ expired: true });
    assertEquals(await w.answer(questionId, RECIPIENT), 200);
    assertEquals((await w.question(questionId)).answer, null);
    assertEquals(w.notes().map((note) => note.text), [SLACK_QUESTION_EXPIRED]);
  } finally {
    await w.finish();
  }
});

Deno.test("a linked member outside the question's audience is told it is not theirs", async () => {
  const w = await world();
  try {
    assert((await w.link(w.strangerId, STRANGER)).ok);
    const questionId = await w.ask();
    assertEquals(await w.answer(questionId, STRANGER), 200);
    assertEquals((await w.question(questionId)).status, "open");
    assertEquals(w.notes().map((note) => note.text), [
      SLACK_QUESTION_NOT_YOURS,
    ]);
  } finally {
    await w.finish();
  }
});

Deno.test("an unlinked Slack user gets the link-your-account button and nothing is answered", async () => {
  const w = await world();
  try {
    const questionId = await w.ask();
    assertEquals(await w.answer(questionId, UNLINKED), 200);
    assertEquals((await w.question(questionId)).status, "open");
    const [note] = w.notes();
    assertEquals([note!.user, note!.text], [
      UNLINKED,
      SLACK_QUESTION_NOT_LINKED,
    ]);
    const button = note!.blocks?.find((block) => block.type === "actions")
      ?.elements?.[0];
    assertEquals(button?.text?.text, "Link your account");
    assertEquals(
      button?.url,
      `${BASE_URL}/settings/security?organization=${w.f.organizationId}#slack`,
    );
  } finally {
    await w.finish();
  }
});

Deno.test("Stop from an allowed person cancels the turn at its current version", async () => {
  const w = await world();
  try {
    assert((await w.link(w.recipientId, RECIPIENT)).ok);
    const turnId = await w.startTurn();
    assertEquals(await w.stop(turnId, RECIPIENT), 200);
    assertEquals(await w.turn(turnId), { status: "canceled", version: 2 });
    assertEquals(w.notes().map((note) => note.text), [SLACK_TURN_STOPPED]);
  } finally {
    await w.finish();
  }
});

Deno.test("Stop carrying an old turn version is stale and leaves the turn running", async () => {
  const w = await world();
  try {
    assert((await w.link(w.recipientId, RECIPIENT)).ok);
    const turnId = await w.startTurn();
    await w.f.pgDatabase.query(
      `update bakery.conversation_turns set version = 3 where id = $1`,
      [turnId],
    );
    assertEquals(await w.stop(turnId, RECIPIENT, 1), 200);
    assertEquals(await w.turn(turnId), { status: "queued", version: 3 });
    assertEquals(w.notes().map((note) => note.text), [SLACK_TURN_STALE]);
  } finally {
    await w.finish();
  }
});

Deno.test("Stop from a linked member without the stop permission is refused and the turn stays queued", async () => {
  const w = await world();
  try {
    assert((await w.link(w.viewerId, VIEWER)).ok);
    const turnId = await w.startTurn();
    assertEquals(await w.stop(turnId, VIEWER), 200);
    assertEquals(await w.turn(turnId), { status: "queued", version: 1 });
    assertEquals(w.notes().map((note) => note.text), [
      SLACK_QUESTION_NOT_YOURS,
    ]);
  } finally {
    await w.finish();
  }
});

Deno.test("a press on a question id that does not exist is told it is not theirs", async () => {
  const w = await world();
  try {
    assert((await w.link(w.recipientId, RECIPIENT)).ok);
    const questionId = await w.ask();
    assertEquals(await w.answer(crypto.randomUUID(), RECIPIENT), 200);
    assertEquals((await w.question(questionId)).status, "open");
    assertEquals(w.notes().map((note) => note.text), [
      SLACK_QUESTION_NOT_YOURS,
    ]);
  } finally {
    await w.finish();
  }
});

Deno.test("a press naming an option the question does not have is stale and answers nothing", async () => {
  const w = await world();
  try {
    assert((await w.link(w.recipientId, RECIPIENT)).ok);
    const questionId = await w.ask();
    assertEquals(await w.answer(questionId, RECIPIENT, 1, OPTIONS.length), 200);
    assertEquals((await w.question(questionId)).status, "open");
    assertEquals(w.notes().map((note) => note.text), [SLACK_QUESTION_STALE]);
  } finally {
    await w.finish();
  }
});
