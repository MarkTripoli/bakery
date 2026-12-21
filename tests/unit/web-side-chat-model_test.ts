import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  livePendingTurn,
  sendToTaskText,
  sideChatRows,
} from "../../apps/web/src/pages/task-tools/side-chat-model.ts";

const message = (n: number, messageType: string, body: string) => ({
  id: `m${n}`,
  messageType,
  body,
  sequence: String(n),
  createdAt: `2026-01-01T00:00:0${n}.000Z`,
});

const turn = (
  n: number,
  triggerMessageId: string,
  status: string,
  failure: { title: string; detail: string } | null = null,
) => ({
  id: `t${n}`,
  triggerMessageId,
  status,
  failure,
  version: 1,
  createdAt: `2026-01-01T00:00:0${n}.000Z`,
});

const rowsOf = (messages: unknown[], turns: unknown[]) =>
  sideChatRows(messages as never, turns as never);

test("an answered question reads as the question then the answer carrying it", () => {
  const rows = rowsOf(
    [message(1, "user", "What is left?"), message(2, "assistant", "Docs.")],
    [turn(1, "m1", "completed")],
  );
  assertEquals(rows.map((row) => row.kind), ["question", "answer"]);
  const answer = rows[1];
  assertEquals(
    answer.kind === "answer" ? answer.question : null,
    "What is left?",
  );
});

test("a question with a live turn shows a pending row and no answer", () => {
  for (const status of ["queued", "active", "cancel_requested"]) {
    const rows = rowsOf(
      [message(1, "user", "Q")],
      [turn(1, "m1", status)],
    );
    assertEquals(rows.map((row) => row.kind), ["question", "pending"]);
  }
});

test("a stopped turn shows the question it was asking and no answer", () => {
  const rows = rowsOf([message(1, "user", "Q")], [turn(1, "m1", "canceled")]);
  assertEquals(rows.map((row) => row.kind), ["question", "stopped"]);
  const stopped = rows[1];
  assertEquals(stopped.kind === "stopped" ? stopped.question : null, "Q");
});

test("a failed turn names its reason and retries only the latest question", () => {
  const failure = { title: "Agent failed", detail: "Session ended." };
  const rows = rowsOf(
    [message(1, "user", "Old"), message(2, "user", "New")],
    [turn(1, "m1", "failed", failure), turn(2, "m2", "failed", failure)],
  );
  assertEquals(rows.map((row) => row.kind), [
    "question",
    "failed",
    "question",
    "failed",
  ]);
  const [, older, , newer] = rows;
  assertEquals(older.kind === "failed" ? older.retryable : null, false);
  assertEquals(newer.kind === "failed" ? newer.retryable : null, true);
  assertEquals(newer.kind === "failed" ? newer.reason : null, "Session ended.");
});

test("a later turn for the same question replaces the earlier one", () => {
  const rows = rowsOf(
    [message(1, "user", "Q")],
    [
      turn(1, "m1", "failed", { title: "x", detail: "y" }),
      turn(2, "m1", "queued"),
    ],
  );
  assertEquals(rows.map((row) => row.kind), ["question", "pending"]);
});

test("the live turn is the one still queued, active or stopping", () => {
  assertEquals(
    livePendingTurn(
      [turn(1, "m1", "completed"), turn(2, "m2", "active")] as never,
    )
      ?.id,
    "t2",
  );
  assertEquals(livePendingTurn([turn(1, "m1", "failed")] as never), undefined);
});

test("send to task quotes every line of the question and the answer", () => {
  assertEquals(
    sendToTaskText("Which file?\nAnd why?", "src/a.ts\n\nBecause."),
    "From my side chat:\n> Q: Which file?\n> And why?\n> A: src/a.ts\n> \n> Because.\n\n",
  );
});

test("a fallback line between a question and its answer reads as one notice above the answer", () => {
  const notice = {
    ...message(
      2,
      "system",
      "Codex agent can't answer here, so Claude Code answered.",
    ),
    intent: "agent_output",
  };
  const other = { ...message(4, "system", "A note"), intent: "discussion" };
  const rows = rowsOf(
    [
      message(1, "user", "What is left?"),
      notice,
      message(3, "assistant", "Docs."),
      other,
    ],
    [turn(1, "m1", "completed")],
  );
  assertEquals(rows.map((row) => row.kind), ["question", "notice", "answer"]);
  assertEquals(
    rows[1],
    {
      kind: "notice",
      id: "m2",
      body: "Codex agent can't answer here, so Claude Code answered.",
    },
  );
});
