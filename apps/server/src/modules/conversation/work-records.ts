import type { z } from "zod";
import { contractSchemas } from "@bakery/contracts/contracts";
import type { CoordinatorTurnWork } from "@bakery/contracts/coordinator-turn";
import type { PgTransactionClient } from "@bakery/persistence";
import type { CoordinatorEffect } from "./coordinator.ts";
import { allocateConversationFeedSequence } from "./feed-sequence.ts";

export type TurnWorkRecord = z.output<typeof contractSchemas.TurnWorkRecord>;
export type TurnOutcome = TurnWorkRecord["outcome"];

export const NO_TURN_WORK: CoordinatorTurnWork = Object.freeze({
  toolsUsed: [],
  filesChanged: [],
});

export const CANCELED_TURN_SUMMARY = "Canceled before it finished";
export const IDLE_TURN_SUMMARY = "Made no changes";

export type TurnWorkSummaryInput = Readonly<{
  outcome: TurnOutcome;
  effects: readonly CoordinatorEffect[];
  failureDetail: string | null;
}>;

export type TurnWorkFacts = Readonly<{
  organizationId: string;
  conversationId: string;
  turnId: string;
  triggerMessageId: string;
  outputMessageId: string | null;
  outcome: TurnOutcome;
  failureCode: string | null;
  summary: string;
  work: CoordinatorTurnWork;
}>;

export type TurnWorkRecordRow = {
  id: string;
  conversation_id: string;
  turn_id: string;
  trigger_message_id: string;
  output_message_id: string | null;
  outcome: string;
  failure_code: string | null;
  summary: string;
  tools_used: string[];
  files_changed: string[];
  model: string | null;
  started_at: Date | string | null;
  finished_at: Date | string;
  created_at: Date | string;
};

export const TURN_WORK_RECORD_COLUMNS = `record.id, record.conversation_id,
  record.turn_id, record.trigger_message_id, record.output_message_id,
  record.outcome, record.failure_code, record.summary, record.tools_used,
  record.files_changed, record.model, record.started_at, record.finished_at,
  record.created_at`;

function counted(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function countOf(
  effects: readonly CoordinatorEffect[],
  type: CoordinatorEffect["type"],
): number {
  return effects.filter((effect) => effect.type === type).length;
}

function sentence(parts: readonly string[]): string {
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function replyWork(replies: number): string {
  if (replies === 0) return "";
  return replies === 1 ? "replied" : `sent ${replies} replies`;
}

function countedWork(
  verb: string,
  count: number,
  singular: string,
  plural: string,
): string {
  return count === 0 ? "" : `${verb} ${counted(count, singular, plural)}`;
}

function completedWork(effects: readonly CoordinatorEffect[]): string[] {
  return [
    replyWork(countOf(effects, "reply")),
    countedWork(
      "asked",
      countOf(effects, "question"),
      "question",
      "questions",
    ),
    countedWork(
      "proposed",
      countOf(effects, "planRevision"),
      "plan revision",
      "plan revisions",
    ),
    countedWork(
      "proposed",
      countOf(effects, "definitionProposal"),
      "workflow",
      "workflows",
    ),
  ].filter((part) => part.length > 0);
}

export function summarizeTurnWork(input: TurnWorkSummaryInput): string {
  if (input.outcome === "canceled") return CANCELED_TURN_SUMMARY;
  if (input.outcome === "failed") {
    return input.failureDetail === null
      ? "Failed"
      : `Failed: ${input.failureDetail}`;
  }
  const parts = completedWork(input.effects);
  return parts.length === 0 ? IDLE_TURN_SUMMARY : sentence(parts);
}

function distinct(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export function normalizeTurnWork(
  work: CoordinatorTurnWork | undefined,
): CoordinatorTurnWork {
  if (work === undefined) return NO_TURN_WORK;
  return {
    toolsUsed: distinct(work.toolsUsed),
    filesChanged: distinct(work.filesChanged),
  };
}

function toIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function durationMs(
  startedAt: Date | string | null,
  finishedAt: Date | string,
): number | null {
  if (startedAt === null) return null;
  const elapsed = new Date(finishedAt).getTime() -
    new Date(startedAt).getTime();
  return Math.max(0, elapsed);
}

export function toTurnWorkRecord(row: TurnWorkRecordRow): TurnWorkRecord {
  return contractSchemas.TurnWorkRecord.parse({
    id: row.id,
    conversationId: row.conversation_id,
    turnId: row.turn_id,
    triggerMessageId: row.trigger_message_id,
    outputMessageId: row.output_message_id,
    outcome: row.outcome,
    failureCode: row.failure_code,
    summary: row.summary,
    toolsUsed: row.tools_used,
    filesChanged: row.files_changed,
    model: row.model,
    startedAt: row.started_at === null ? null : toIso(row.started_at),
    finishedAt: toIso(row.finished_at),
    durationMs: durationMs(row.started_at, row.finished_at),
    createdAt: toIso(row.created_at),
  });
}

export async function recordTurnWork(
  transaction: PgTransactionClient,
  facts: TurnWorkFacts,
): Promise<string> {
  const sequence = await allocateConversationFeedSequence(
    transaction,
    facts.organizationId,
    facts.conversationId,
  );
  const work = normalizeTurnWork(facts.work);
  await transaction.query(
    `insert into bakery.turn_work_records (
       organization_id, conversation_id, turn_id, trigger_message_id,
       output_message_id, sequence, outcome, failure_code, summary,
       tools_used, files_changed, model, started_at, finished_at
     ) select $1, $2, turn.id, $4, $5, $6, $7, $8, $9, $10::jsonb,
              $11::jsonb, turn.model, turn.started_at,
              coalesce(turn.finished_at, now())
         from bakery.conversation_turns turn
        where turn.organization_id = $1 and turn.id = $3
     on conflict (organization_id, turn_id) do nothing`,
    [
      facts.organizationId,
      facts.conversationId,
      facts.turnId,
      facts.triggerMessageId,
      facts.outputMessageId,
      sequence,
      facts.outcome,
      facts.failureCode,
      facts.summary,
      JSON.stringify(work.toolsUsed),
      JSON.stringify(work.filesChanged),
    ],
  );
  return sequence;
}
