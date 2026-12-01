import { appendDomainEvent } from "@bakery/persistence/event-audit";
import type { PgTransactionClient } from "../../platform/database.ts";
import type { SlackBlock } from "../work/request-slack.ts";

export const SLACK_OUTBOUND_QUEUED_EVENT = "slack.outbound_queued";

export const SlackOutboundKind = Object.freeze(
  {
    Reply: "reply",
    Question: "question",
    Progress: "progress",
    ProgressClose: "progress_close",
  } as const,
);
export type SlackOutboundKind =
  (typeof SlackOutboundKind)[keyof typeof SlackOutboundKind];

export const SlackOutboundState = Object.freeze(
  {
    Pending: "pending",
    Sending: "sending",
    Delivered: "delivered",
    Failed: "failed",
  } as const,
);
export type SlackOutboundState =
  (typeof SlackOutboundState)[keyof typeof SlackOutboundState];

export type SlackOutboundItem = Readonly<{
  organizationId: string;
  conversationId: string;
  kind: SlackOutboundKind;
  sourceId: string;
  body: string;
  blocks?: readonly SlackBlock[];
}>;

export async function slackThreadBindingFor(
  transaction: PgTransactionClient,
  organizationId: string,
  conversationId: string,
): Promise<string | null> {
  const found = await transaction.query<{ id: string }>(
    `select binding.id from bakery.slack_thread_bindings binding
       join bakery.slack_installations installation
         on installation.organization_id = binding.organization_id
        and installation.id = binding.installation_id
        and installation.status = 'active'
      where binding.organization_id = $1 and binding.conversation_id = $2
      order by binding.created_at, binding.id
      limit 1`,
    [organizationId, conversationId],
  );
  return found.rows[0]?.id ?? null;
}

export async function queueSlackThreadCopy(
  transaction: PgTransactionClient,
  item: SlackOutboundItem,
): Promise<string | null> {
  const bindingId = await slackThreadBindingFor(
    transaction,
    item.organizationId,
    item.conversationId,
  );
  if (bindingId === null) return null;
  const outboundId = crypto.randomUUID();
  const inserted = await transaction.query(
    `insert into bakery.slack_outbound_messages (
       id, organization_id, binding_id, conversation_id, kind, source_id,
       body, blocks, state)
     values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
     on conflict (organization_id, kind, source_id) do nothing`,
    [
      outboundId,
      item.organizationId,
      bindingId,
      item.conversationId,
      item.kind,
      item.sourceId,
      item.body,
      item.blocks === undefined ? null : JSON.stringify(item.blocks),
      SlackOutboundState.Pending,
    ],
  );
  if (inserted.rowCount !== 1) return null;
  await appendDomainEvent(transaction, {
    organizationId: item.organizationId,
    conversationId: item.conversationId,
    eventType: SLACK_OUTBOUND_QUEUED_EVENT,
    aggregateId: outboundId,
    aggregateVersion: 1,
    payload: { outboundId },
    traceId: crypto.randomUUID(),
    outboxDeliveryKey: `slack-outbound:${outboundId}`,
  });
  return outboundId;
}

export const SLACK_PROGRESS_CLOSED_TEXT = Object.freeze(
  {
    completed: "Done. This work has finished.",
    failed:
      "This work stopped with a problem. Open Bakery to see what happened.",
    canceled: "Stopped. This work was stopped before it finished.",
  } as const,
);

export async function queueSlackProgressClose(
  transaction: PgTransactionClient,
  facts: Readonly<{
    organizationId: string;
    conversationId: string;
    turnId: string;
    status: keyof typeof SLACK_PROGRESS_CLOSED_TEXT;
  }>,
): Promise<string | null> {
  const progress = await transaction.query(
    `select 1 from bakery.slack_outbound_messages
      where organization_id = $1 and kind = $2 and source_id = $3`,
    [facts.organizationId, SlackOutboundKind.Progress, facts.turnId],
  );
  if (progress.rows.length === 0) return null;
  const text = SLACK_PROGRESS_CLOSED_TEXT[facts.status];
  return await queueSlackThreadCopy(transaction, {
    organizationId: facts.organizationId,
    conversationId: facts.conversationId,
    kind: SlackOutboundKind.ProgressClose,
    sourceId: facts.turnId,
    body: text,
    blocks: [{ type: "section", text: { type: "mrkdwn", text } }],
  });
}
