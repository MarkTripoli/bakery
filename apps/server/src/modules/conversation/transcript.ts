import type { z } from "zod";
import type { ActionContext } from "@bakery/contracts/action-registry";
import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "@bakery/persistence";
import {
  type CursorBinding,
  decodeSequenceIdCursor,
  encodeSequenceIdCursor,
} from "../../platform/cursor.ts";
import { readableTaskClause } from "../work/run-activity.ts";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import { type MessageRow, toMessage } from "./postgres.ts";
import { type QuestionView, readQuestionsById } from "./questions.ts";
import {
  toTurnWorkRecord,
  TURN_WORK_RECORD_COLUMNS,
  type TurnWorkRecord,
  type TurnWorkRecordRow,
} from "./work-records.ts";

export const TASK_TRANSCRIPT_ACTION = "tasks.transcript";
export const DEFAULT_TRANSCRIPT_PAGE = 25;

export type TaskTranscriptItem = z.output<
  typeof contractSchemas.TaskTranscriptItem
>;
export type TaskTranscriptPage = z.output<
  typeof contractSchemas["Page<TaskTranscriptItem>"]
>;
export type TranscriptKind = TaskTranscriptItem["kind"];
type Message = ReturnType<typeof toMessage>;

export type TranscriptHead = Readonly<{
  kind: TranscriptKind;
  id: string;
  sequence: string;
}>;

export type TranscriptDetails = Readonly<{
  messages: ReadonlyMap<string, Message>;
  questions: ReadonlyMap<string, QuestionView>;
  workRecords: ReadonlyMap<string, TurnWorkRecord>;
}>;

type TranscriptQuery = Readonly<{ cursor?: string; limit?: number }>;

const EMPTY_ENTRY = Object.freeze({
  message: null,
  question: null,
  workRecord: null,
});

function detail<T>(found: ReadonlyMap<string, T>, head: TranscriptHead): T {
  const value = found.get(head.id);
  if (value === undefined) {
    throw new Error(`TRANSCRIPT_ITEM_MISSING:${head.kind}:${head.id}`);
  }
  return value;
}

function entryFor(head: TranscriptHead, details: TranscriptDetails) {
  switch (head.kind) {
    case "message":
      return { message: detail(details.messages, head) };
    case "question":
      return { question: detail(details.questions, head) };
    case "work_record":
      return { workRecord: detail(details.workRecords, head) };
  }
}

export function toTranscriptItem(
  head: TranscriptHead,
  details: TranscriptDetails,
): TaskTranscriptItem {
  return contractSchemas.TaskTranscriptItem.parse({
    sequence: head.sequence,
    kind: head.kind,
    ...EMPTY_ENTRY,
    ...entryFor(head, details),
  });
}

export function assembleTranscript(
  heads: readonly TranscriptHead[],
  details: TranscriptDetails,
): TaskTranscriptItem[] {
  return heads.map((head) => toTranscriptItem(head, details));
}

export function idsOfKind(
  heads: readonly TranscriptHead[],
  kind: TranscriptKind,
): string[] {
  return heads.filter((head) => head.kind === kind).map((head) => head.id);
}

export function transcriptCursorBinding(
  organizationId: string,
  principalId: string,
  taskId: string,
): CursorBinding {
  return {
    action: TASK_TRANSCRIPT_ACTION,
    organizationId,
    principalId,
    ordering: "sequence:desc,id:desc",
    filters: `task:${taskId}`,
    schemaVersion: 1,
  };
}

function taskIdOf(context: ActionContext): string {
  const value = context.params.id;
  if (!value) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return value;
}

async function readableTaskConversation(
  context: ActionContext,
  taskId: string,
): Promise<string> {
  const { transaction, organizationId, actor } = requireWorkTransaction(
    context,
  );
  const reach = readableTaskClause(actor, 3);
  const found = await transaction.query<{ conversation_id: string | null }>(
    `select task.conversation_id from bakery.tasks task
      where task.organization_id = $1 and task.id = $2 and ${reach.sql}`,
    [organizationId, taskId, ...reach.values],
  );
  const conversationId = found.rows[0]?.conversation_id;
  if (conversationId === undefined || conversationId === null) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  return conversationId;
}

async function readTranscriptHeads(
  transaction: PgTransactionClient,
  facts: Readonly<{
    organizationId: string;
    conversationId: string;
    principalId: string;
    before: Readonly<{ sequence: string; id: string }> | null;
    limit: number;
  }>,
): Promise<TranscriptHead[]> {
  const result = await transaction.query<TranscriptHead>(
    `select item.kind, item.id, item.sequence::text as sequence
       from (
         select 'message'::text as kind, message.id, message.sequence
           from bakery.messages message
          where message.organization_id = $1
            and message.conversation_id = $2
         union all
         select 'question'::text, q.id, q.feed_sequence
           from bakery.questions q
          where q.organization_id = $1 and q.conversation_id = $2
            and q.kind = 'question' and q.feed_sequence is not null
            and (q.audience ->> 'type' <> 'principals'
                 or q.audience -> 'principalIds' @> to_jsonb($3::text))
         union all
         select 'work_record'::text, record.id, record.sequence
           from bakery.turn_work_records record
          where record.organization_id = $1
            and record.conversation_id = $2
       ) item
      where $4::bigint is null
         or (item.sequence, item.id) < ($4::bigint, $5::uuid)
      order by item.sequence desc, item.id desc
      limit $6`,
    [
      facts.organizationId,
      facts.conversationId,
      facts.principalId,
      facts.before?.sequence ?? null,
      facts.before?.id ?? null,
      facts.limit,
    ],
  );
  return result.rows;
}

async function readMessages(
  transaction: PgTransactionClient,
  organizationId: string,
  ids: readonly string[],
): Promise<Map<string, Message>> {
  if (ids.length === 0) return new Map();
  const result = await transaction.query<MessageRow>(
    `select message.id, message.conversation_id, message.author_id,
            message.agent_session_id, message.message_type, message.body,
            message.client_message_id, message.reply_to_id,
            message.created_at, message.updated_at, message.version,
            message.sequence::text, message.intent, message.comment_context,
            message.reasoning, message.reasoning_duration_ms
       from bakery.messages message
      where message.organization_id = $1 and message.id = any($2::uuid[])`,
    [organizationId, ids],
  );
  return new Map(result.rows.map((row) => [row.id, toMessage(row)]));
}

async function readWorkRecords(
  transaction: PgTransactionClient,
  organizationId: string,
  ids: readonly string[],
): Promise<Map<string, TurnWorkRecord>> {
  if (ids.length === 0) return new Map();
  const result = await transaction.query<TurnWorkRecordRow>(
    `select ${TURN_WORK_RECORD_COLUMNS}
       from bakery.turn_work_records record
      where record.organization_id = $1 and record.id = any($2::uuid[])`,
    [organizationId, ids],
  );
  return new Map(result.rows.map((row) => [row.id, toTurnWorkRecord(row)]));
}

async function readTranscriptDetails(
  transaction: PgTransactionClient,
  organizationId: string,
  heads: readonly TranscriptHead[],
): Promise<TranscriptDetails> {
  return {
    messages: await readMessages(
      transaction,
      organizationId,
      idsOfKind(heads, "message"),
    ),
    questions: await readQuestionsById(
      transaction,
      organizationId,
      idsOfKind(heads, "question"),
    ),
    workRecords: await readWorkRecords(
      transaction,
      organizationId,
      idsOfKind(heads, "work_record"),
    ),
  };
}

export function createTaskTranscriptHandler(secret: string) {
  return async (
    context: ActionContext,
    rawInput: unknown,
  ): Promise<TaskTranscriptPage> => {
    const { transaction, organizationId, principalId } = requireWorkTransaction(
      context,
    );
    const input = rawInput as TranscriptQuery;
    const taskId = taskIdOf(context);
    const binding = transcriptCursorBinding(
      organizationId,
      principalId,
      taskId,
    );
    const before = await decodeSequenceIdCursor(secret, input.cursor, binding);
    const conversationId = await readableTaskConversation(context, taskId);
    const limit = input.limit ?? DEFAULT_TRANSCRIPT_PAGE;
    const heads = await readTranscriptHeads(transaction, {
      organizationId,
      conversationId,
      principalId,
      before,
      limit: limit + 1,
    });
    const visible = heads.slice(0, limit);
    const last = visible.at(-1);
    const details = await readTranscriptDetails(
      transaction,
      organizationId,
      visible,
    );
    return {
      items: assembleTranscript(visible, details),
      nextCursor: heads.length > limit && last
        ? await encodeSequenceIdCursor(secret, binding, {
          sequence: last.sequence,
          id: last.id,
        })
        : null,
    };
  };
}
