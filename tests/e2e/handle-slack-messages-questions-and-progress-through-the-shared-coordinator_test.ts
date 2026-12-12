import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  SLACK_COPY_DELIVERED_EVENT,
  SLACK_COPY_FAILED_EVENT,
  SLACK_OUTBOUND_MAX_ATTEMPTS,
} from "../../apps/server/src/modules/integrations/slack-outbound.ts";
import {
  assertAccepted,
  openSlackThreadWorld,
  SLACK_THREAD_CHANNEL,
} from "../helpers/slack-thread-world.ts";

const eventId = () =>
  `Ev${crypto.randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`;

test("a Slack mention reaches the coordinator and its reply lands in the bound thread only after Slack confirms it", async () => {
  const w = await openSlackThreadWorld();
  try {
    assertAccepted(
      await w.mention({
        eventId: eventId(),
        ts: "1800000100.000100",
        text: "<@U0TESTBOT> what is left on the release?",
      }),
    );
    const [binding] = await w.binding();
    assert(binding !== undefined);
    assertEquals(binding.thread_ts, "1800000100.000100");
    assertEquals((await w.outbound()).length, 0);
    const turn = await w.runTurn(binding.conversation_id, [
      { type: "reply", body: "Two checks are still running." },
    ]);
    assertEquals(turn.kind, "processed");
    const queued = await w.outbound();
    assertEquals(queued.map((row) => [row.kind, row.state]).sort(), [
      ["progress", "pending"],
      ["progress_close", "pending"],
      ["reply", "pending"],
    ]);
    assertEquals(await w.copyEvents(SLACK_COPY_DELIVERED_EVENT), []);
    const results = await w.sendDue();
    assertEquals(results.map((result) => result.kind), [
      "delivered",
      "delivered",
      "delivered",
    ]);
    const posts = w.posts().sort((a, b) =>
      Number((a.body as { blocks?: unknown }).blocks === undefined) -
      Number((b.body as { blocks?: unknown }).blocks === undefined)
    );
    assertEquals(posts.length, 2);
    for (const post of posts) {
      const body = post.body as { channel: string; thread_ts?: string };
      assertEquals(body.channel, SLACK_THREAD_CHANNEL);
      assertEquals(body.thread_ts, "1800000100.000100");
    }
    const stop = posts[0]!.body as { blocks: { block_id?: string }[] };
    assert(stop.blocks.some((block) => block.block_id === "turn"));
    assert(
      String((posts[1]!.body as { text: string }).text).startsWith(
        "Two checks are still running.",
      ),
    );
    const progress = (await w.outbound()).find((row) =>
      row.kind === "progress"
    )!;
    const updates = w.updates();
    assertEquals(updates.length, 1);
    const rewrite = updates[0]!.body as {
      channel: string;
      ts: string;
      blocks?: { block_id?: string }[];
    };
    assertEquals(rewrite.channel, SLACK_THREAD_CHANNEL);
    assertEquals(rewrite.ts, progress.slack_ts);
    assert(!(rewrite.blocks ?? []).some((block) => block.block_id === "turn"));
    const delivered = await w.outbound();
    assert(
      delivered.every((row) => row.state === "delivered" && row.slack_ts),
    );
    const events = await w.copyEvents(SLACK_COPY_DELIVERED_EVENT);
    assertEquals(
      events.map((event) => event.aggregate_id).sort(),
      delivered.map((row) => row.id).sort(),
    );
    assertEquals(await w.sendDue(), []);
    assertEquals(w.posts().length, 2);
    assertEquals(w.updates().length, 1);
  } finally {
    await w.finish();
  }
});

test("with Slack unavailable the reply stays durable and the Slack copy fails explicitly with nothing recorded as sent", async () => {
  const w = await openSlackThreadWorld();
  try {
    assertAccepted(
      await w.mention({
        eventId: eventId(),
        ts: "1800000200.000200",
        text: "<@U0TESTBOT> summarise the release",
      }),
    );
    const [binding] = await w.binding();
    assert(binding !== undefined);
    w.mode.current = "unavailable";
    await w.runTurn(binding.conversation_id, [
      { type: "reply", body: "The release is on track." },
    ]);
    const replies = await w.pg.query<{ body: string }>(
      `select body from bakery.messages
        where organization_id = $1 and conversation_id = $2
          and intent = 'agent_output'`,
      [w.f.organizationId, binding.conversation_id],
    );
    assertEquals(replies.rows.map((row) => row.body), [
      "The release is on track.",
    ]);
    for (let attempt = 1; attempt <= SLACK_OUTBOUND_MAX_ATTEMPTS; attempt++) {
      const results = await w.sendDue();
      assertEquals(results.length, 3);
      await w.makeDue();
    }
    const rows = await w.outbound();
    assertEquals(rows.map((row) => row.state), ["failed", "failed", "failed"]);
    assert(rows.every((row) => row.failure_code !== null));
    assert(rows.every((row) => row.slack_ts === null));
    assert(rows.every((row) => row.attempts === SLACK_OUTBOUND_MAX_ATTEMPTS));
    assertEquals(await w.copyEvents(SLACK_COPY_DELIVERED_EVENT), []);
    assertEquals((await w.copyEvents(SLACK_COPY_FAILED_EVENT)).length, 3);
    assertEquals(w.posts().length, 0);
    assertEquals(await w.sendDue(), []);
  } finally {
    await w.finish();
  }
});
