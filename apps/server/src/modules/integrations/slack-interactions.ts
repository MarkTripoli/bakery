import type { Inngest } from "inngest";
import { INNGEST_EVENT_DEFINITIONS } from "@bakery/contracts/events";
import { appendDomainEvent } from "@bakery/persistence/event-audit";
import {
  type PgDatabase,
  type PgTransactionClient,
} from "../../platform/database.ts";
import type { RequestSlackDependencies } from "../work/request-slack.ts";
import {
  answerSlackPress,
  decideSlackPress,
  type SlackPress,
  type SlackPressAction,
  type SlackPressOutcome,
} from "../work/request-slack-press.ts";
import {
  answerSlackQuestionPress,
  decideSlackQuestionPress,
  type SlackQuestionPressOutcome,
} from "./slack-question-presses.ts";
import type { SlackInstallationRecord } from "./slack-receipts.ts";

export const SLACK_INTERACTION_RECEIVED_EVENT = "slack.interaction_received";
export const SLACK_INTERACTION_RETENTION_DAYS = 7;
export const SLACK_INTERACTION_REPLY_DEADLINE_MS = 10_000;
export const SLACK_INTERACTION_MAX_ATTEMPTS = 5;
export const SLACK_INTERACTION_PENDING_GRACE_MS = 60_000;
export const SLACK_INTERACTION_PROCESSING_STALE_MS = 10 * 60_000;
const SLACK_INTERACTION_RECOVERY_BATCH = 100;
const SLACK_INTERACTION_FUNCTION_ID = "bakery-slack-interaction";
const SLACK_INTERACTION_RECOVERY_FUNCTION_ID =
  "bakery-slack-interaction-recovery";
const SLACK_INTERACTION_EVENT =
  INNGEST_EVENT_DEFINITIONS[SLACK_INTERACTION_RECEIVED_EVENT].name;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SlackInteractionStatus = Object.freeze(
  {
    Pending: "pending",
    Processing: "processing",
    Completed: "completed",
    Failed: "failed",
  } as const,
);

export const SlackInteractionFailure = Object.freeze(
  {
    ReplyNotShown: "reply_not_shown",
    ReplyError: "reply_error",
    ReplyTimeout: "reply_timeout",
    MaxAttempts: "max_attempts",
  } as const,
);
export type SlackInteractionFailure =
  (typeof SlackInteractionFailure)[keyof typeof SlackInteractionFailure];

export type CommitSlackInteractionResult =
  | Readonly<{ kind: "recorded"; receiptId: string }>
  | Readonly<{ kind: "duplicate"; receiptId: string }>
  | Readonly<{ kind: "conflict" }>;

export async function commitSlackInteractionReceipt(
  transaction: PgTransactionClient,
  input: Readonly<{
    installation: SlackInstallationRecord;
    press: SlackPress;
    payloadDigest: string;
    now: Date;
  }>,
): Promise<CommitSlackInteractionResult> {
  const { installation, press } = input;
  const receiptId = crypto.randomUUID();
  const inserted = await transaction.query(
    `insert into bakery.slack_interaction_receipts (
       id, organization_id, installation_id, app_id, team_id, user_id,
       action_ts, channel_id, message_ts, request_id, decision,
       payload_digest, status, received_at, updated_at, expires_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
       $14, $15)
     on conflict (app_id, team_id, user_id, action_ts) do nothing`,
    [
      receiptId,
      installation.organizationId,
      installation.installationId,
      press.appId,
      press.teamId,
      press.userId,
      press.actionTs,
      press.channelId,
      press.messageTs,
      press.requestId,
      press.decision,
      input.payloadDigest,
      SlackInteractionStatus.Pending,
      input.now,
      new Date(
        input.now.getTime() + SLACK_INTERACTION_RETENTION_DAYS * 86_400_000,
      ),
    ],
  );
  if (inserted.rowCount !== 1) {
    const existing = await transaction.query<
      { id: string; payloadDigest: string }
    >(
      `select id, payload_digest as "payloadDigest"
         from bakery.slack_interaction_receipts
        where app_id = $1 and team_id = $2 and user_id = $3 and action_ts = $4`,
      [press.appId, press.teamId, press.userId, press.actionTs],
    );
    const row = existing.rows[0]!;
    return row.payloadDigest === input.payloadDigest
      ? { kind: "duplicate", receiptId: row.id }
      : { kind: "conflict" };
  }
  await appendDomainEvent(transaction, {
    organizationId: installation.organizationId,
    eventType: SLACK_INTERACTION_RECEIVED_EVENT,
    aggregateId: receiptId,
    aggregateVersion: 1,
    payload: { receiptId },
    traceId: crypto.randomUUID(),
    outboxDeliveryKey: `slack-interaction:${receiptId}`,
  });
  return { kind: "recorded", receiptId };
}

type ClaimedRow = {
  organizationId: string;
  appId: string;
  teamId: string;
  userId: string;
  actionTs: string;
  channelId: string;
  messageTs: string;
  requestId: string;
  decision: SlackPressAction;
  attempts: number;
};

type SlackInteractionOutcome =
  | SlackPressOutcome["kind"]
  | SlackQuestionPressOutcome["kind"];

export type SlackInteractionResult =
  | Readonly<{ kind: "skipped" }>
  | Readonly<{ kind: "completed"; outcome: SlackInteractionOutcome }>
  | Readonly<{
    kind: "failed";
    outcome: SlackInteractionOutcome | null;
    code: SlackInteractionFailure;
  }>;

export type SlackInteractionDependencies =
  & RequestSlackDependencies
  & Readonly<{ database: PgDatabase; replyDeadlineMs?: number }>;

async function claimReceipt(
  database: PgDatabase,
  receiptId: string,
): Promise<ClaimedRow | null> {
  const claimed = await database.query<ClaimedRow>(
    `update bakery.slack_interaction_receipts
        set status = $2, attempts = attempts + 1, updated_at = now()
      where id = $1
        and (status = $3 or (status = $2
          and updated_at <= now() - ($4::bigint * interval '1 millisecond')))
      returning organization_id as "organizationId", app_id as "appId",
        team_id as "teamId", user_id as "userId", action_ts as "actionTs",
        channel_id as "channelId", message_ts as "messageTs",
        request_id as "requestId", decision, attempts`,
    [
      receiptId,
      SlackInteractionStatus.Processing,
      SlackInteractionStatus.Pending,
      SLACK_INTERACTION_PROCESSING_STALE_MS,
    ],
  );
  return claimed.rows[0] ?? null;
}

async function settleReceipt(
  database: PgDatabase,
  receiptId: string,
  settled: Readonly<{
    status: "completed" | "failed";
    outcome: string | null;
    code: SlackInteractionFailure | null;
  }>,
): Promise<void> {
  await database.query(
    `update bakery.slack_interaction_receipts
        set status = $2, outcome = $3, failure_code = $4,
            processed_at = now(), updated_at = now()
      where id = $1 and status = $5`,
    [
      receiptId,
      settled.status,
      settled.outcome,
      settled.code,
      SlackInteractionStatus.Processing,
    ],
  );
}

class ReplyDeadline extends Error {}

async function replyWithin(
  work: Promise<"shown" | "not_shown" | "none">,
  deadlineMs: number,
): Promise<"shown" | "not_shown" | "none"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ReplyDeadline()), deadlineMs);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
    work.catch(() => undefined);
  }
}

function replyFailure(error: unknown): SlackInteractionFailure {
  return error instanceof ReplyDeadline
    ? SlackInteractionFailure.ReplyTimeout
    : SlackInteractionFailure.ReplyError;
}

type DecidedPress = Readonly<{
  outcome: Readonly<{ kind: SlackInteractionOutcome }>;
  reply: () => Promise<"shown" | "not_shown" | "none">;
}>;

async function decidePress(
  options: SlackInteractionDependencies,
  organizationId: string,
  press: SlackPress,
): Promise<DecidedPress> {
  const { decision } = press;
  if (decision === "approve" || decision === "reject") {
    const outcome = await decideSlackPress(
      options.database,
      organizationId,
      { ...press, decision },
    );
    return {
      outcome,
      reply: () => answerSlackPress(options, organizationId, press, outcome),
    };
  }
  const outcome = await decideSlackQuestionPress(
    options.database,
    organizationId,
    { ...press, decision },
  );
  return {
    outcome,
    reply: () =>
      answerSlackQuestionPress(options, organizationId, press, outcome),
  };
}

export async function processSlackInteraction(
  options: SlackInteractionDependencies,
  receiptId: string,
): Promise<SlackInteractionResult> {
  const row = await claimReceipt(options.database, receiptId);
  if (row === null) return { kind: "skipped" };
  if (row.attempts > SLACK_INTERACTION_MAX_ATTEMPTS) {
    const code = SlackInteractionFailure.MaxAttempts;
    await settleReceipt(options.database, receiptId, {
      status: "failed",
      outcome: null,
      code,
    });
    return { kind: "failed", outcome: null, code };
  }
  const press: SlackPress = {
    appId: row.appId,
    teamId: row.teamId,
    userId: row.userId,
    channelId: row.channelId,
    messageTs: row.messageTs,
    actionTs: row.actionTs,
    decision: row.decision,
    requestId: row.requestId,
  };
  const decided = await decidePress(options, row.organizationId, press);
  const outcome = decided.outcome;
  let code: SlackInteractionFailure | null = null;
  try {
    const reply = await replyWithin(
      decided.reply(),
      options.replyDeadlineMs ?? SLACK_INTERACTION_REPLY_DEADLINE_MS,
    );
    if (reply === "not_shown") code = SlackInteractionFailure.ReplyNotShown;
  } catch (error) {
    code = replyFailure(error);
  }
  await settleReceipt(options.database, receiptId, {
    status: code === null ? "completed" : "failed",
    outcome: outcome.kind,
    code,
  });
  return code === null
    ? { kind: "completed", outcome: outcome.kind }
    : { kind: "failed", outcome: outcome.kind, code };
}

export async function dueSlackInteractions(
  database: PgDatabase,
  limit = SLACK_INTERACTION_RECOVERY_BATCH,
): Promise<string[]> {
  const due = await database.query<{ id: string }>(
    `select id from bakery.slack_interaction_receipts
      where (status = $2
          and updated_at <= now() - ($4::bigint * interval '1 millisecond'))
         or (status = $3
          and updated_at <= now() - ($5::bigint * interval '1 millisecond'))
      order by updated_at, id
      limit $1`,
    [
      limit,
      SlackInteractionStatus.Pending,
      SlackInteractionStatus.Processing,
      SLACK_INTERACTION_PENDING_GRACE_MS,
      SLACK_INTERACTION_PROCESSING_STALE_MS,
    ],
  );
  return due.rows.map((row) => row.id);
}

export async function sweepExpiredSlackInteractionReceipts(
  database: Pick<PgTransactionClient, "query">,
  input: Readonly<{ now: Date; limit: number }>,
): Promise<number> {
  const removed = await database.query(
    `with doomed as materialized (
       select id from bakery.slack_interaction_receipts
        where expires_at <= $1 and status in ($3, $4)
        order by expires_at, id
        limit $2
        for update skip locked
     )
     delete from bakery.slack_interaction_receipts receipt
      using doomed where receipt.id = doomed.id`,
    [
      input.now,
      Math.min(Math.max(Math.trunc(input.limit), 1), 5000),
      SlackInteractionStatus.Completed,
      SlackInteractionStatus.Failed,
    ],
  );
  return removed.rowCount ?? 0;
}

export function slackInteractionReceiptId(event: unknown): string | undefined {
  if (!event || typeof event !== "object") return undefined;
  const data = (event as { data?: unknown }).data;
  if (!data || typeof data !== "object") return undefined;
  const id = (data as { aggregateId?: unknown }).aggregateId;
  return typeof id === "string" && UUID.test(id) ? id : undefined;
}

export function createSlackInteractionWorkflow(
  options: SlackInteractionDependencies & Readonly<{ client: Inngest }>,
) {
  const { client, ...dependencies } = options;
  return client.createFunction(
    {
      id: SLACK_INTERACTION_FUNCTION_ID,
      retries: 3,
      concurrency: [{ limit: 4 }],
      triggers: [{ event: SLACK_INTERACTION_EVENT }],
    },
    async ({ event, step }) => {
      const receiptId = slackInteractionReceiptId(event);
      if (!receiptId) return { kind: "ignored" as const };
      return await step.run(
        `process-slack-interaction-${receiptId}`,
        () => processSlackInteraction(dependencies, receiptId),
      );
    },
  );
}

export function createSlackInteractionRecovery(
  options: Readonly<{ client: Inngest; database: PgDatabase }>,
) {
  return options.client.createFunction(
    {
      id: SLACK_INTERACTION_RECOVERY_FUNCTION_ID,
      retries: 3,
      concurrency: [{ limit: 1 }],
      triggers: [{ cron: "* * * * *" }],
    },
    async ({ step }) => {
      const due = await step.run(
        "due-slack-interactions",
        () => dueSlackInteractions(options.database),
      );
      for (const receiptId of due) {
        await step.sendEvent(`rearm-slack-interaction-${receiptId}`, {
          name: SLACK_INTERACTION_EVENT,
          data: { aggregateId: receiptId, payload: { receiptId } },
        });
      }
      return { rearmed: due.length };
    },
  );
}
