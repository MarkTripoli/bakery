import { assert, assertEquals } from "@std/assert";
import { Hono } from "hono";
import { problemResponse } from "../../packages/contracts/src/http.ts";
import { withPgTransaction } from "../../packages/persistence/src/postgres.ts";
import type { AuthVariables } from "../../apps/server/src/modules/auth/middleware.ts";
import type { ProviderRequestPort } from "../../apps/server/src/modules/catalog/integration-gate.ts";
import type { CoordinatorEffect } from "../../apps/server/src/modules/conversation/coordinator.ts";
import { processNextConversationTurn } from "../../apps/server/src/modules/conversation/turn-runtime.ts";
import { linkSlackIdentity } from "../../apps/server/src/modules/integrations/slack-identity-links.ts";
import {
  mountSlackIntakeRoute,
  SLACK_EVENTS_PATH,
} from "../../apps/server/src/modules/integrations/slack-intake-routes.ts";
import {
  dueSlackOutbound,
  processSlackOutbound,
} from "../../apps/server/src/modules/integrations/slack-outbound.ts";
import {
  APP_ID,
  connectOnce,
  fakeSlack,
  open,
  type SentSlackRequest,
  slackGateDeps,
  TEAM_ID,
} from "./slack-connect.ts";
import { SLACK_BOT_SCOPES } from "../../packages/integration-slack/src/server/provider.ts";

export const SLACK_THREAD_SIGNING_SECRET = "slack-signing-secret-threads";
export const SLACK_THREAD_AUTHOR = "U0THREADAUTHOR";
export const SLACK_THREAD_CHANNEL = "C0THREADS";
export const SLACK_THREAD_BOT = "U0TESTBOT";
const BASE_URL = "https://bakery.example.test";
const encoder = new TextEncoder();

export type SlackThreadMode =
  | "answer"
  | "unavailable"
  | "misroute"
  | "lost"
  | "refused";

export type SlackThreadPlace = Readonly<{
  channel: string;
  historyScope: string;
}>;

export const SLACK_PUBLIC_CHANNEL: SlackThreadPlace = {
  channel: SLACK_THREAD_CHANNEL,
  historyScope: "channels:history",
};
export const SLACK_PRIVATE_CHANNEL: SlackThreadPlace = {
  channel: "G0PRIVATE",
  historyScope: "groups:history",
};
export const SLACK_DIRECT_MESSAGE: SlackThreadPlace = {
  channel: "D0DIRECT",
  historyScope: "im:history",
};
export const SLACK_GROUP_MESSAGE: SlackThreadPlace = {
  channel: "C0GROUPDM",
  historyScope: "mpim:history",
};
export const SLACK_THREAD_ELSEWHERE = "C0ELSEWHERE";

async function sign(timestamp: string, body: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(SLACK_THREAD_SIGNING_SECRET),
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

let posted = 0;

function slackAnswer(
  request: SentSlackRequest,
  mode: { current: SlackThreadMode },
  thread: { ts: string; text: string }[],
  place: SlackThreadPlace,
  scopes: readonly string[],
): unknown {
  if (request.path === "/api/chat.postMessage") {
    posted += 1;
    const body = request.body as { channel: string; text: string };
    thread.push({ ts: `1800000000.${posted}`, text: body.text });
    return {
      ok: true,
      channel: mode.current === "misroute"
        ? SLACK_THREAD_ELSEWHERE
        : body.channel,
      ts: `1800000000.${posted}`,
    };
  }
  if (request.path === "/api/conversations.replies") {
    const granted = scopes.includes(place.historyScope);
    return mode.current === "refused" || !granted
      ? { ok: false, error: "missing_scope", needed: place.historyScope }
      : { ok: true, messages: thread };
  }
  if (request.path === "/api/chat.update") {
    const body = request.body as { channel: string; ts: string };
    return { ok: true, channel: body.channel, ts: body.ts };
  }
  if (request.path === "/api/conversations.history") {
    return { ok: true, messages: [] };
  }
  return { ok: false, error: "unknown_method" };
}

export async function openSlackThreadWorld(
  place: SlackThreadPlace = SLACK_PUBLIC_CHANNEL,
  scopes: readonly string[] = SLACK_BOT_SCOPES,
) {
  const o = await open(
    fakeSlack({ tokenResponse: { scope: scopes.join(",") } }),
    {
      signingSecret: SLACK_THREAD_SIGNING_SECRET,
    },
  );
  try {
    await connectOnce(o);
  } catch (error) {
    await o.finish();
    throw error;
  }
  const f = o.fixture;
  const pg = f.pgDatabase;
  const authorId = f.developerId!;
  const agentId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  await pg.query(
    `insert into bakery.agent_definitions (id, organization_id, slug, name)
     values ($1, $2, 'coordinator', 'Coordinator')
     on conflict do nothing`,
    [agentId, f.organizationId],
  );
  const agent = (await pg.query<{ id: string }>(
    `select id from bakery.agent_definitions
      where organization_id = $1 and slug = 'coordinator'`,
    [f.organizationId],
  )).rows[0]!.id;
  await pg.query(
    `insert into bakery.agent_versions
       (id, organization_id, agent_id, revision, config, digest, created_by)
     values ($1, $2, $3, 1, '{}'::jsonb, $4, $5)`,
    [versionId, f.organizationId, agent, `digest-${versionId}`, f.adminId],
  );
  await pg.query(
    `update bakery.agent_definitions set active_version_id = $3
      where organization_id = $1 and id = $2`,
    [f.organizationId, agent, versionId],
  );
  assert(
    (await withPgTransaction(
      f.runtimePgDatabase,
      (tx) =>
        linkSlackIdentity(tx, {
          organizationId: f.organizationId,
          principalId: authorId,
          identity: {
            appId: APP_ID,
            teamId: TEAM_ID,
            userId: SLACK_THREAD_AUTHOR,
          },
          verifiedAt: new Date(),
        }),
    )).ok,
  );
  const mode: { current: SlackThreadMode } = { current: "answer" };
  const thread: { ts: string; text: string }[] = [];
  const gate = slackGateDeps(
    f.runtimePgDatabase,
    (request) => slackAnswer(request, mode, thread, place, scopes),
  );
  const base = gate.deps.providerRequests!;
  const providerRequests: ProviderRequestPort = {
    request: async (...args) => {
      if (mode.current === "unavailable") {
        throw new Error("Slack answered 503");
      }
      const answer = await base.request(...args);
      if (
        mode.current === "lost" &&
        gate.sent.at(-1)?.path === "/api/chat.postMessage"
      ) {
        mode.current = "answer";
        throw new Error("Slack connection reset after the post");
      }
      return answer;
    },
  };
  const deps = {
    database: f.runtimePgDatabase,
    publicBaseUrl: BASE_URL,
    registry: gate.deps.registry,
    providerRequests,
  };
  const app = new Hono<{ Variables: AuthVariables }>();
  app.onError((error, context) =>
    problemResponse(context, error, { publicBaseUrl: BASE_URL })
  );
  mountSlackIntakeRoute(app, {
    database: f.runtimePgDatabase,
    secretsKey: o.secretsKey,
  });
  const mention = async (
    input: Readonly<
      { eventId: string; ts: string; text: string; threadTs?: string }
    >,
  ) => {
    const body = JSON.stringify({
      type: "event_callback",
      event_id: input.eventId,
      api_app_id: APP_ID,
      team_id: TEAM_ID,
      authorizations: [{ team_id: TEAM_ID, user_id: SLACK_THREAD_BOT }],
      event: {
        type: "app_mention",
        channel: place.channel,
        user: SLACK_THREAD_AUTHOR,
        ts: input.ts,
        ...(input.threadTs === undefined ? {} : { thread_ts: input.threadTs }),
        text: input.text,
      },
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const response = await app.fetch(
      new Request(`${BASE_URL}${SLACK_EVENTS_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-slack-request-timestamp": timestamp,
          "x-slack-signature": await sign(timestamp, body),
        },
        body,
      }),
    );
    const answer = await response.json() as {
      disposition?: string;
      receiptId?: string | null;
    };
    return { status: response.status, ...answer };
  };
  const binding = async () =>
    (await pg.query<{ conversation_id: string; thread_ts: string }>(
      `select conversation_id, thread_ts from bakery.slack_thread_bindings
        where organization_id = $1 order by created_at, id`,
      [f.organizationId],
    )).rows;
  const runTurn = async (
    conversationId: string,
    effects: readonly CoordinatorEffect[],
  ) =>
    await processNextConversationTurn({
      database: f.runtimePgDatabase,
      executor: {
        execute: () => Promise.resolve({ status: "completed", effects }),
      },
    }, { organizationId: f.organizationId, conversationId });
  const outbound = async () =>
    (await pg.query<{
      id: string;
      kind: string;
      state: string;
      attempts: number;
      failure_code: string | null;
      slack_ts: string | null;
      body: string;
    }>(
      `select id, kind, state, attempts, failure_code, slack_ts, body
         from bakery.slack_outbound_messages
        where organization_id = $1 order by created_at, id`,
      [f.organizationId],
    )).rows;
  const copyEvents = async (eventType: string) =>
    (await pg.query<{ aggregate_id: string; payload: Record<string, unknown> }>(
      `select aggregate_id, payload from bakery.domain_events
        where organization_id = $1 and event_type = $2
        order by organization_sequence`,
      [f.organizationId, eventType],
    )).rows;
  const sendDue = async () => {
    const results = [];
    for (const id of await dueSlackOutbound(f.runtimePgDatabase)) {
      results.push(await processSlackOutbound(deps, id));
    }
    return results;
  };
  const makeDue = async () => {
    await pg.query(
      `update bakery.slack_outbound_messages set next_attempt_at = now()
        where organization_id = $1`,
      [f.organizationId],
    );
  };
  const posts = () =>
    gate.sent.filter((request) => request.path === "/api/chat.postMessage");
  const updates = () =>
    gate.sent.filter((request) => request.path === "/api/chat.update");
  return {
    f,
    pg,
    mode,
    mention,
    binding,
    runTurn,
    outbound,
    copyEvents,
    sendDue,
    makeDue,
    posts,
    updates,
    finish: async () => {
      try {
        await pg.query(
          `delete from bakery.slack_outbound_messages
            where organization_id = $1`,
          [f.organizationId],
        );
        await pg.query(
          `delete from bakery.slack_thread_bindings
            where organization_id = $1`,
          [f.organizationId],
        );
        await pg.query(
          `delete from bakery.external_identity_links
            where organization_id = $1`,
          [f.organizationId],
        );
      } finally {
        await o.finish();
      }
    },
  };
}

export function assertAccepted(
  answer: { status: number; disposition?: string },
) {
  assertEquals(answer.status, 200);
  assertEquals(answer.disposition, "accepted");
}
