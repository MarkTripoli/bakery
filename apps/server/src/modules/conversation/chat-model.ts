import { unprocessable } from "@bakery/contracts/http";
import type { PgTransactionClient } from "@bakery/persistence";
import { chatModelRoutable } from "../work/task-models.ts";

export const MODEL_NOT_ROUTABLE = "model_not_routable";
export const MODEL_NEEDS_AGENT_REQUEST = "model_needs_agent_request";

type ConversationTask = Readonly<{ id: string; chatModel: string | null }>;

async function conversationTask(
  transaction: PgTransactionClient,
  organizationId: string,
  conversationId: string,
): Promise<ConversationTask | null> {
  const found = await transaction.query<
    { id: string; chat_model: string | null }
  >(
    `select id, chat_model from bakery.tasks
      where organization_id = $1 and conversation_id = $2
      order by created_at asc, id asc
      limit 1`,
    [organizationId, conversationId],
  );
  const row = found.rows[0];
  return row === undefined ? null : { id: row.id, chatModel: row.chat_model };
}

export function assertModelNeedsAgentRequest(
  model: string | undefined,
  intent: string,
): void {
  if (model !== undefined && intent !== "agent_request") {
    throw unprocessable(["model"], MODEL_NEEDS_AGENT_REQUEST);
  }
}

async function latestConversationTurnModel(
  transaction: PgTransactionClient,
  organizationId: string,
  conversationId: string,
): Promise<string | null> {
  const found = await transaction.query<{ model: string }>(
    `select model from bakery.conversation_turns
      where organization_id = $1 and conversation_id = $2
        and model is not null
      order by created_at desc, id desc
      limit 1`,
    [organizationId, conversationId],
  );
  return found.rows[0]?.model ?? null;
}

async function routableStickyModel(
  transaction: PgTransactionClient,
  facts: Readonly<{ organizationId: string; conversationId: string }>,
  task: ConversationTask | null,
): Promise<string | null> {
  const sticky = task === null
    ? await latestConversationTurnModel(
      transaction,
      facts.organizationId,
      facts.conversationId,
    )
    : task.chatModel;
  if (sticky === null) return null;
  const routable = await chatModelRoutable(
    transaction,
    facts.organizationId,
    sticky,
  );
  return routable ? sticky : null;
}

export async function chooseTurnModel(
  transaction: PgTransactionClient,
  facts: Readonly<{
    organizationId: string;
    conversationId: string;
    requested: string | undefined;
  }>,
): Promise<string | null> {
  const task = await conversationTask(
    transaction,
    facts.organizationId,
    facts.conversationId,
  );
  if (facts.requested === undefined) {
    return await routableStickyModel(transaction, facts, task);
  }
  if (
    !await chatModelRoutable(transaction, facts.organizationId, facts.requested)
  ) throw unprocessable(["model"], MODEL_NOT_ROUTABLE);
  if (task !== null && task.chatModel !== facts.requested) {
    await transaction.query(
      `update bakery.tasks set chat_model = $3
        where organization_id = $1 and id = $2`,
      [facts.organizationId, task.id, facts.requested],
    );
  }
  return facts.requested;
}

export async function replaysSameModel(
  transaction: PgTransactionClient,
  organizationId: string,
  triggerMessageId: string,
  requested: string | undefined,
): Promise<boolean> {
  if (requested === undefined) return true;
  const admitted = await admittedTurnModel(
    transaction,
    organizationId,
    triggerMessageId,
  );
  return admitted === requested;
}

async function admittedTurnModel(
  transaction: PgTransactionClient,
  organizationId: string,
  triggerMessageId: string,
): Promise<string | null> {
  const found = await transaction.query<{ model: string | null }>(
    `select model from bakery.conversation_turns
      where organization_id = $1 and trigger_message_id = $2
        and retry_of_turn_id is null
      order by created_at asc, id asc
      limit 1`,
    [organizationId, triggerMessageId],
  );
  return found.rows[0]?.model ?? null;
}
