import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  archiveCounts,
  archivedDuration,
  archivedOutputSteps,
  backoffDelay,
  buildSessionThread,
  createFeedWindow,
  emptyThreadCopy,
  formatUsage,
  MAX_STEP_LINES,
  opensByDefault,
  pickSession,
  relativeTime,
  type SessionFeedItem,
  splitPath,
  summarizeNow,
  withArchivedOutput,
} from "../../apps/web/src/pages/session-thread-model.ts";
import { readFile } from "node:fs/promises";

// #405: the grouping rules of the agent thread, as plain functions.

function item(
  sequence: number,
  kind: SessionFeedItem["kind"],
  patch: Partial<SessionFeedItem> = {},
): SessionFeedItem {
  return {
    id: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
    sessionId: "11111111-1111-4111-8111-111111111111",
    sequence: String(sequence),
    kind,
    occurredAt: `2026-11-18T10:${String(sequence).padStart(2, "0")}:00.000Z`,
    redacted: false,
    message: null,
    terminal: null,
    status: null,
    tool: null,
    fileChange: null,
    artifact: null,
    usage: null,
    deliveredInput: null,
    ...patch,
  };
}

const said = (
  sequence: number,
  authorKind: "person" | "agent" | "system",
  body = "hello",
) =>
  item(sequence, "message", {
    message: {
      messageId: `2222222${sequence}-2222-4222-8222-222222222222`,
      authorId: null,
      authorKind,
      messageType: "assistant",
      body,
    },
  });
const tool = (
  sequence: number,
  callId: string,
  phase: "started" | "completed" | "failed",
) =>
  item(sequence, "tool", {
    tool: { callId, name: "run_tests", phase, ok: phase === "completed" },
  });
const out = (sequence: number, stream: "stdout" | "stderr", text: string) =>
  item(sequence, "terminal", { terminal: { stream, text } });
const file = (sequence: number, path: string) =>
  item(sequence, "file_change", { fileChange: { path, change: "modified" } });
const status = (
  sequence: number,
  toStatus:
    | "starting"
    | "active"
    | "waiting"
    | "finished"
    | "failed"
    | "interrupted",
  reason: string | null = null,
) =>
  item(sequence, "status", {
    status: { fromStatus: null, toStatus, reason },
  });

test("a turn starts at every message and owns the work after it", () => {
  const { turns } = buildSessionThread([
    said(1, "person"),
    said(2, "agent"),
    file(3, "a.ts"),
    tool(4, "c1", "completed"),
    said(5, "agent"),
    file(6, "b.ts"),
  ]);
  assertEquals(turns.length, 3);
  assertEquals(turns.map((turn) => turn.steps.length), [0, 2, 1]);
  assertEquals(turns[1].counts, { steps: 2, files: 1, failed: 0 });
});

test("work before the first message keeps a turn with no message", () => {
  const { turns } = buildSessionThread([
    tool(1, "c1", "completed"),
    said(2, "agent"),
  ]);
  assertEquals(turns.length, 2);
  assertEquals(turns[0].message, null);
  assertEquals(turns[0].steps.length, 1);
});

test("a delivery receipt annotates the person message and is not a row", () => {
  const { turns } = buildSessionThread([
    said(1, "person"),
    item(2, "delivered_input", {
      deliveredInput: { messageId: "m", body: "hello" },
    }),
    said(3, "agent"),
  ]);
  assertEquals(turns.length, 2);
  assertEquals(turns[0].receipt, true);
  assertEquals(turns[0].steps.length, 0);
  assertEquals(turns[1].receipt, false);
});

test("a tool's started and finished events are one line with the latest phase", () => {
  const { turns } = buildSessionThread([
    said(1, "agent"),
    tool(2, "c1", "started"),
    file(3, "a.ts"),
    tool(4, "c1", "failed"),
    tool(5, "c2", "started"),
  ]);
  const steps = turns[0].steps;
  assertEquals(steps.map((step) => step.kind), ["tool", "file", "tool"]);
  assertEquals((steps[0] as { phase: string }).phase, "failed");
  assertEquals((steps[2] as { phase: string }).phase, "started");
  assertEquals(turns[0].counts.failed, 1);
});

test("consecutive terminal items are one block, and stderr marks it", () => {
  const { turns } = buildSessionThread([
    said(1, "agent"),
    out(2, "stdout", "one\ntwo"),
    out(3, "stderr", "three"),
    file(4, "a.ts"),
    out(5, "stdout", "four"),
  ]);
  const steps = turns[0].steps;
  assertEquals(steps.map((step) => step.kind), ["output", "file", "output"]);
  const first = steps[0] as { lines: number; errors: boolean; text: string };
  assertEquals(first.lines, 3);
  assertEquals(first.errors, true);
  assertEquals(first.text, "one\ntwo\nthree");
  assertEquals((steps[2] as { errors: boolean }).errors, false);
});

test("usage is a total for the turn, not a step", () => {
  const { turns } = buildSessionThread([
    said(1, "agent"),
    item(2, "usage", {
      usage: { inputTokens: "1000", outputTokens: "500", costUsd: "0.002" },
    }),
    item(3, "usage", {
      usage: { inputTokens: "240", outputTokens: "360", costUsd: "0.0022" },
    }),
  ]);
  assertEquals(turns[0].steps.length, 0);
  assertEquals(turns[0].usage?.inputTokens, 1240);
  assertEquals(turns[0].usage?.outputTokens, 860);
  assertEquals(Math.round((turns[0].usage?.costUsd ?? 0) * 10000), 42);
});

test("finished, failed and interrupted end the session; others are lines", () => {
  const running = buildSessionThread([said(1, "agent"), status(2, "active")]);
  assertEquals(running.end, null);
  assertEquals(running.turns[0].steps.map((step) => step.kind), ["status"]);
  for (
    const [to, outcome] of [
      ["finished", "completed"],
      ["failed", "failed"],
      ["interrupted", "cancelled"],
    ] as const
  ) {
    const done = buildSessionThread([said(1, "agent"), status(2, to, "why")]);
    assertEquals(done.end?.outcome, outcome);
    assertEquals(done.end?.reason, "why");
    assertEquals(done.turns[0].steps.length, 0);
  }
});

test("a redacted item is a redacted line whatever it was", () => {
  const { turns } = buildSessionThread([
    said(1, "agent"),
    { ...file(2, "secret.ts"), redacted: true },
  ]);
  assertEquals(turns[0].steps.map((step) => step.kind), ["redacted"]);
});

test("work opens by default for the live turn and for any failure", () => {
  const { turns } = buildSessionThread([
    said(1, "agent"),
    file(2, "a.ts"),
    said(3, "agent"),
    tool(4, "c1", "failed"),
    said(5, "agent"),
    file(6, "b.ts"),
  ]);
  assertEquals(
    turns.map((turn, index) => opensByDefault(turn, index === 2, true)),
    [false, true, true],
  );
  assertEquals(opensByDefault(turns[2], true, false), false);
});

test("a finished or failed step's archived thread starts closed, even with a failure (#442 M2)", () => {
  const { turns } = buildSessionThread([
    said(1, "agent"),
    tool(2, "c1", "failed"),
  ]);
  assertEquals(opensByDefault(turns[0], true, true, true), false);
  assertEquals(opensByDefault(turns[0], true, false, true), false);
});

test("a path splits into a folder that may truncate and a name that never does", () => {
  assertEquals(splitPath("apps/server/retry.ts"), {
    folder: "apps/server/",
    name: "retry.ts",
  });
  assertEquals(splitPath("README.md"), { folder: "", name: "README.md" });
});

test("usage is formatted with the reader's number and currency rules", () => {
  const usage = { inputTokens: 1240, outputTokens: 860, costUsd: 0.0042 };
  assertEquals(formatUsage("en-US", usage), {
    inputTokens: "1,240",
    outputTokens: "860",
    cost: "$0.0042",
  });
  assertEquals(formatUsage("de-DE", usage).inputTokens, "1.240");
  assertEquals(MAX_STEP_LINES, 30);
});

test("a step's thread shows the newest live session, else the newest", () => {
  const old = {
    id: "a",
    status: "finished",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const newer = {
    id: "b",
    status: "finished",
    createdAt: "2026-01-02T00:00:00.000Z",
  };
  const live = {
    id: "c",
    status: "active",
    createdAt: "2026-01-01T12:00:00.000Z",
  };
  assertEquals(pickSession([old, newer])?.id, "b");
  assertEquals(pickSession([old, live, newer])?.id, "c");
  assertEquals(pickSession([]), null);
});

test("the now line follows the status, naming the running tool and the reason", () => {
  const running = buildSessionThread([
    said(1, "agent"),
    tool(2, "c1", "completed"),
    tool(3, "c2", "started"),
  ]);
  assertEquals(summarizeNow("starting", running), { kind: "waiting" });
  assertEquals(summarizeNow("active", running), {
    kind: "working",
    toolName: "run_tests",
    since: "2026-11-18T10:03:00.000Z",
  });
  assertEquals(summarizeNow("active", buildSessionThread([said(1, "agent")])), {
    kind: "working",
  });
  const failed = buildSessionThread([
    said(1, "agent"),
    status(2, "failed", "key expired"),
  ]);
  assertEquals(summarizeNow("failed", failed), {
    kind: "failed",
    reason: "key expired",
  });
  // Finished, interrupted and a status the client does not know say nothing.
  for (const unknown of ["finished", "interrupted", "waiting", "invented"]) {
    assertEquals(summarizeNow(unknown, running), { kind: "idle" });
  }
});

test("times are short, relative and carry the exact instant", () => {
  const now = new Date("2026-11-18T12:00:00.000Z");
  const fifteen = relativeTime("2026-11-18T11:45:00.000Z", "en-US", now);
  assertEquals(fifteen.exact, "2026-11-18T11:45:00.000Z");
  assertEquals(fifteen.label.includes("15"), true);
  assertEquals(relativeTime("not a time", "en-US", now).label, "not a time");
});

test("the feed window keeps order, replaces a repeat and says when it cut", () => {
  const at = (sequence: number, text = "a") =>
    ({
      ...said(sequence, "agent"),
      id: `item-${sequence}-${text}`,
    }) as SessionFeedItem;
  const window = createFeedWindow(3);
  for (const sequence of [1, 2, 3]) window.take(at(sequence));
  assertEquals(window.items().map((item) => item.sequence), ["1", "2", "3"]);
  assertEquals(window.truncated(), false);
  // A repeat replaces; it is not added a second time.
  window.take(at(3, "again"));
  assertEquals(window.items().length, 3);
  assertEquals(window.items().at(-1)?.id, "item-3-again");
  // Past the bound the oldest fall off and the window says so.
  window.take(at(4));
  assertEquals(window.items().map((item) => item.sequence), ["2", "3", "4"]);
  assertEquals(window.truncated(), true);
  assertEquals(window.newest(), "4");
  // A late item is sorted into place, and a number past 2^53 still orders.
  const late = createFeedWindow(10);
  for (const sequence of ["9007199254740993", "9007199254740992"]) {
    late.take(
      { ...said(1, "agent"), sequence, id: sequence } as SessionFeedItem,
    );
  }
  assertEquals(late.items().map((item) => item.sequence), [
    "9007199254740992",
    "9007199254740993",
  ]);
  assertEquals(late.newest(), "9007199254740993");
  assertEquals(createFeedWindow(3).newest(), undefined);
  // An event the window already dropped does not come back and push out a newer one.
  const replay = createFeedWindow(2);
  for (const sequence of [1, 2, 3]) replay.take(at(sequence));
  replay.take(at(1));
  assertEquals(replay.items().map((item) => item.sequence), ["2", "3"]);
  // A history cut short by the pages read marks the window partial by itself.
  const cut = createFeedWindow(5);
  cut.take(at(1));
  assertEquals(cut.truncated(), false);
  cut.markTruncated();
  assertEquals(cut.truncated(), true);
});

test("the reconnect wait doubles from one second and stops at fifteen", () => {
  assertEquals([0, 1, 2, 3, 4, 5, 6].map(backoffDelay), [
    1_000,
    2_000,
    4_000,
    8_000,
    15_000,
    15_000,
    15_000,
  ]);
});

test("an ended session with no kept messages says how it ended, a live one waits for them (#442)", () => {
  assertEquals(emptyThreadCopy("finished"), {
    title: "session.thread.empty.finished",
  });
  assertEquals(emptyThreadCopy("failed"), {
    title: "session.thread.empty.failed",
  });
  assertEquals(emptyThreadCopy("interrupted"), {
    title: "session.thread.empty.stopped",
  });
  for (const status of [undefined, "starting", "active", "waiting"]) {
    assertEquals(emptyThreadCopy(status), {
      title: "session.thread.empty.title",
      body: "session.thread.empty.body",
    });
  }
});

const archivedRead = (
  streamId: string,
  closed: boolean,
  parts: {
    channel: "assistant" | "stdout" | "stderr" | "status";
    text: string;
  }[][],
) => ({
  stream: {
    streamId,
    closed,
    capture: "complete" as const,
    archive: "archived" as const,
    highwater: String(parts.length),
    createdAt: "2026-12-05T09:00:00.000Z",
    archivedAt: "2026-12-05T09:02:00.000Z",
  },
  batches: parts.map((batch, index) => ({
    sessionId: "33333333-3333-4333-8333-333333333333",
    writerGeneration: "1",
    batchId: `44444444-4444-4444-8444-${String(index).padStart(12, "0")}`,
    sequence: String(index + 1),
    parts: batch.map((part, at) => ({
      itemId: `item-${index}-${at}`,
      ...part,
    })),
    capture: "capturing" as const,
    reason: null,
    digest: "d".repeat(64),
  })),
});

const claudeFixture = new URL(
  "../fixtures/claude-stream/quota-rate-limit.jsonl",
  import.meta.url,
);

const toolLines = [
  JSON.stringify({
    type: "assistant",
    message: {
      id: "msg-tool",
      role: "assistant",
      content: [
        { type: "text", text: "# Release note\nI will read the brief." },
        {
          type: "tool_use",
          id: "toolu_1",
          name: "Read",
          input: { file_path: "/work/brief.md" },
        },
      ],
    },
    session_id: "e0bedebb-83c5-41a5-a720-da60ba9b733f",
  }),
  JSON.stringify({
    type: "user",
    message: {
      role: "user",
      content: [{
        type: "tool_result",
        tool_use_id: "toolu_1",
        content: "Write a release note.",
      }],
    },
    session_id: "e0bedebb-83c5-41a5-a720-da60ba9b733f",
  }),
];

test("a finished Claude step reads its stdout stream-json, never the raw JSON (#442 M2)", async () => {
  const real = await readFile(claudeFixture, "utf8");
  const [init, retry, ...rest] = real.trimEnd().split("\n");
  const stdout = [init, retry, ...toolLines, ...rest].join("\n") + "\n";
  const cut = Math.floor(stdout.length / 2);
  const read = archivedRead("55555555-5555-4555-8555-555555555555", true, [
    [{ channel: "status", text: "started" }, {
      channel: "stdout",
      text: stdout.slice(0, cut),
    }],
    [{ channel: "stdout", text: stdout.slice(cut) }],
  ]);
  const steps = archivedOutputSteps([read]);
  assertEquals(
    steps.map((step) => step.kind),
    ["said", "used", "result"],
  );
  assertEquals(
    steps[0].kind === "said" && steps[0].text,
    "# Release note\nI will read the brief.",
  );
  const used = steps[1];
  assertEquals(used.kind === "used" && used.tool, "Read");
  assertEquals(used.kind === "used" && used.target, "/work/brief.md");
  assertEquals(
    used.kind === "used" && used.detail.includes("Write a release note."),
    true,
  );
  assertEquals(
    steps.some((step) =>
      (step.kind === "said" || step.kind === "result") &&
      step.text.includes('"type"')
    ),
    false,
  );
  assertEquals(archiveCounts(steps), { messages: 2, tools: 1 });
  assertEquals(archivedDuration([read]), 561);
  const model = withArchivedOutput(buildSessionThread([]), steps);
  assertEquals(opensByDefault(model.turns[0], true, false), false);
});

const claudeLine = (record: Record<string, unknown>) => JSON.stringify(record);

test("a Claude thinking block becomes reasoning on the message after it (#2250)", () => {
  const stdout = [
    claudeLine({
      type: "assistant",
      timestamp: "2026-12-21T10:00:00.000Z",
      message: {
        role: "assistant",
        content: [{ type: "thinking", thinking: "Read the brief first." }],
      },
    }),
    claudeLine({
      type: "assistant",
      timestamp: "2026-12-21T10:00:04.000Z",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Then write the note." },
          { type: "text", text: "Here is the note." },
        ],
      },
    }),
  ].join("\n");
  const steps = archivedOutputSteps([
    archivedRead("55555555-5555-4555-8555-555555555555", true, [[{
      channel: "stdout",
      text: stdout,
    }]]),
  ]);
  assertEquals(steps.map((step) => step.kind), ["said"]);
  const said = steps[0];
  assertEquals(said.kind === "said" && said.reasoning, {
    text: "Read the brief first.\n\nThen write the note.",
    durationMs: 4000,
  });
});

test("thinking with no text after it stays on a reasoning step of its own (#2250)", () => {
  const stdout = claudeLine({
    type: "assistant",
    message: {
      role: "assistant",
      content: [{ type: "thinking", thinking: "Still deciding." }],
    },
  });
  const steps = archivedOutputSteps([
    archivedRead("55555555-5555-4555-8555-555555555555", true, [[{
      channel: "stdout",
      text: stdout,
    }]]),
  ]);
  assertEquals(steps.map((step) => step.kind), ["reasoning"]);
  const step = steps[0];
  assertEquals(step.kind === "reasoning" && step.reasoning, {
    text: "Still deciding.",
    durationMs: null,
  });
});

test("a pi thinking block becomes reasoning on the answer (#2250)", () => {
  const stdout = claudeLine({
    type: "message_end",
    message: {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Check the tests." },
        { type: "text", text: "Done." },
      ],
    },
  });
  const steps = archivedOutputSteps([
    archivedRead("55555555-5555-4555-8555-555555555555", true, [[{
      channel: "stdout",
      text: stdout,
    }]]),
  ]);
  const answer = steps.at(-1);
  assertEquals(answer?.kind, "result");
  assertEquals(answer?.kind === "result" && answer.reasoning, {
    text: "Check the tests.",
    durationMs: null,
  });
});

test("a stream without thinking carries no reasoning (#2250)", async () => {
  const stdout = await readFile(claudeFixture, "utf8");
  const steps = archivedOutputSteps([
    archivedRead("55555555-5555-4555-8555-555555555555", true, [[{
      channel: "stdout",
      text: stdout,
    }]]),
  ]);
  assertEquals(steps.some((step) => step.kind === "reasoning"), false);
  assertEquals(
    steps.some((step) =>
      (step.kind === "said" || step.kind === "result") && step.reasoning
    ),
    false,
  );
});

test("a finished Claude thread shows its final answer once, as the result (#442 QA4)", async () => {
  for (const name of ["quota-rate-limit", "quota-billing"]) {
    const stdout = await readFile(
      new URL(`../fixtures/claude-stream/${name}.jsonl`, import.meta.url),
      "utf8",
    );
    const steps = archivedOutputSteps([
      archivedRead("55555555-5555-4555-8555-555555555555", true, [[{
        channel: "stdout",
        text: stdout,
      }]]),
    ]);
    const answer = steps.at(-1);
    assertEquals(answer?.kind, "result");
    assertEquals(
      steps.filter((step) =>
        (step.kind === "said" || step.kind === "result") &&
        answer?.kind === "result" && step.text === answer.text
      ).length,
      1,
    );
  }
});

test("a Claude result record with is_error is a failed result (#442)", async () => {
  const stdout = await readFile(
    new URL(
      "../fixtures/claude-stream/quota-rate-limit.jsonl",
      import.meta.url,
    ),
    "utf8",
  );
  const steps = archivedOutputSteps([
    archivedRead("55555555-5555-4555-8555-555555555555", true, [[{
      channel: "stdout",
      text: stdout,
    }]]),
  ]);
  const answer = steps.at(-1);
  assertEquals(answer?.kind === "result" && answer.failed, true);
});

test("a Claude result record without is_error is a passed result (#442)", () => {
  const steps = archivedOutputSteps([
    archivedRead("55555555-5555-4555-8555-555555555555", true, [[{
      channel: "stdout",
      text: JSON.stringify({ type: "result", is_error: false, result: "done" }),
    }]]),
  ]);
  assertEquals(
    steps.map((step) => step.kind === "result" && step.failed),
    [false],
  );
});

test("a Pi answer that ended on stopReason error is a failed result (#442)", () => {
  const steps = archivedOutputSteps([
    archivedRead("55555555-5555-4555-8555-555555555555", true, [[{
      channel: "stdout",
      text: JSON.stringify({
        type: "message_end",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "rate limited" }],
          stopReason: "error",
        },
      }),
    }]]),
  ]);
  assertEquals(
    steps.map((step) => step.kind === "result" && step.failed),
    [true],
  );
});

test("consecutive stored stderr parts are one Output row and a blank one is dropped (#442 QA6)", () => {
  const steps = archivedOutputSteps([
    archivedRead("55555555-5555-4555-8555-555555555555", true, [
      [{ channel: "stderr", text: "warn: slow disk\n" }],
      [{ channel: "stderr", text: "warn: retrying\n" }],
      [{ channel: "status", text: "running" }, {
        channel: "stderr",
        text: "\n",
      }],
    ]),
    archivedRead("66666666-6666-4666-8666-666666666666", true, [
      [{ channel: "stderr", text: "\n" }],
    ]),
  ]);
  assertEquals(steps.map((step) => step.kind), ["output"]);
  assertEquals(
    steps[0].kind === "output" && steps[0].text,
    "warn: slow disk\nwarn: retrying\n\n",
  );
});

test("a stdout line that is not stream-json is one unreadable row (#442 M2)", () => {
  const steps = archivedOutputSteps([
    archivedRead("55555555-5555-4555-8555-555555555555", true, [[{
      channel: "stdout",
      text: "{broken\nnot json either\n",
    }]]),
  ]);
  assertEquals(steps.map((step) => step.kind), ["unreadable"]);
});

test("an open stream or a thread with turns keeps the archive out (#442 F6)", () => {
  assertEquals(
    archivedOutputSteps([
      archivedRead("66666666-6666-4666-8666-666666666666", false, [[{
        channel: "stdout",
        text: toolLines[0],
      }]]),
      archivedRead("77777777-7777-4777-8777-777777777777", true, [[{
        channel: "status",
        text: "done",
      }]]),
    ]),
    [],
  );
  const kept = buildSessionThread([said(1, "agent")]);
  const steps = archivedOutputSteps([
    archivedRead("55555555-5555-4555-8555-555555555555", true, [[{
      channel: "stderr",
      text: "warn",
    }]]),
  ]);
  assertEquals(steps[0].kind === "output" && steps[0].errors, true);
  assertEquals(withArchivedOutput(kept, steps), kept);
});

const codexStdout = [
  { type: "thread.started", thread_id: "0199a213-81c0-7800-8aa1-bbab2a035a53" },
  { type: "turn.started" },
  {
    type: "item.completed",
    item: { id: "item_0", type: "reasoning", text: "Reading the brief." },
  },
  {
    type: "item.completed",
    item: {
      id: "item_1",
      type: "agent_message",
      text: "I will read the brief first.",
    },
  },
  {
    type: "item.started",
    item: {
      id: "item_2",
      type: "command_execution",
      command: "bash -lc 'cat brief.md'",
      aggregated_output: "",
      exit_code: null,
      status: "in_progress",
    },
  },
  {
    type: "item.completed",
    item: {
      id: "item_2",
      type: "command_execution",
      command: "bash -lc 'cat brief.md'",
      aggregated_output: "Write a release note.\n",
      exit_code: 0,
      status: "completed",
    },
  },
  {
    type: "item.completed",
    item: {
      id: "item_3",
      type: "file_change",
      changes: [{ path: "/work/NOTES.md", kind: "add" }],
      status: "completed",
    },
  },
  {
    type: "item.completed",
    item: {
      id: "item_4",
      type: "agent_message",
      text: "# Release note\nDone.",
    },
  },
  {
    type: "turn.completed",
    usage: { input_tokens: 120, cached_input_tokens: 0, output_tokens: 40 },
  },
].map((record) => JSON.stringify(record)).join("\n") + "\n";

const piStdout = [
  { type: "response", id: "prompt-1", command: "prompt", success: true },
  { type: "agent_start" },
  { type: "turn_start" },
  {
    type: "message_end",
    message: {
      role: "user",
      content: [{ type: "text", text: "What do the notes say?" }],
    },
  },
  { type: "message_start", message: { role: "assistant", content: [] } },
  {
    type: "message_update",
    usage: { input: 3, output: 5, totalTokens: 8 },
    assistantMessageEvent: {
      type: "text_delta",
      contentIndex: 0,
      delta: "hello ",
    },
  },
  {
    type: "message_end",
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "I will read the notes." },
        {
          type: "toolCall",
          id: "call-1",
          name: "read",
          arguments: { path: "notes.txt" },
        },
      ],
      stopReason: "toolUse",
    },
  },
  {
    type: "tool_execution_start",
    toolCallId: "call-1",
    toolName: "read",
    args: { path: "notes.txt" },
  },
  {
    type: "tool_execution_end",
    toolCallId: "call-1",
    toolName: "read",
    result: { content: [{ type: "text", text: "ship on friday" }] },
    isError: false,
  },
  {
    type: "message_end",
    message: {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "read",
      content: [{ type: "text", text: "ship on friday" }],
      isError: false,
    },
  },
  {
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "We ship on Friday." }],
      stopReason: "stop",
    },
  },
  {
    type: "turn_end",
    message: { role: "assistant", stopReason: "stop" },
    toolResults: [],
  },
  { type: "agent_end", messages: [], willRetry: false },
  { type: "agent_settled", aborted: false },
].map((record) => JSON.stringify(record)).join("\n") + "\n";

const noRawJson = (steps: ReturnType<typeof archivedOutputSteps>) =>
  steps.some((step) =>
    (step.kind === "said" || step.kind === "result") &&
    step.text.includes('"type"')
  );

test("a finished Codex step reads its exec --json events, never the raw JSON (#442 M2)", () => {
  const steps = archivedOutputSteps([
    archivedRead("88888888-8888-4888-8888-888888888888", true, [[{
      channel: "stdout",
      text: codexStdout.slice(0, 200),
    }], [{ channel: "stdout", text: codexStdout.slice(200) }]]),
  ]);
  assertEquals(
    steps.map((step) => step.kind),
    ["said", "used", "used", "result"],
  );
  assertEquals(
    steps[0].kind === "said" && steps[0].text,
    "I will read the brief first.",
  );
  const shell = steps[1];
  assertEquals(shell.kind === "used" && shell.tool, "shell");
  assertEquals(
    shell.kind === "used" && shell.target,
    "bash -lc 'cat brief.md'",
  );
  assertEquals(
    shell.kind === "used" && shell.detail.includes("Write a release note."),
    true,
  );
  const change = steps[2];
  assertEquals(change.kind === "used" && change.target, "/work/NOTES.md");
  assertEquals(
    steps[3].kind === "result" && steps[3].text,
    "# Release note\nDone.",
  );
  assertEquals(noRawJson(steps), false);
  assertEquals(archiveCounts(steps), { messages: 2, tools: 2 });
  assertEquals(
    archiveCounts(steps.filter((step) => step.kind !== "said")),
    { messages: 1, tools: 2 },
  );
});

test("a finished Pi step reads its rpc events, never the raw JSON (#442 M2)", () => {
  const steps = archivedOutputSteps([
    archivedRead("99999999-9999-4999-8999-999999999999", true, [[{
      channel: "stdout",
      text: piStdout,
    }]]),
  ]);
  assertEquals(steps.map((step) => step.kind), ["said", "used", "result"]);
  assertEquals(
    steps[0].kind === "said" && steps[0].text,
    "I will read the notes.",
  );
  const read = steps[1];
  assertEquals(read.kind === "used" && read.tool, "read");
  assertEquals(read.kind === "used" && read.target, "notes.txt");
  assertEquals(
    read.kind === "used" && read.detail.includes("ship on friday"),
    true,
  );
  assertEquals(
    steps[2].kind === "result" && steps[2].text,
    "We ship on Friday.",
  );
  assertEquals(noRawJson(steps), false);
});

test("a real stored Pi run reads as one agent message and its tool call (#442)", async () => {
  const stored = await readFile(
    new URL("../fixtures/pi-stream/stored-stdout.jsonl", import.meta.url),
    "utf8",
  );
  const steps = archivedOutputSteps([
    archivedRead("99999999-9999-4999-8999-999999999999", true, [[{
      channel: "stdout",
      text: stored,
    }]]),
  ]);
  assertEquals(steps.map((step) => step.kind), ["said", "used"]);
  assertEquals(steps[0].kind === "said" && steps[0].text, "hello\n\nworld");
  const read = steps[1];
  assertEquals(read.kind === "used" && read.tool, "read");
  assertEquals(read.kind === "used" && read.target, "notes.txt");
  assertEquals(noRawJson(steps), false);
  assertEquals(archiveCounts(steps), { messages: 1, tools: 1 });
});

test("a JSON line no harness writes is one unreadable row (#442 M2)", () => {
  const steps = archivedOutputSteps([
    archivedRead("99999999-9999-4999-8999-999999999999", true, [[{
      channel: "stdout",
      text: '{"no":"type"}\n[1,2]\n',
    }]]),
  ]);
  assertEquals(steps.map((step) => step.kind), ["unreadable"]);
});
