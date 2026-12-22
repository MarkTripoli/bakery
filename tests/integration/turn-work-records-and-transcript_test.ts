import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  type ApprovalFixture,
  openApprovalFixture,
} from "../helpers/scoped-approvals.ts";
import type {
  CoordinatorTurnExecutor,
  CoordinatorTurnResult,
} from "../../apps/server/src/modules/conversation/coordinator.ts";
import { processNextConversationTurn } from "../../apps/server/src/modules/conversation/turn-runtime.ts";

type TranscriptItemView = {
  sequence: string;
  kind: string;
  message: {
    id: string;
    intent: string;
    body: string;
    reasoning: string | null;
    reasoningDurationMs: number | null;
  } | null;
  question: { id: string; prompt: string } | null;
  workRecord: {
    turnId: string;
    triggerMessageId: string;
    outputMessageId: string | null;
    outcome: string;
    failureCode: string | null;
    summary: string;
    toolsUsed: string[];
    filesChanged: string[];
    durationMs: number | null;
  } | null;
};

type TranscriptPageView = {
  items: TranscriptItemView[];
  nextCursor: string | null;
};

function answering(result: CoordinatorTurnResult): CoordinatorTurnExecutor {
  return { execute: () => Promise.resolve(result) };
}

async function ask(
  fixture: ApprovalFixture,
  conversationId: string,
  result: CoordinatorTurnResult,
): Promise<void> {
  const sent = await fixture.call(
    await fixture.as(fixture.fx.admin),
    "POST",
    `/v1/conversations/${conversationId}/messages`,
    {
      body: {
        body: "Fix the failing check",
        clientMessageId: crypto.randomUUID(),
        intent: "agent_request",
      },
    },
  );
  assertEquals(sent.status, 201, await sent.clone().text());
  await sent.body?.cancel();
  const processed = await processNextConversationTurn(
    {
      database: fixture.fx.appPg,
      executor: answering(result),
      leaseMs: 60_000,
      heartbeatMs: 100,
    },
    { organizationId: fixture.fx.organizationId, conversationId },
  );
  assertEquals(processed.kind, "processed");
}

async function readPage(
  fixture: ApprovalFixture,
  taskId: string,
  query = "",
): Promise<TranscriptPageView> {
  const response = await fixture.call(
    await fixture.as(fixture.fx.developer),
    "GET",
    `/v1/tasks/${taskId}/transcript${query}`,
  );
  assertEquals(response.status, 200, await response.clone().text());
  return await response.json() as TranscriptPageView;
}

async function readAll(
  fixture: ApprovalFixture,
  taskId: string,
  limit: number,
): Promise<TranscriptItemView[]> {
  const items: TranscriptItemView[] = [];
  let cursor: string | null = null;
  do {
    const query: string = cursor === null
      ? `?limit=${limit}`
      : `?limit=${limit}&cursor=${encodeURIComponent(cursor)}`;
    const page: TranscriptPageView = await readPage(fixture, taskId, query);
    assert(page.items.length <= limit);
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return items;
}

test("an agent turn writes one work record and the transcript lists every entry in order", async () => {
  const fixture = await openApprovalFixture();
  try {
    const task = await fixture.newTask();
    await ask(fixture, task.conversationId, {
      status: "completed",
      effects: [
        { type: "reply", body: "I updated the snapshot." },
        { type: "question", prompt: "Should I also bump the version?" },
      ],
      work: {
        toolsUsed: ["Read", "Edit", "Read"],
        filesChanged: ["src/check.ts", "tests/check_test.ts"],
      },
      reasoning: {
        text: "The check compares against a stale snapshot.",
        durationMs: 1_500,
      },
    });

    const page = await readPage(fixture, task.taskId);
    assertEquals(page.nextCursor, null);
    const inOrder = [...page.items].reverse();
    assertEquals(
      inOrder.slice(-4).map((item) => item.kind),
      ["message", "message", "question", "work_record"],
    );
    const sequences = inOrder.map((item) => BigInt(item.sequence));
    for (let index = 1; index < sequences.length; index++) {
      assert(sequences[index - 1]! < sequences[index]!);
    }
    const [askEntry, reply, question, work] = inOrder.slice(-4);
    assertEquals(askEntry?.message?.intent, "agent_request");
    assertEquals(reply?.message?.intent, "agent_output");
    assertEquals(
      reply?.message?.reasoning,
      "The check compares against a stale snapshot.",
    );
    assertEquals(reply?.message?.reasoningDurationMs, 1_500);
    assertEquals(
      question?.question?.prompt,
      "Should I also bump the version?",
    );
    const record = work?.workRecord;
    assert(record !== null && record !== undefined);
    assertEquals(record.outcome, "completed");
    assertEquals(record.triggerMessageId, askEntry?.message?.id);
    assertEquals(record.outputMessageId, reply?.message?.id);
    assertEquals(record.toolsUsed, ["Read", "Edit"]);
    assertEquals(record.filesChanged, [
      "src/check.ts",
      "tests/check_test.ts",
    ]);
    assertEquals(record.summary, "Replied, asked 1 question");
    assert(record.durationMs !== null && record.durationMs >= 0);

    const stored = await fixture.fx.ownerPg.query<{ count: number }>(
      `select count(*)::int as count from bakery.turn_work_records
        where organization_id = $1 and conversation_id = $2`,
      [fixture.fx.organizationId, task.conversationId],
    );
    assertEquals(stored.rows[0]?.count, 1);
  } finally {
    await fixture.close();
  }
});

test("a failed turn's work record says why, and paging returns the same transcript", async () => {
  const fixture = await openApprovalFixture();
  try {
    const task = await fixture.newTask();
    await ask(fixture, task.conversationId, {
      status: "completed",
      effects: [{ type: "reply", body: "First answer." }],
    });
    await ask(fixture, task.conversationId, {
      status: "failed",
      code: "coordinator_timeout",
      detail: "The coordinator model run exceeded its time limit",
    });

    const whole = (await readPage(fixture, task.taskId, "?limit=100")).items;
    const paged = await readAll(fixture, task.taskId, 2);
    assertEquals(
      paged.map((item) => [item.kind, item.sequence]),
      whole.map((item) => [item.kind, item.sequence]),
    );

    const records = whole.flatMap((item) =>
      item.workRecord === null ? [] : [item.workRecord]
    );
    assertEquals(records.map((record) => record.outcome), [
      "failed",
      "completed",
    ]);
    assertEquals(records[0]?.failureCode, "coordinator_timeout");
    assertEquals(
      records[0]?.summary,
      "Failed: The coordinator model run exceeded its time limit",
    );
    assertEquals(records[0]?.outputMessageId, null);
    assertEquals(records[1]?.filesChanged, []);
  } finally {
    await fixture.close();
  }
});

test("the transcript of an unknown task reads as not found", async () => {
  const fixture = await openApprovalFixture();
  try {
    const response = await fixture.call(
      await fixture.as(fixture.fx.developer),
      "GET",
      `/v1/tasks/${crypto.randomUUID()}/transcript`,
    );
    assertEquals(response.status, 404, await response.clone().text());
    await response.body?.cancel();
  } finally {
    await fixture.close();
  }
});
