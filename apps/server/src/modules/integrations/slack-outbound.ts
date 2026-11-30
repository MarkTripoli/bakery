import type { Inngest } from "inngest";
import { INNGEST_EVENT_DEFINITIONS } from "@bakery/contracts/events";
import { appendDomainEvent } from "@bakery/persistence/event-audit";
import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import {
  createSlackSender,
  findSlackDeliveryTarget,
  type RequestSlackDependencies,
  type SlackBlock,
  type SlackDeliveryTarget,
} from "../work/request-slack.ts";
import { EMAIL_LINK_ORGANIZATION_PARAM } from "../work/request-email.ts";
import {
  SLACK_OUTBOUND_QUEUED_EVENT,
  SlackOutboundKind,
  SlackOutboundState,
} from "./slack-outbound-queue.ts";

export const SLACK_OUTBOUND_MAX_ATTEMPTS = 5;
export const SLACK_OUTBOUND_RETRY_BASE_MS = 30_000;
export const SLACK_OUTBOUND_SENDING_STALE_MS = 10 * 60_000;
export const SLACK_OUTBOUND_MARKER_PARAM = "slack";
export const SLACK_COPY_DELIVERED_EVENT = "conversation.slack_copy_delivered";
export const SLACK_COPY_FAILED_EVENT = "conversation.slack_copy_failed";
const SLACK_OUTBOUND_BODY_LIMIT = 3600;
const SLACK_OUTBOUND_RECOVERY_BATCH = 100;
const SLACK_OUTBOUND_FUNCTION_ID = "bakery-slack-outbound";
const SLACK_OUTBOUND_RECOVERY_FUNCTION_ID = "bakery-slack-outbound-recovery";
const SLACK_OUTBOUND_EVENT =
  INNGEST_EVENT_DEFINITIONS[SLACK_OUTBOUND_QUEUED_EVENT].name;
const MESSAGE_POST = { id: "slack.message.post", version: 1 } as const;
const MESSAGE_UPDATE = { id: "slack.message.update", version: 1 } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SlackOutboundFailure = Object.freeze(
  {
    BindingGone: "binding_gone",
    SlackUnavailable: "slack_unavailable",
    WrongAudience: "wrong_audience",
    ProgressPending: "progress_pending",
    ProgressNotPosted: "progress_not_posted",
    Uncertain: "uncertain",
    MaxAttempts: "max_attempts",
  } as const,
);

export type SlackOutboundDependencies =
  & RequestSlackDependencies
  & Readonly<{ database: PgDatabase }>;

export type SlackOutboundResult =
  | Readonly<{ kind: "skipped" }>
  | Readonly<{ kind: "delivered"; slackTs: string }>
  | Readonly<{ kind: "retrying"; code: string }>
  | Readonly<{ kind: "failed"; code: string }>;

type ClaimedRow = {
  organizationId: string;
  conversationId: string;
  bindingId: string;
  kind: SlackOutboundKind;
  sourceId: string;
  body: string;
  blocks: SlackBlock[] | null;
  attempts: number;
};

type ThreadRow = {
  channelId: string;
  threadTs: string;
  teamId: string;
  taskId: string | null;
};

async function claimOutbound(
  database: PgDatabase,
  outboundId: string,
): Promise<ClaimedRow | null> {
  const claimed = await database.query<ClaimedRow>(
    `update bakery.slack_outbound_messages
        set state = $2, attempts = attempts + 1, updated_at = now(),
            version = version + 1
      where id = $1
        and ((state = $3 and next_attempt_at <= now())
          or (state = $2
            and updated_at <= now() - ($4::bigint * interval '1 millisecond')))
      returning organization_id as "organizationId",
        conversation_id as "conversationId", binding_id as "bindingId",
        kind, source_id as "sourceId", body, blocks, attempts`,
    [
      outboundId,
      SlackOutboundState.Sending,
      SlackOutboundState.Pending,
      SLACK_OUTBOUND_SENDING_STALE_MS,
    ],
  );
  return claimed.rows[0] ?? null;
}

async function boundThread(
  database: PgDatabase,
  row: ClaimedRow,
): Promise<ThreadRow | null> {
  const found = await database.query<ThreadRow>(
    `select binding.channel_id as "channelId", binding.thread_ts as "threadTs",
            installation.team_id as "teamId",
            (select task.id from bakery.tasks task
              where task.organization_id = binding.organization_id
                and task.conversation_id = binding.conversation_id
              order by task.created_at, task.id
              limit 1) as "taskId"
       from bakery.slack_thread_bindings binding
       join bakery.slack_installations installation
         on installation.organization_id = binding.organization_id
        and installation.id = binding.installation_id
        and installation.status = 'active'
      where binding.organization_id = $1 and binding.id = $2
        and binding.conversation_id = $3`,
    [row.organizationId, row.bindingId, row.conversationId],
  );
  return found.rows[0] ?? null;
}

function escapeSlack(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(
    ">",
    "&gt;",
  );
}

export function slackOutboundMarker(outboundId: string): string {
  return `${SLACK_OUTBOUND_MARKER_PARAM}=${outboundId}`;
}

export function slackOutboundText(
  publicBaseUrl: string,
  facts: Readonly<{
    outboundId: string;
    organizationId: string;
    body: string;
    taskId?: string | null;
  }>,
): string {
  const address = new URL(
    facts.taskId ? `/tasks/${facts.taskId}` : "/",
    publicBaseUrl,
  );
  address.searchParams.set(EMAIL_LINK_ORGANIZATION_PARAM, facts.organizationId);
  address.searchParams.set(SLACK_OUTBOUND_MARKER_PARAM, facts.outboundId);
  const body = escapeSlack(facts.body.trim()).slice(
    0,
    SLACK_OUTBOUND_BODY_LIMIT,
  );
  const link = `<${address.toString()}|Open in Bakery>`;
  return body.length === 0 ? link : `${body}\n${link}`;
}

function confirmedTs(output: unknown, channelId: string): string | null {
  if (typeof output !== "object" || output === null) return null;
  const record = output as Record<string, unknown>;
  if (record.channelId !== channelId) return null;
  return typeof record.ts === "string" && record.ts.length > 0
    ? record.ts
    : null;
}

async function settleOutbound(
  database: PgDatabase,
  outboundId: string,
  row: ClaimedRow,
  settled:
    | Readonly<{ state: "delivered"; slackTs: string }>
    | Readonly<{ state: "failed"; code: string }>
    | Readonly<{ state: "pending"; code: string }>,
): Promise<void> {
  await withPgTransaction(database, async (transaction) => {
    const updated = await transaction.query<{ version: number }>(
      `update bakery.slack_outbound_messages
          set state = $3, failure_code = $4, slack_ts = $5,
              delivered_at = case when $3 = 'delivered' then now()
                                  else delivered_at end,
              next_attempt_at = now()
                + ($6::bigint * interval '1 millisecond'),
              updated_at = now(), version = version + 1
        where id = $1 and state = $2
        returning version`,
      [
        outboundId,
        SlackOutboundState.Sending,
        settled.state,
        settled.state === "delivered" ? null : settled.code,
        settled.state === "delivered" ? settled.slackTs : null,
        SLACK_OUTBOUND_RETRY_BASE_MS * 2 ** Math.max(0, row.attempts - 1),
      ],
    );
    const version = updated.rows[0]?.version;
    if (version === undefined || settled.state === "pending") return;
    await appendDomainEvent(transaction, {
      organizationId: row.organizationId,
      conversationId: row.conversationId,
      eventType: settled.state === "delivered"
        ? SLACK_COPY_DELIVERED_EVENT
        : SLACK_COPY_FAILED_EVENT,
      aggregateId: outboundId,
      aggregateVersion: version,
      payload: {
        resourceId: outboundId,
        resourceVersion: version,
        conversationId: row.conversationId,
        sourceId: row.sourceId,
        kind: row.kind,
      },
      traceId: crypto.randomUUID(),
    });
  });
}

async function giveUpOrRetry(
  database: PgDatabase,
  outboundId: string,
  row: ClaimedRow,
  code: string,
): Promise<SlackOutboundResult> {
  if (row.attempts >= SLACK_OUTBOUND_MAX_ATTEMPTS) {
    await settleOutbound(database, outboundId, row, { state: "failed", code });
    return { kind: "failed", code };
  }
  await settleOutbound(database, outboundId, row, { state: "pending", code });
  return { kind: "retrying", code };
}

async function closeProgress(
  options: SlackOutboundDependencies,
  outboundId: string,
  row: ClaimedRow,
  thread: ThreadRow,
  target: SlackDeliveryTarget,
): Promise<SlackOutboundResult> {
  const progress = (await options.database.query<
    { state: string; slackTs: string | null }
  >(
    `select state, slack_ts as "slackTs" from bakery.slack_outbound_messages
      where organization_id = $1 and kind = $2 and source_id = $3`,
    [row.organizationId, SlackOutboundKind.Progress, row.sourceId],
  )).rows[0];
  if (progress === undefined || progress.state === SlackOutboundState.Failed) {
    const code = SlackOutboundFailure.ProgressNotPosted;
    await settleOutbound(options.database, outboundId, row, {
      state: "failed",
      code,
    });
    return { kind: "failed", code };
  }
  if (
    progress.state !== SlackOutboundState.Delivered || progress.slackTs === null
  ) {
    return await giveUpOrRetry(
      options.database,
      outboundId,
      row,
      SlackOutboundFailure.ProgressPending,
    );
  }
  const sent = await createSlackSender(options)(
    target,
    MESSAGE_UPDATE,
    {
      channelId: thread.channelId,
      ts: progress.slackTs,
      text: escapeSlack(row.body.trim()).slice(0, SLACK_OUTBOUND_BODY_LIMIT),
      ...(row.blocks === null ? {} : { blocks: row.blocks }),
    },
    `slack-outbound:${outboundId}`,
  );
  if (sent.kind === "confirmed") {
    if (confirmedTs(sent.output, thread.channelId) !== progress.slackTs) {
      const code = SlackOutboundFailure.WrongAudience;
      await settleOutbound(options.database, outboundId, row, {
        state: "failed",
        code,
      });
      return { kind: "failed", code };
    }
    await settleOutbound(options.database, outboundId, row, {
      state: "delivered",
      slackTs: progress.slackTs,
    });
    return { kind: "delivered", slackTs: progress.slackTs };
  }
  return await giveUpOrRetry(
    options.database,
    outboundId,
    row,
    sent.kind === "failed" ? sent.code : SlackOutboundFailure.Uncertain,
  );
}

export async function processSlackOutbound(
  options: SlackOutboundDependencies,
  outboundId: string,
): Promise<SlackOutboundResult> {
  const row = await claimOutbound(options.database, outboundId);
  if (row === null) return { kind: "skipped" };
  if (row.attempts > SLACK_OUTBOUND_MAX_ATTEMPTS) {
    const code = SlackOutboundFailure.MaxAttempts;
    await settleOutbound(options.database, outboundId, row, {
      state: "failed",
      code,
    });
    return { kind: "failed", code };
  }
  const thread = await boundThread(options.database, row);
  if (thread === null) {
    const code = SlackOutboundFailure.BindingGone;
    await settleOutbound(options.database, outboundId, row, {
      state: "failed",
      code,
    });
    return { kind: "failed", code };
  }
  const target = await findSlackDeliveryTarget(
    options.database,
    row.organizationId,
    thread.teamId,
  );
  if (target === null) {
    return await giveUpOrRetry(
      options.database,
      outboundId,
      row,
      SlackOutboundFailure.SlackUnavailable,
    );
  }
  if (row.kind === SlackOutboundKind.ProgressClose) {
    return await closeProgress(options, outboundId, row, thread, target);
  }
  const sent = await createSlackSender(options)(
    target,
    MESSAGE_POST,
    {
      channelId: thread.channelId,
      threadTs: thread.threadTs,
      text: slackOutboundText(options.publicBaseUrl, {
        outboundId,
        organizationId: row.organizationId,
        body: row.body,
        taskId: thread.taskId,
      }),
      ...(row.blocks === null ? {} : { blocks: row.blocks }),
      marker: slackOutboundMarker(outboundId),
    },
    `slack-outbound:${outboundId}`,
  );
  if (sent.kind === "confirmed") {
    const slackTs = confirmedTs(sent.output, thread.channelId);
    if (slackTs === null) {
      const code = SlackOutboundFailure.WrongAudience;
      await settleOutbound(options.database, outboundId, row, {
        state: "failed",
        code,
      });
      return { kind: "failed", code };
    }
    await settleOutbound(options.database, outboundId, row, {
      state: "delivered",
      slackTs,
    });
    return { kind: "delivered", slackTs };
  }
  return await giveUpOrRetry(
    options.database,
    outboundId,
    row,
    sent.kind === "failed" ? sent.code : SlackOutboundFailure.Uncertain,
  );
}

export async function dueSlackOutbound(
  database: PgDatabase,
  limit = SLACK_OUTBOUND_RECOVERY_BATCH,
): Promise<string[]> {
  const due = await database.query<{ id: string }>(
    `select id from bakery.slack_outbound_messages
      where (state = $2 and next_attempt_at <= now())
         or (state = $3
          and updated_at <= now() - ($4::bigint * interval '1 millisecond'))
      order by next_attempt_at, id
      limit $1`,
    [
      limit,
      SlackOutboundState.Pending,
      SlackOutboundState.Sending,
      SLACK_OUTBOUND_SENDING_STALE_MS,
    ],
  );
  return due.rows.map((row) => row.id);
}

export function slackOutboundId(event: unknown): string | undefined {
  if (!event || typeof event !== "object") return undefined;
  const data = (event as { data?: unknown }).data;
  if (!data || typeof data !== "object") return undefined;
  const id = (data as { aggregateId?: unknown }).aggregateId;
  return typeof id === "string" && UUID.test(id) ? id : undefined;
}

export function createSlackOutboundWorkflow(
  options: SlackOutboundDependencies & Readonly<{ client: Inngest }>,
) {
  const { client, ...dependencies } = options;
  return client.createFunction(
    {
      id: SLACK_OUTBOUND_FUNCTION_ID,
      retries: 3,
      concurrency: [{ limit: 4 }],
      triggers: [{ event: SLACK_OUTBOUND_EVENT }],
    },
    async ({ event, step }) => {
      const outboundId = slackOutboundId(event);
      if (!outboundId) return { kind: "ignored" as const };
      return await step.run(
        `send-slack-outbound-${outboundId}`,
        () => processSlackOutbound(dependencies, outboundId),
      );
    },
  );
}

export function createSlackOutboundRecovery(
  options: Readonly<{ client: Inngest; database: PgDatabase }>,
) {
  return options.client.createFunction(
    {
      id: SLACK_OUTBOUND_RECOVERY_FUNCTION_ID,
      retries: 3,
      concurrency: [{ limit: 1 }],
      triggers: [{ cron: "* * * * *" }],
    },
    async ({ step }) => {
      const due = await step.run(
        "due-slack-outbound",
        () => dueSlackOutbound(options.database),
      );
      for (const outboundId of due) {
        await step.sendEvent(`rearm-slack-outbound-${outboundId}`, {
          name: SLACK_OUTBOUND_EVENT,
          data: { aggregateId: outboundId, payload: { outboundId } },
        });
      }
      return { rearmed: due.length };
    },
  );
}
