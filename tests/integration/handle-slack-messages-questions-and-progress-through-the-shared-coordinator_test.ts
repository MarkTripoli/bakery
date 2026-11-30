import { assert, assertEquals } from "@std/assert";
import { Hono } from "hono";
import { cleanupAuthFixture } from "../helpers/auth.ts";
import { problemResponse } from "../../packages/contracts/src/http.ts";
import { withPgTransaction } from "../../packages/persistence/src/postgres.ts";
import { requestHumanApproval } from "../../apps/server/src/modules/work/human-approval-store.ts";
import { linkSlackIdentity } from "../../apps/server/src/modules/integrations/slack-identity-links.ts";
import {
  mountSlackInteractionRoute,
  SLACK_INTERACTIONS_PATH,
} from "../../apps/server/src/modules/integrations/slack-intake-routes.ts";
import { INTAKE_MAX_BODY_BYTES } from "../../apps/server/src/modules/integrations/intake-body.ts";
import {
  dueSlackInteractions,
  processSlackInteraction,
  SLACK_INTERACTION_RECEIVED_EVENT,
} from "../../apps/server/src/modules/integrations/slack-interactions.ts";
import type { ProviderRequestPort } from "../../apps/server/src/modules/catalog/integration-gate.ts";
import type { AuthVariables } from "../../apps/server/src/modules/auth/middleware.ts";
import { seedRun } from "../helpers/run-requests.ts";
import { SLACK_BOT_SCOPES } from "../../packages/integration-slack/src/server/provider.ts";
import {
  openSlackThreadWorld,
  SLACK_DIRECT_MESSAGE,
  SLACK_GROUP_MESSAGE,
  SLACK_PRIVATE_CHANNEL,
  SLACK_PUBLIC_CHANNEL,
  type SlackThreadPlace,
} from "../helpers/slack-thread-world.ts";
import {
  APP_ID,
  connectOnce,
  fakeSlack,
  open,
  type SentSlackRequest,
  slackGateDeps,
  TEAM_ID,
} from "../helpers/slack-connect.ts";

const SIGNING_SECRET = "slack-signing-secret-receipts";
const DM = "D0RECEIPTS";
const RECIPIENT = "U0RECIPIENT";
const BASE_URL = "https://bakery.example.test";
const encoder = new TextEncoder();

type SlackMode = "answer" | "fail" | "hang";

function slackAnswer(request: SentSlackRequest): unknown {
  if (request.path === "/api/chat.update") {
    const body = request.body as { channel: string; ts: string };
    return { ok: true, channel: body.channel, ts: body.ts };
  }
  if (request.path === "/api/chat.postEphemeral") {
    return { ok: true, message_ts: "1700000099.1" };
  }
  if (request.path === "/api/conversations.history") {
    return { ok: true, messages: [] };
  }
  return { ok: false, error: "unknown_method" };
}

async function sign(timestamp: string, body: string, secret: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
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

function pressBody(
  requestId: string,
  action: "approve" | "reject",
  actionTs: string,
): string {
  return new URLSearchParams({
    payload: JSON.stringify({
      type: "block_actions",
      api_app_id: APP_ID,
      team: { id: TEAM_ID },
      user: { id: RECIPIENT },
      channel: { id: DM },
      container: { message_ts: "1700000000.1" },
      actions: [{
        action_id: action,
        block_id: "request",
        type: "button",
        value: requestId,
        action_ts: actionTs,
      }],
    }),
  }).toString();
}

let pressCount = 0;
function nextActionTs(): string {
  pressCount += 1;
  return `1700000${String(Date.now() % 1000).padStart(3, "0")}.${pressCount}`;
}

async function world() {
  const o = await open(fakeSlack(), { signingSecret: SIGNING_SECRET });
  try {
    await connectOnce(o);
  } catch (error) {
    await o.finish();
    throw error;
  }
  const f = o.fixture;
  const pg = f.pgDatabase;
  const recipientId = f.developerId!;
  const applicationId = crypto.randomUUID();
  const conversationId = crypto.randomUUID();
  const taskId = crypto.randomUUID();
  await pg.query(
    `insert into bakery.applications (id, organization_id, slug, name)
     values ($1::uuid, $2, $1::text, 'Receipts')`,
    [applicationId, f.organizationId],
  );
  await pg.query(
    `insert into bakery.conversations
       (id, organization_id, application_id, title, created_by)
     values ($1, $2, $3, 'Receipts', $4)`,
    [conversationId, f.organizationId, applicationId, f.adminId],
  );
  await pg.query(
    `insert into bakery.tasks (id, organization_id, application_id,
       conversation_id, title, task_type, created_by)
     values ($1, $2, $3, $4, 'Ship the release', 'feature', $5)`,
    [taskId, f.organizationId, applicationId, conversationId, f.adminId],
  );
  const run = await seedRun({
    pgDatabase: pg,
    organizationId: f.organizationId,
    principalId: f.adminId,
    taskId,
  });
  const gate = slackGateDeps(f.runtimePgDatabase, slackAnswer);
  const mode: { current: SlackMode } = { current: "answer" };
  const base = gate.deps.providerRequests!;
  const providerRequests: ProviderRequestPort = {
    request: (...args) =>
      mode.current === "hang"
        ? new Promise<never>(() => undefined)
        : mode.current === "fail"
        ? Promise.reject(new Error("Slack answered 500"))
        : base.request(...args),
  };
  const deps = {
    database: f.runtimePgDatabase,
    publicBaseUrl: BASE_URL,
    registry: gate.deps.registry,
    providerRequests,
    replyDeadlineMs: 200,
  };
  const app = new Hono<{ Variables: AuthVariables }>();
  app.onError((error, context) =>
    problemResponse(context, error, { publicBaseUrl: BASE_URL })
  );
  mountSlackInteractionRoute(app, {
    database: f.runtimePgDatabase,
    secretsKey: o.secretsKey,
  });
  assert(
    (await withPgTransaction(
      f.runtimePgDatabase,
      (tx) =>
        linkSlackIdentity(tx, {
          organizationId: f.organizationId,
          principalId: recipientId,
          identity: { appId: APP_ID, teamId: TEAM_ID, userId: RECIPIENT },
          verifiedAt: new Date(),
        }),
    )).ok,
  );
  const asked = await withPgTransaction(
    pg,
    (transaction) =>
      requestHumanApproval(transaction, {
        organizationId: f.organizationId,
        runId: run.runId,
        taskId,
        conversationId,
        stepKey: "human.approval",
        prompt: "Ship it?",
        audience: [recipientId],
        ownerPrincipalId: recipientId,
        traceId: crypto.randomUUID(),
        applicationId,
        repositoryId: null,
      }),
  );
  const requestId = (await pg.query<{ id: string }>(
    `select id from bakery.person_requests
      where organization_id = $1 and target_id = $2`,
    [f.organizationId, asked.approvalId],
  )).rows[0]!.id;
  const post = async (
    body: string,
    secret: string | null = SIGNING_SECRET,
  ) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const headers = new Headers({
      "content-type": "application/x-www-form-urlencoded",
      "x-slack-request-timestamp": timestamp,
    });
    if (secret !== null) {
      headers.set("x-slack-signature", await sign(timestamp, body, secret));
    }
    const response = await app.fetch(
      new Request(`${BASE_URL}${SLACK_INTERACTIONS_PATH}`, {
        method: "POST",
        headers,
        body,
      }),
    );
    await response.body?.cancel();
    return response.status;
  };
  const receipts = async () =>
    (await pg.query<
      {
        id: string;
        status: string;
        outcome: string | null;
        failure_code: string | null;
        attempts: number;
      }
    >(
      `select id, status, outcome, failure_code, attempts
         from bakery.slack_interaction_receipts
        where organization_id = $1 order by received_at, id`,
      [f.organizationId],
    )).rows;
  const wakeEvents = async () =>
    Number(
      (await pg.query<{ count: string }>(
        `select count(*)::text as count from bakery.domain_events
          where organization_id = $1 and event_type = $2`,
        [f.organizationId, SLACK_INTERACTION_RECEIVED_EVENT],
      )).rows[0]!.count,
    );
  const approval = async () =>
    (await pg.query<
      { status: string; decision: string | null; decided_by: string | null }
    >(
      `select status, decision, decided_by from bakery.questions
        where organization_id = $1 and id = $2`,
      [f.organizationId, asked.approvalId],
    )).rows[0]!;
  const decisions = async () =>
    (await pg.query<{ kind: string }>(
      `select kind from bakery.decisions_ledger
        where subject_id = $1 and kind in ('approval', 'rejection')`,
      [asked.approvalId],
    )).rows;
  return {
    pg,
    database: f.runtimePgDatabase,
    recipientId,
    requestId,
    mode,
    post,
    receipts,
    wakeEvents,
    approval,
    decisions,
    process: (receiptId: string) => processSlackInteraction(deps, receiptId),
    ephemerals: () =>
      gate.sent.filter((request) => request.path === "/api/chat.postEphemeral"),
    finish: async () => {
      try {
        for (
          const table of [
            "slack_interaction_receipts",
            "external_identity_links",
            "person_request_deliveries",
            "run_power_grants",
            "person_requests",
            "decisions_ledger",
          ]
        ) {
          await pg.query(
            `delete from bakery.${table} where organization_id = $1`,
            [f.organizationId],
          );
        }
        await cleanupAuthFixture(pg, []);
      } finally {
        await o.finish();
      }
    },
  };
}

Deno.test("a signed interaction is committed as a receipt before Slack hears 200, and a retry does not decide twice", async () => {
  const w = await world();
  try {
    const body = pressBody(w.requestId, "approve", nextActionTs());
    assertEquals(await w.post(body), 200);
    const [receipt] = await w.receipts();
    assertEquals(receipt?.status, "pending");
    assertEquals(await w.wakeEvents(), 1);
    assertEquals((await w.approval()).status, "open");
    assertEquals(await w.post(body), 200);
    assertEquals((await w.receipts()).length, 1);
    assertEquals(await w.wakeEvents(), 1);
    assertEquals(await w.process(receipt!.id), {
      kind: "completed",
      outcome: "decided",
    });
    assertEquals(await w.process(receipt!.id), { kind: "skipped" });
    assertEquals(await w.post(body), 200);
    assertEquals(await w.approval(), {
      status: "answered",
      decision: "approve",
      decided_by: w.recipientId,
    });
    assertEquals(await w.decisions(), [{ kind: "approval" }]);
    const [settled] = await w.receipts();
    assertEquals(
      [settled?.status, settled?.outcome, settled?.failure_code],
      ["completed", "decided", null],
    );
  } finally {
    await w.finish();
  }
});

Deno.test("a retry with the same press key but different bytes is refused and stores nothing new", async () => {
  const w = await world();
  try {
    const actionTs = nextActionTs();
    assertEquals(
      await w.post(pressBody(w.requestId, "approve", actionTs)),
      200,
    );
    assertEquals(await w.post(pressBody(w.requestId, "reject", actionTs)), 422);
    assertEquals((await w.receipts()).length, 1);
    assertEquals(await w.wakeEvents(), 1);
  } finally {
    await w.finish();
  }
});

Deno.test("an interaction whose app cannot be read is refused and nothing is stored", async () => {
  const w = await world();
  try {
    const unreadable = "payload=%7Bnot-json";
    assertEquals(await w.post(unreadable, "not-the-secret"), 401);
    assertEquals(await w.post(unreadable, null), 401);
    assertEquals(await w.post(unreadable), 401);
    assertEquals(await w.receipts(), []);
    assertEquals(await w.wakeEvents(), 0);
  } finally {
    await w.finish();
  }
});

Deno.test("a press with a bad signature is refused and nothing is stored or decided", async () => {
  const w = await world();
  try {
    const body = pressBody(w.requestId, "approve", nextActionTs());
    assertEquals(await w.post(body, "not-the-secret"), 401);
    assertEquals(await w.post(body, null), 401);
    assertEquals(await w.receipts(), []);
    assertEquals(await w.wakeEvents(), 0);
    assertEquals((await w.approval()).status, "open");
    assertEquals(await w.decisions(), []);
  } finally {
    await w.finish();
  }
});

Deno.test("a body over the intake limit is refused and nothing is stored", async () => {
  const w = await world();
  try {
    const body = `${pressBody(w.requestId, "approve", nextActionTs())}&pad=${
      "a".repeat(INTAKE_MAX_BODY_BYTES)
    }`;
    assertEquals(await w.post(body), 413);
    assertEquals(await w.receipts(), []);
    assertEquals(await w.wakeEvents(), 0);
    assertEquals((await w.approval()).status, "open");
  } finally {
    await w.finish();
  }
});

Deno.test("a reply that fails or times out is recorded on its receipt while the decision stays committed", async () => {
  const w = await world();
  try {
    assertEquals(
      await w.post(pressBody(w.requestId, "reject", nextActionTs())),
      200,
    );
    const [first] = await w.receipts();
    assertEquals(await w.process(first!.id), {
      kind: "completed",
      outcome: "decided",
    });
    assertEquals(await w.approval(), {
      status: "answered",
      decision: "reject",
      decided_by: w.recipientId,
    });
    assertEquals(await w.decisions(), [{ kind: "rejection" }]);
    w.mode.current = "fail";
    assertEquals(
      await w.post(pressBody(w.requestId, "approve", nextActionTs())),
      200,
    );
    const second = (await w.receipts())[1]!;
    assertEquals(await w.process(second.id), {
      kind: "failed",
      outcome: "already_decided",
      code: "reply_not_shown",
    });
    w.mode.current = "hang";
    assertEquals(
      await w.post(pressBody(w.requestId, "approve", nextActionTs())),
      200,
    );
    const third = (await w.receipts())[2]!;
    assertEquals(await w.process(third.id), {
      kind: "failed",
      outcome: "already_decided",
      code: "reply_timeout",
    });
    const settled = await w.receipts();
    assertEquals(
      settled.slice(1).map((row) => [row.status, row.failure_code]),
      [["failed", "reply_not_shown"], ["failed", "reply_timeout"]],
    );
    assertEquals(await w.decisions(), [{ kind: "rejection" }]);
    assertEquals((await w.approval()).decision, "reject");
  } finally {
    await w.finish();
  }
});

const age = (
  w: Awaited<ReturnType<typeof world>>,
  id: string,
  ms: number,
  set = "",
) =>
  w.pg.query(
    `update bakery.slack_interaction_receipts set ${set}updated_at = now() - ($2::bigint * interval '1 millisecond') where id = $1`,
    [id, ms],
  );

Deno.test("a pending receipt left behind is due after a minute and is answered once", async () => {
  const w = await world();
  try {
    assertEquals(
      await w.post(pressBody(w.requestId, "approve", nextActionTs())),
      200,
    );
    const [r] = await w.receipts();
    assertEquals(await dueSlackInteractions(w.database), []);
    await age(w, r!.id, 120_000);
    assertEquals(await dueSlackInteractions(w.database), [r!.id]);
    assertEquals(await w.process(r!.id), {
      kind: "completed",
      outcome: "decided",
    });
    assertEquals(await dueSlackInteractions(w.database), []);
    assertEquals(await w.process(r!.id), { kind: "skipped" });
    assertEquals(await w.decisions(), [{ kind: "approval" }]);
  } finally {
    await w.finish();
  }
});

Deno.test("a processing receipt is taken over only after ten minutes", async () => {
  const w = await world();
  try {
    assertEquals(
      await w.post(pressBody(w.requestId, "approve", nextActionTs())),
      200,
    );
    const [r] = await w.receipts();
    await age(w, r!.id, 60_000, "status = 'processing', attempts = 1, ");
    assertEquals(await dueSlackInteractions(w.database), []);
    assertEquals(await w.process(r!.id), { kind: "skipped" });
    await age(w, r!.id, 11 * 60_000);
    assertEquals(await dueSlackInteractions(w.database), [r!.id]);
    assertEquals(await w.process(r!.id), {
      kind: "completed",
      outcome: "decided",
    });
    const [s] = await w.receipts();
    assertEquals([s!.status, s!.attempts], ["completed", 2]);
  } finally {
    await w.finish();
  }
});

Deno.test("a receipt past its attempt cap fails and decides nothing", async () => {
  const w = await world();
  try {
    assertEquals(
      await w.post(pressBody(w.requestId, "approve", nextActionTs())),
      200,
    );
    const [r] = await w.receipts();
    await age(w, r!.id, 11 * 60_000, "status = 'processing', attempts = 5, ");
    assertEquals(await w.process(r!.id), {
      kind: "failed",
      outcome: null,
      code: "max_attempts",
    });
    assertEquals((await w.approval()).status, "open");
    assertEquals(await dueSlackInteractions(w.database), []);
  } finally {
    await w.finish();
  }
});

Deno.test("a receipt whose reply failed is recorded and never due again", async () => {
  const w = await world();
  try {
    assertEquals(
      await w.post(pressBody(w.requestId, "reject", nextActionTs())),
      200,
    );
    const [first] = await w.receipts();
    assertEquals((await w.process(first!.id)).kind, "completed");
    w.mode.current = "fail";
    assertEquals(
      await w.post(pressBody(w.requestId, "approve", nextActionTs())),
      200,
    );
    const second = (await w.receipts())[1]!;
    assertEquals((await w.process(second.id)).kind, "failed");
    await age(w, second.id, 24 * 3600_000);
    assertEquals(await dueSlackInteractions(w.database), []);
    assertEquals((await w.approval()).decision, "reject");
  } finally {
    await w.finish();
  }
});

Deno.test("two first mentions in one thread at the same moment make one binding, and each mention is admitted once", async () => {
  const w = await openSlackThreadWorld();
  try {
    const first = `Ev${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const second = `Ev${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const answers = await Promise.all([
      w.mention({ eventId: first, ts: "1800000300.000300", text: "first" }),
      w.mention({
        eventId: second,
        ts: "1800000300.000301",
        threadTs: "1800000300.000300",
        text: "second",
      }),
      w.mention({ eventId: first, ts: "1800000300.000300", text: "first" }),
    ]);
    assertEquals(answers.map((answer) => answer.status), [200, 200, 200]);
    const bindings = await w.binding();
    assertEquals(bindings.length, 1);
    const admitted = await w.pg.query<
      { client_message_id: string; conversation_id: string }
    >(
      `select client_message_id, conversation_id from bakery.messages
        where organization_id = $1 and client_message_id like 'slack:%'
        order by client_message_id`,
      [w.f.organizationId],
    );
    assertEquals(admitted.rows.length, 2);
    assert(
      admitted.rows.every((row) =>
        row.conversation_id === bindings[0]!.conversation_id
      ),
    );
    const conversations = await w.pg.query<{ count: number }>(
      `select count(*)::int as count from bakery.conversations
        where organization_id = $1 and title = 'Slack thread'`,
      [w.f.organizationId],
    );
    assertEquals(conversations.rows[0]!.count, 1);
  } finally {
    await w.finish();
  }
});

async function postLostThenCheck(
  place: SlackThreadPlace,
  scopes: readonly string[] = SLACK_BOT_SCOPES,
) {
  const w = await openSlackThreadWorld(place, scopes);
  const answered = await w.mention({
    eventId: `Ev${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
    ts: "1800000500.000500",
    text: "<@U0TESTBOT> anything blocked?",
  });
  assertEquals(answered.status, 200);
  const [binding] = await w.binding();
  assert(binding !== undefined);
  await w.runTurn(binding.conversation_id, []);
  w.mode.current = "lost";
  const first = await w.sendDue();
  assertEquals(first.map((result) => result.kind)[0], "retrying");
  assertEquals(w.posts().length, 1);
  return w;
}

async function checkUntilSettled(
  w: Awaited<ReturnType<typeof openSlackThreadWorld>>,
) {
  for (let round = 0; round < 5; round++) {
    await w.makeDue();
    await w.sendDue();
  }
  return (await w.outbound()).find((row) => row.kind === "progress")!;
}

for (
  const [where, place] of [
    ["a public channel", SLACK_PUBLIC_CHANNEL],
    ["a private channel", SLACK_PRIVATE_CHANNEL],
    ["a direct message", SLACK_DIRECT_MESSAGE],
    ["a group direct message", SLACK_GROUP_MESSAGE],
  ] as const
) {
  Deno.test(`a thread post in ${where} whose answer was lost is found in the thread's replies, marked delivered and never posted twice`, async () => {
    const w = await postLostThenCheck(place);
    try {
      const progress = await checkUntilSettled(w);
      assertEquals(progress.state, "delivered");
      assert(progress.slack_ts !== null);
      assertEquals(w.posts().length, 1);
      assert(
        (await w.copyEvents("conversation.slack_copy_delivered")).some((
          event,
        ) => event.aggregate_id === progress.id),
      );
    } finally {
      await w.finish();
    }
  });
}

Deno.test("a lost thread post whose replies check Slack refuses ends failed as unconfirmed and is never posted twice", async () => {
  const w = await postLostThenCheck(SLACK_PUBLIC_CHANNEL);
  try {
    w.mode.current = "refused";
    const progress = await checkUntilSettled(w);
    assertEquals(progress.state, "failed");
    assertEquals(progress.failure_code, "uncertain");
    assertEquals(progress.slack_ts, null);
    assertEquals(w.posts().length, 1);
    assert(
      (await w.copyEvents("conversation.slack_copy_failed")).some((event) =>
        event.aggregate_id === progress.id
      ),
    );
  } finally {
    await w.finish();
  }
});

const SCOPES_BEFORE_PRIVATE_THREADS = SLACK_BOT_SCOPES.filter((scope) =>
  scope !== "groups:history" && scope !== "mpim:history"
);

Deno.test("an install from before private-thread scopes still posts in a public thread", async () => {
  const w = await openSlackThreadWorld(
    SLACK_PUBLIC_CHANNEL,
    SCOPES_BEFORE_PRIVATE_THREADS,
  );
  try {
    const answered = await w.mention({
      eventId: `Ev${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
      ts: "1800000600.000600",
      text: "<@U0TESTBOT> anything blocked?",
    });
    assertEquals(answered.status, 200);
    const [binding] = await w.binding();
    assert(binding !== undefined);
    await w.runTurn(binding.conversation_id, []);
    const sent = await w.sendDue();
    assertEquals(sent.map((result) => result.kind)[0], "delivered");
    assertEquals(w.posts().length, 1);
  } finally {
    await w.finish();
  }
});

Deno.test("an install from before private-thread scopes whose public post was lost finds it in the thread and never posts twice", async () => {
  const w = await postLostThenCheck(
    SLACK_PUBLIC_CHANNEL,
    SCOPES_BEFORE_PRIVATE_THREADS,
  );
  try {
    const progress = await checkUntilSettled(w);
    assertEquals(progress.state, "delivered");
    assert(progress.slack_ts !== null);
    assertEquals(w.posts().length, 1);
  } finally {
    await w.finish();
  }
});

Deno.test("an install from before private-thread scopes whose private post was lost ends failed as uncertain and never posts twice", async () => {
  const w = await postLostThenCheck(
    SLACK_PRIVATE_CHANNEL,
    SCOPES_BEFORE_PRIVATE_THREADS,
  );
  try {
    const progress = await checkUntilSettled(w);
    assertEquals(progress.state, "failed");
    assertEquals(progress.failure_code, "uncertain");
    assertEquals(w.posts().length, 1);
  } finally {
    await w.finish();
  }
});
