import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import { HttpMethod } from "../../packages/contracts/src/action-registry.ts";
import { CoordinatorTurnJobOutputSchema } from "../../packages/contracts/src/coordinator-turn.ts";
import { createTaskActionRegistry } from "../../apps/server/src/task-actions.ts";
import { createWorkTaskHandlers } from "../../apps/server/src/modules/work/index.ts";
import { bakeryDataMigrations } from "../../apps/server/src/data-migrations.ts";
import { questionFeedSequenceBackfill } from "../../apps/server/src/modules/work/migrations/data/0474_question_feed_sequence.ts";
import {
  assembleTranscript,
  idsOfKind,
  TASK_TRANSCRIPT_ACTION,
  type TranscriptDetails,
  type TranscriptHead,
  transcriptCursorBinding,
} from "../../apps/server/src/modules/conversation/transcript.ts";
import {
  CANCELED_TURN_SUMMARY,
  IDLE_TURN_SUMMARY,
  NO_TURN_WORK,
  normalizeTurnWork,
  summarizeTurnWork,
  toTurnWorkRecord,
} from "../../apps/server/src/modules/conversation/work-records.ts";
import { toMessage } from "../../apps/server/src/modules/conversation/postgres.ts";
import { toQuestion } from "../../apps/server/src/modules/conversation/questions.ts";

const organizationId = "00000000-0000-4000-8000-000000000001";
const conversationId = "00000000-0000-4000-8000-000000000002";
const taskId = "00000000-0000-4000-8000-000000000003";
const turnId = "00000000-0000-4000-8000-000000000004";
const askId = "00000000-0000-4000-8000-000000000005";
const replyId = "00000000-0000-4000-8000-000000000006";
const questionId = "00000000-0000-4000-8000-000000000008";
const recordId = "00000000-0000-4000-8000-000000000009";
const authorId = "00000000-0000-4000-8000-00000000000a";
const at = "2026-12-22T10:00:00.000Z";
const later = "2026-12-22T10:04:00.000Z";

function message(
  id: string,
  sequence: string,
  intent: "agent_request" | "agent_output",
) {
  const fromAgent = intent === "agent_output";
  return toMessage({
    id,
    conversation_id: conversationId,
    author_id: fromAgent ? null : authorId,
    agent_session_id: null,
    message_type: fromAgent ? "assistant" : "user",
    body: fromAgent ? "Fixed the check." : "Fix the check",
    client_message_id: `client-${sequence}`,
    reply_to_id: null,
    created_at: at,
    updated_at: at,
    version: 1,
    sequence,
    intent,
    comment_context: null,
    reasoning: fromAgent ? "The check fails on a stale snapshot." : null,
    reasoning_duration_ms: fromAgent ? 1_200 : null,
  });
}

function details(): TranscriptDetails {
  return {
    messages: new Map([
      [askId, message(askId, "1", "agent_request")],
      [replyId, message(replyId, "2", "agent_output")],
    ]),
    questions: new Map([
      [
        questionId,
        toQuestion({
          id: questionId,
          kind: "question",
          conversation_id: conversationId,
          task_id: taskId,
          run_id: null,
          turn_id: turnId,
          generation: 1,
          prompt: "Update the snapshot too?",
          options: null,
          allow_free_text: true,
          audience: { type: "task_participants" },
          expires_at: null,
          status: "open",
          answer: null,
          answered_by: null,
          answered_at: null,
          answer_digest: null,
          created_at: at,
          updated_at: at,
          version: 1,
        }),
      ],
    ]),
    workRecords: new Map([
      [
        recordId,
        toTurnWorkRecord({
          id: recordId,
          conversation_id: conversationId,
          turn_id: turnId,
          trigger_message_id: askId,
          output_message_id: replyId,
          outcome: "completed",
          failure_code: null,
          summary: "Replied, asked 1 question",
          tools_used: ["Read", "Edit"],
          files_changed: ["src/check.ts"],
          model: "claude-opus-5-5",
          started_at: at,
          finished_at: later,
          created_at: later,
        }),
      ],
    ]),
  };
}

const newestFirst: TranscriptHead[] = [
  { kind: "work_record", id: recordId, sequence: "4" },
  { kind: "question", id: questionId, sequence: "3" },
  { kind: "message", id: replyId, sequence: "2" },
  { kind: "message", id: askId, sequence: "1" },
];

test("the task transcript read is registered as GET /v1/tasks/:id/transcript", () => {
  const handlers = createWorkTaskHandlers("t".repeat(32));
  assertEquals(typeof handlers.transcriptList, "function");
  const registry = createTaskActionRegistry(handlers);
  const action = registry.get(TASK_TRANSCRIPT_ACTION);
  assertEquals(action.name, "tasks.transcript");
  assertEquals(action.method, HttpMethod.Get);
  assertEquals(action.path, "/v1/tasks/:id/transcript");
  assertEquals(action.input.safeParse({ limit: 10 }).success, true);
  assertEquals(
    action.output.safeParse({
      items: assembleTranscript(newestFirst, details()),
      nextCursor: null,
    }).success,
    true,
  );
});

test("the transcript assembles every kind of entry in sequence order with one field set", () => {
  const items = assembleTranscript(newestFirst, details());
  assertEquals(
    items.map((item) => [item.sequence, item.kind]),
    [
      ["4", "work_record"],
      ["3", "question"],
      ["2", "message"],
      ["1", "message"],
    ],
  );
  for (const item of items) {
    const set = [
      item.message === null ? null : "message",
      item.question === null ? null : "question",
      item.workRecord === null ? null : "work_record",
    ].filter((kind) => kind !== null);
    assertEquals(set, [item.kind]);
  }
  const record = items[0]?.workRecord;
  assertEquals(record?.filesChanged, ["src/check.ts"]);
  assertEquals(record?.toolsUsed, ["Read", "Edit"]);
  assertEquals(record?.outputMessageId, replyId);
  assertEquals(record?.model, "claude-opus-5-5");
  assertEquals(record?.durationMs, 240_000);
});

test("an agent reply in the transcript keeps the reasoning stored on the message", () => {
  const items = assembleTranscript(newestFirst, details());
  const reply = items.find((item) => item.message?.id === replyId)?.message;
  assertEquals(reply?.reasoning, "The check fails on a stale snapshot.");
  assertEquals(reply?.reasoningDurationMs, 1_200);
  const ask = items.find((item) => item.message?.id === askId)?.message;
  assertEquals(ask?.reasoning, null);
});

test("a transcript entry whose record is missing fails instead of reading as empty", () => {
  const partial: TranscriptDetails = { ...details(), workRecords: new Map() };
  assertThrows(
    () => assembleTranscript(newestFirst, partial),
    Error,
    `TRANSCRIPT_ITEM_MISSING:work_record:${recordId}`,
  );
});

test("the transcript reads each kind's records by the ids on the page", () => {
  assertEquals(idsOfKind(newestFirst, "message"), [replyId, askId]);
  assertEquals(idsOfKind(newestFirst, "work_record"), [recordId]);
  assertEquals(idsOfKind([], "question"), []);
});

test("the transcript cursor is bound to the task, the reader and newest-first order", () => {
  assertEquals(transcriptCursorBinding(organizationId, authorId, taskId), {
    action: "tasks.transcript",
    organizationId,
    principalId: authorId,
    ordering: "sequence:desc,id:desc",
    filters: `task:${taskId}`,
    schemaVersion: 1,
  });
});

test("a completed turn's summary counts what it did in one sentence", () => {
  assertEquals(
    summarizeTurnWork({
      outcome: "completed",
      effects: [
        { type: "reply", body: "Done." },
        { type: "question", prompt: "Bump the version?" },
      ],
      failureDetail: null,
    }),
    "Replied, asked 1 question",
  );
  assertEquals(
    summarizeTurnWork({
      outcome: "completed",
      effects: [
        { type: "reply", body: "One." },
        { type: "reply", body: "Two." },
        { type: "question", prompt: "First?" },
        { type: "question", prompt: "Second?" },
      ],
      failureDetail: null,
    }),
    "Sent 2 replies, asked 2 questions",
  );
  assertEquals(
    summarizeTurnWork({
      outcome: "completed",
      effects: [],
      failureDetail: null,
    }),
    IDLE_TURN_SUMMARY,
  );
});

test("a failed or canceled turn's summary says how it ended", () => {
  assertEquals(
    summarizeTurnWork({
      outcome: "failed",
      effects: [],
      failureDetail: "The coordinator model run exceeded its time limit",
    }),
    "Failed: The coordinator model run exceeded its time limit",
  );
  assertEquals(
    summarizeTurnWork({ outcome: "failed", effects: [], failureDetail: null }),
    "Failed",
  );
  assertEquals(
    summarizeTurnWork({
      outcome: "canceled",
      effects: [{ type: "reply", body: "Ignored." }],
      failureDetail: null,
    }),
    CANCELED_TURN_SUMMARY,
  );
});

test("turn work keeps each tool and file once in first-use order", () => {
  assertEquals(normalizeTurnWork(undefined), NO_TURN_WORK);
  assertEquals(
    normalizeTurnWork({
      toolsUsed: ["Read", "Edit", "Read", "Bash"],
      filesChanged: ["b.ts", "a.ts", "b.ts"],
    }),
    { toolsUsed: ["Read", "Edit", "Bash"], filesChanged: ["b.ts", "a.ts"] },
  );
});

test("a turn that never started has no duration", () => {
  const record = toTurnWorkRecord({
    id: recordId,
    conversation_id: conversationId,
    turn_id: turnId,
    trigger_message_id: askId,
    output_message_id: null,
    outcome: "canceled",
    failure_code: null,
    summary: CANCELED_TURN_SUMMARY,
    tools_used: [],
    files_changed: [],
    model: null,
    started_at: null,
    finished_at: later,
    created_at: later,
  });
  assertEquals(record.startedAt, null);
  assertEquals(record.durationMs, null);
});

test("the worker's turn output may report the work it did", () => {
  const base = {
    effects: [],
    model: "claude-opus-5-5",
    claudeCodeVersion: "2.0.0",
    sessionId: "session-1",
  };
  const withWork = CoordinatorTurnJobOutputSchema.safeParse({
    ...base,
    work: { toolsUsed: ["Read"], filesChanged: ["src/check.ts"] },
  });
  const withoutWork = CoordinatorTurnJobOutputSchema.safeParse(base);
  const unknownField = CoordinatorTurnJobOutputSchema.safeParse({
    ...base,
    work: { toolsUsed: [], filesChanged: [], extra: true },
  });
  assertEquals(withWork.success, true);
  assertEquals(withWork.data?.work, {
    toolsUsed: ["Read"],
    filesChanged: ["src/check.ts"],
  });
  assertEquals(withoutWork.success, true);
  assertEquals(withoutWork.data?.work, undefined);
  assertEquals(unknownField.success, false);
});

test("existing questions get their feed place from a data migration, not the schema migration", async () => {
  assert(
    bakeryDataMigrations.includes(questionFeedSequenceBackfill),
    "the question feed sequence backfill runs with every data migration",
  );
  assertEquals(
    questionFeedSequenceBackfill.version,
    "0474_question_feed_sequence",
  );
  const schema = await readFile(
    new URL(
      "../../apps/server/src/modules/work/migrations/bakery/0474_turn_work_records.sql",
      import.meta.url,
    ),
    "utf8",
  );
  assertEquals(/\bupdate\s+bakery\./i.test(schema), false);
});
