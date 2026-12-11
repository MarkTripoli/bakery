import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { INNGEST_EVENT_DEFINITIONS } from "../../packages/contracts/src/events.ts";
import { domainEventPayloadSchema } from "../../packages/contracts/src/contracts.ts";
import { slackGateHandlers } from "../../packages/integration-slack/src/server/gate.ts";
import { SLACK_INTERACTION_RECEIVED_EVENT } from "../../apps/server/src/modules/integrations/slack-interactions.ts";
import { SLACK_OUTBOUND_QUEUED_EVENT } from "../../apps/server/src/modules/integrations/slack-outbound-queue.ts";
import {
  SLACK_COPY_DELIVERED_EVENT,
  SLACK_COPY_FAILED_EVENT,
  slackOutboundMarker,
  slackOutboundText,
} from "../../apps/server/src/modules/integrations/slack-outbound.ts";

const id = "6f1c1e9a-1d1b-4c9a-9b7e-2f2f6a0c4d11";

test("the Slack receipt and outbound events are versioned, described and strict", () => {
  for (
    const [name, field] of [
      [SLACK_INTERACTION_RECEIVED_EVENT, "receiptId"],
      [SLACK_OUTBOUND_QUEUED_EVENT, "outboundId"],
    ] as const
  ) {
    const definition = INNGEST_EVENT_DEFINITIONS[name];
    assertEquals(definition.schemaVersion, 1);
    assertEquals(definition.name, `bakery/${name}.v1`);
    assert((definition.payload.description ?? "").length > 0);
    assert(definition.payload.safeParse({ [field]: id }).success);
    assert(!definition.payload.safeParse({ [field]: "not-a-uuid" }).success);
    assert(
      !definition.payload.safeParse({ [field]: id, responseUrl: "x" }).success,
    );
    assert(domainEventPayloadSchema(name)?.safeParse({ [field]: id }).success);
  }
});

test("a Slack copy is marked delivered or failed with the outbound row, its source and its kind only", () => {
  for (const name of [SLACK_COPY_DELIVERED_EVENT, SLACK_COPY_FAILED_EVENT]) {
    const schema = domainEventPayloadSchema(name);
    assert(schema !== null);
    assert((schema.description ?? "").length > 0);
    const payload = {
      resourceId: id,
      resourceVersion: 3,
      conversationId: id,
      sourceId: id,
      kind: "reply",
    };
    assert(schema.safeParse(payload).success);
    assert(!schema.safeParse({ ...payload, kind: "dm" }).success);
    assert(!schema.safeParse({ ...payload, slackTs: "1.2" }).success);
  }
});

test("the thread post takes a thread timestamp and its text always carries the reconcile marker", () => {
  const post = slackGateHandlers["slack.message.post@1"];
  const input = {
    channelId: "C0THREADS",
    threadTs: "1800000100.000100",
    text: slackOutboundText("https://bakery.example.test", {
      outboundId: id,
      organizationId: id,
      body: "Two checks <are> running",
    }),
    marker: slackOutboundMarker(id),
  };
  assert(post.input.safeParse(input).success);
  assert(input.text.includes(input.marker));
  assert(input.text.startsWith("Two checks &lt;are&gt; running"));
  assert(!post.input.safeParse({ ...input, threadTs: "soon" }).success);
  assert(!post.input.safeParse({ ...input, responseUrl: "x" }).success);
});

test("Open in Bakery goes to the conversation's task page when it has a task, and to Bakery's home otherwise", () => {
  const task = "0b6f4c1e-2d1b-4c9a-9b7e-2f2f6a0c4d22";
  const withTask = slackOutboundText("https://bakery.example.test", {
    outboundId: id,
    organizationId: id,
    body: "Done",
    taskId: task,
  });
  assert(withTask.includes(`<https://bakery.example.test/tasks/${task}?`));
  assert(withTask.includes(slackOutboundMarker(id)));
  const withoutTask = slackOutboundText("https://bakery.example.test", {
    outboundId: id,
    organizationId: id,
    body: "Done",
    taskId: null,
  });
  assert(withoutTask.includes("<https://bakery.example.test/?"));
});
