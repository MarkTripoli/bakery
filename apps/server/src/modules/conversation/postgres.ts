import {
  captureCommentContext,
  sameCommentReferences,
} from "../knowledge/comments/context.ts";
import type { z } from "zod";
import type { ActionContext } from "@bakery/contracts/action-registry";
import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import {
  appendAudit,
  appendDomainEvent,
  type PgTransactionClient,
} from "@bakery/persistence";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import {
  ANSWERER_FALLBACK_INTENT,
  answererFallbackNotice,
  type AnsweringPick,
  canAnswerLiveTurn,
  pickAnsweringAgent,
} from "./coordinator-harness.ts";
import { allocateConversationFeedSequence } from "./feed-sequence.ts";
import {
  assertModelNeedsAgentRequest,
  chooseTurnModel,
  replaysSameModel,
} from "./chat-model.ts";
import type { AuthorizedActionContext } from "../auth/application/authority.ts";
import {
  commitMessageMentions,
  resolveMentions,
  sameMentions,
  storedMessageMentions,
} from "./mentions.ts";

export const MAX_MESSAGE_BODY_BYTES = 32 * 1024;
const MAX_QUEUED_TURNS = 50;

export function assertMessageBodySize(body: string): void {
  if (new TextEncoder().encode(body).byteLength <= MAX_MESSAGE_BODY_BYTES) {
    return;
  }
  throw new StandardError({
    code: "BODY_TOO_LARGE",
    params: { limit: MAX_MESSAGE_BODY_BYTES },
  });
}

export async function appendMessageCreateAudit(
  transaction: PgTransactionClient,
  facts: {
    readonly organizationId: string;
    readonly principalId: string;
    readonly conversationId: string;
    readonly messageId: string;
    readonly requestId: string;
    readonly traceId: string;
    readonly intent: string;
    readonly sequence: string;
    readonly mentioned?: readonly string[];
    readonly granted?: readonly string[];
  },
): Promise<void> {
  await appendAudit(transaction, {
    organizationId: facts.organizationId,
    principalId: facts.principalId,
    operation: "messages.create",
    resourceType: "message",
    resourceId: facts.messageId,
    requestId: facts.requestId,
    traceId: facts.traceId,
    details: {
      conversationId: facts.conversationId,
      intent: facts.intent,
      sequence: facts.sequence,
      mentioned: facts.mentioned ?? [],
      granted: facts.granted ?? [],
    },
  });
}

export type ConversationScope = {
  id: string;
  applicationId: string | null;
  repositoryId: string | null;
  sideChat: boolean;
};

export type MessageRow = {
  id: string;
  conversation_id: string;
  author_id: string | null;
  agent_session_id: string | null;
  message_type: string;
  body: string;
  client_message_id: string;
  reply_to_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  version: number;
  sequence: string;
  intent: string;
  comment_context: unknown | null;
  reasoning: string | null;
  reasoning_duration_ms: number | null;
};

type MessageCreateInput = z.infer<typeof contractSchemas.MessageCreate>;

function notFound(): never {
  throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
}

function stateConflict(reason: string): never {
  throw new StandardError({ code: "STATE_CONFLICT", params: { reason } });
}

function toIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

export function toMessage(row: MessageRow) {
  return contractSchemas.Message.parse({
    id: row.id,
    conversationId: row.conversation_id,
    authorId: row.author_id,
    agentSessionId: row.agent_session_id,
    messageType: row.message_type,
    body: row.body,
    clientMessageId: row.client_message_id,
    replyToId: row.reply_to_id,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    version: row.version,
    sequence: row.sequence,
    intent: row.intent,
    commentContext: row.comment_context,
    reasoning: row.reasoning,
    reasoningDurationMs: row.reasoning_duration_ms,
  });
}

/**
 * True while the conversation has room for one more queued coordinator turn.
 * Callers hold the conversation row lock, so the count cannot move under them.
 */
export async function hasQueuedTurnCapacity(
  transaction: PgTransactionClient,
  organizationId: string,
  conversationId: string,
): Promise<boolean> {
  const queued = await transaction.query<{ count: number }>(
    `select count(*)::int as count
       from bakery.conversation_turns
      where organization_id = $1 and conversation_id = $2
        and status = 'queued'`,
    [organizationId, conversationId],
  );
  return (queued.rows[0]?.count ?? 0) < MAX_QUEUED_TURNS;
}

export async function lockConversationScope(
  transaction: PgTransactionClient,
  organizationId: string,
  conversationId: string,
  lock: "share" | "update",
  viewerId: string | null,
): Promise<ConversationScope> {
  const observed = await transaction.query<{
    id: string;
    application_id: string | null;
    repository_id: string | null;
    archived_at: Date | string | null;
    side_principal_id: string | null;
  }>(
    `select id, application_id, repository_id, archived_at, side_principal_id
       from bakery.conversations
      where organization_id = $1 and id = $2`,
    [organizationId, conversationId],
  );
  const candidate = observed.rows[0];
  if (!candidate) notFound();
  if (
    candidate.side_principal_id !== null && viewerId !== null &&
    candidate.side_principal_id !== viewerId
  ) notFound();
  if (candidate.archived_at !== null) stateConflict("conversation_archived");
  if (candidate.repository_id !== null && candidate.application_id === null) {
    notFound();
  }

  if (candidate.application_id !== null) {
    const application = await transaction.query(
      `select id
         from bakery.applications
        where organization_id = $1 and id = $2 and archived_at is null
        for share`,
      [organizationId, candidate.application_id],
    );
    if (application.rows.length !== 1) notFound();
  }
  if (candidate.repository_id !== null) {
    const repository = await transaction.query(
      `select id
         from bakery.repositories
        where organization_id = $1 and application_id = $2 and id = $3
          and archived_at is null
        for share`,
      [organizationId, candidate.application_id, candidate.repository_id],
    );
    if (repository.rows.length !== 1) notFound();
  }

  const locked = await transaction.query<{
    id: string;
    application_id: string | null;
    repository_id: string | null;
    archived_at: Date | string | null;
  }>(
    `select id, application_id, repository_id, archived_at
       from bakery.conversations
      where organization_id = $1 and id = $2
      ${lock === "update" ? "for update" : "for share"}`,
    [organizationId, conversationId],
  );
  const current = locked.rows[0];
  if (
    !current || current.application_id !== candidate.application_id ||
    current.repository_id !== candidate.repository_id
  ) notFound();
  if (current.archived_at !== null) stateConflict("conversation_archived");
  const sideChat = candidate.side_principal_id !== null;
  return {
    id: current.id,
    applicationId: sideChat ? null : current.application_id,
    repositoryId: sideChat ? null : current.repository_id,
    sideChat,
  };
}

export const COORDINATOR_AGENT_SLUG = "coordinator";
export type AnsweringAgent = AnsweringPick;

export async function resolveAnsweringAgent(
  transaction: PgTransactionClient,
  organizationId: string,
  excludedAgentIds: readonly string[] = [],
): Promise<AnsweringAgent | null> {
  const result = await transaction.query<{
    agent_id: string;
    name: string;
    active_version_id: string;
    harness: string | null;
    preferred: boolean;
  }>(
    `select definition.id as agent_id, definition.name,
            definition.active_version_id,
            version.config ->> 'harness' as harness,
            (defaults.answering_agent_id = definition.id
              or definition.slug = $2
              or defaults.writer_agent_id = definition.id) is true
              as preferred
       from bakery.agent_definitions definition
       join bakery.agent_versions version
         on version.organization_id = definition.organization_id
        and version.id = definition.active_version_id
       left join bakery.organization_agent_defaults defaults
         on defaults.organization_id = definition.organization_id
      where definition.organization_id = $1 and definition.enabled
      order by case
          when defaults.answering_agent_id = definition.id then 0
          when definition.slug = $2 then 1
          when defaults.writer_agent_id = definition.id then 2
          else 3
        end, definition.created_at asc, definition.id asc`,
    [organizationId, COORDINATOR_AGENT_SLUG],
  );
  return pickAnsweringAgent(
    result.rows.map((row) => ({
      agentId: row.agent_id,
      versionId: row.active_version_id,
      name: row.name,
      answers: row.harness === null || canAnswerLiveTurn(row.harness),
      preferred: row.preferred,
    })),
    excludedAgentIds,
  );
}

export async function resolveCoordinatorAgentVersion(
  transaction: PgTransactionClient,
  organizationId: string,
): Promise<string | null> {
  return (await resolveAnsweringAgent(transaction, organizationId))
    ?.versionId ?? null;
}

export async function postAnswererNotice(
  transaction: PgTransactionClient,
  facts: Readonly<{
    organizationId: string;
    conversationId: string;
    applicationId: string | null;
    repositoryId: string | null;
    turnId: string;
    insteadOf: string;
    answeredBy: string;
    traceId: string;
  }>,
): Promise<void> {
  const { organizationId, conversationId } = facts;
  const sequence = await allocateConversationFeedSequence(
    transaction,
    organizationId,
    conversationId,
  );
  const inserted = await transaction.query<{ id: string }>(
    `insert into bakery.messages (
       organization_id, conversation_id, author_id, message_type, body,
       client_message_id, sequence, intent
     ) values ($1, $2, null, 'system', $3, $4, $5, $6)
     returning id`,
    [
      organizationId,
      conversationId,
      answererFallbackNotice(facts.insteadOf, facts.answeredBy),
      `turn:${facts.turnId}:answerer`,
      sequence,
      ANSWERER_FALLBACK_INTENT,
    ],
  );
  const messageId = inserted.rows[0]?.id;
  if (!messageId) throw new Error("MESSAGE_INSERT_FAILED");
  await appendDomainEvent(transaction, {
    organizationId,
    applicationId: facts.applicationId,
    repositoryId: facts.repositoryId,
    conversationId,
    eventType: "conversation.message_created",
    aggregateId: messageId,
    aggregateVersion: 1,
    payload: {
      resourceId: messageId,
      resourceVersion: 1,
      conversationId,
      messageSequence: sequence,
      intent: ANSWERER_FALLBACK_INTENT,
    },
    traceId: facts.traceId,
  });
}

export async function admitAnsweredTurn(
  transaction: PgTransactionClient,
  facts: Omit<Parameters<typeof admitQueuedTurn>[1], "agentVersionId">,
): Promise<string> {
  const answerer = await resolveAnsweringAgent(
    transaction,
    facts.organizationId,
  );
  const turnId = await admitQueuedTurn(transaction, {
    ...facts,
    agentVersionId: answerer?.versionId ?? null,
  });
  if (answerer?.insteadOf != null) {
    await postAnswererNotice(transaction, {
      organizationId: facts.organizationId,
      conversationId: facts.scope.id,
      applicationId: facts.scope.applicationId,
      repositoryId: facts.scope.repositoryId,
      turnId,
      insteadOf: answerer.insteadOf,
      answeredBy: answerer.name,
      traceId: facts.traceId,
    });
  }
  return turnId;
}

export async function admitQueuedTurn(
  transaction: PgTransactionClient,
  facts: {
    organizationId: string;
    scope: ConversationScope;
    triggerMessageId: string;
    contextThroughSequence: string;
    agentVersionId: string | null;
    model: string | null;
    retryOfTurnId: string | null;
    traceId: string;
  },
): Promise<string> {
  const { organizationId, scope } = facts;
  const conversationId = scope.id;
  const turn = await transaction.query<{ id: string }>(
    `insert into bakery.conversation_turns (
       organization_id, conversation_id, trigger_message_id, status,
       context_through_sequence, agent_version_id, retry_of_turn_id, model
     ) values ($1, $2, $3, 'queued', $4, $5, $6, $7)
     returning id`,
    [
      organizationId,
      conversationId,
      facts.triggerMessageId,
      facts.contextThroughSequence,
      facts.agentVersionId,
      facts.retryOfTurnId,
      facts.model,
    ],
  );
  const turnId = turn.rows[0]?.id;
  if (!turnId) throw new Error("CONVERSATION_TURN_INSERT_FAILED");
  await appendDomainEvent(transaction, {
    organizationId,
    applicationId: scope.applicationId,
    repositoryId: scope.repositoryId,
    conversationId,
    eventType: "conversation.turn_changed",
    aggregateId: turnId,
    aggregateVersion: 1,
    payload: {
      resourceId: turnId,
      resourceVersion: 1,
      conversationId,
      triggerMessageId: facts.triggerMessageId,
      status: "queued",
    },
    traceId: facts.traceId,
    outboxDeliveryKey:
      `conversation:${conversationId}:turn:${turnId}:version:1`,
  });
  return turnId;
}

function sameCanonicalInput(
  row: MessageRow,
  input: MessageCreateInput,
): boolean {
  return row.body === input.body && row.intent === input.intent &&
    row.reply_to_id === (input.replyToId ?? null) &&
    row.message_type === "user" && row.agent_session_id === null &&
    sameCommentReferences(row.comment_context, input.commentRefs ?? []);
}

export async function createMessage(
  context: ActionContext,
  rawInput: unknown,
) {
  const { transaction, organizationId, principalId } = requireWorkTransaction(
    context,
  );
  const conversationId = context.params.id;
  if (!conversationId) notFound();
  const input = rawInput as MessageCreateInput;
  const scope = await lockConversationScope(
    transaction,
    organizationId,
    conversationId,
    "update",
    principalId,
  );

  assertMessageBodySize(input.body);
  if (
    scope.sideChat && (input.intent !== "agent_request" ||
      (input.mentions?.length ?? 0) > 0 || (input.commentRefs?.length ?? 0) > 0)
  ) throw new StandardError({ code: "UNPROCESSABLE" });

  const replay = await transaction.query<MessageRow>(
    `select id, conversation_id, author_id, agent_session_id, message_type,
            body, client_message_id, reply_to_id, created_at, updated_at,
            version, sequence::text, intent, comment_context, reasoning,
            reasoning_duration_ms
       from bakery.messages
      where organization_id = $1 and conversation_id = $2
        and author_id = $3 and client_message_id = $4`,
    [organizationId, conversationId, principalId, input.clientMessageId],
  );
  const existing = replay.rows[0];
  if (existing) {
    if (
      !sameCanonicalInput(existing, input) ||
      !sameMentions(
        await storedMessageMentions(transaction, organizationId, existing.id),
        input.mentions,
      ) ||
      !await replaysSameModel(
        transaction,
        organizationId,
        existing.id,
        input.model,
      )
    ) {
      throw new StandardError({ code: "IDEMPOTENCY_PAYLOAD_MISMATCH" });
    }
    return toMessage(existing);
  }

  // Someone here only through a mention grant may read and reply; asking the
  // agent to act is execution, which a grant never carries.
  const authority = (context as Partial<AuthorizedActionContext>).authority;
  if (
    authority && "conversationGrant" in authority &&
    authority.conversationGrant !== undefined &&
    input.intent !== "discussion"
  ) {
    throw new StandardError({ code: "AUTH_FORBIDDEN" });
  }

  if (
    (input.commentRefs?.length ?? 0) > 0 && input.intent !== "agent_request"
  ) {
    throw new StandardError({ code: "UNPROCESSABLE" });
  }
  assertModelNeedsAgentRequest(input.model, input.intent);
  const commentContext = await captureCommentContext(
    context,
    input.commentRefs ?? [],
  );

  if (input.replyToId !== undefined) {
    const reply = await transaction.query(
      `select 1 from bakery.messages
        where organization_id = $1 and conversation_id = $2 and id = $3`,
      [organizationId, conversationId, input.replyToId],
    );
    if (reply.rows.length !== 1) notFound();
  }

  if (
    input.intent === "agent_request" &&
    !await hasQueuedTurnCapacity(transaction, organizationId, conversationId)
  ) stateConflict("conversation_queue_full");

  // Every mention is checked against current state before anything is
  // written; one refusal rejects the whole send with the draft intact.
  const mentions = await resolveMentions(context, transaction, {
    kind: "conversation",
    conversationId,
  }, input.mentions);

  const turnModel = input.intent === "agent_request"
    ? await chooseTurnModel(transaction, {
      organizationId,
      conversationId,
      requested: input.model,
    })
    : null;

  const sequence = await allocateConversationFeedSequence(
    transaction,
    organizationId,
    conversationId,
  );

  const inserted = await transaction.query<MessageRow>(
    `insert into bakery.messages (
       organization_id, conversation_id, author_id, message_type, body,
       client_message_id, reply_to_id, sequence, intent, comment_context
     ) values ($1, $2, $3, 'user', $4, $5, $6, $7, $8, $9)
     returning id, conversation_id, author_id, agent_session_id, message_type,
       body, client_message_id, reply_to_id, created_at, updated_at, version,
       sequence::text, intent, comment_context, reasoning, reasoning_duration_ms`,
    [
      organizationId,
      conversationId,
      principalId,
      input.body,
      input.clientMessageId,
      input.replyToId ?? null,
      sequence,
      input.intent,
      commentContext,
    ],
  );
  const message = inserted.rows[0];
  if (!message) throw new Error("MESSAGE_INSERT_FAILED");

  const messageEventId = await appendDomainEvent(transaction, {
    organizationId,
    applicationId: scope.applicationId,
    repositoryId: scope.repositoryId,
    conversationId,
    eventType: "conversation.message_created",
    aggregateId: message.id,
    aggregateVersion: 1,
    payload: {
      resourceId: message.id,
      resourceVersion: 1,
      conversationId,
      messageSequence: sequence,
      intent: input.intent,
    },
    traceId: context.traceId,
  });

  await commitMessageMentions(context, transaction, {
    organizationId,
    conversationId,
    applicationId: scope.applicationId,
    repositoryId: scope.repositoryId,
    messageId: message.id,
    messageSequence: sequence,
    sourceEventId: messageEventId,
    resolved: mentions,
  });

  if (input.intent === "agent_request") {
    await admitAnsweredTurn(transaction, {
      organizationId,
      scope,
      triggerMessageId: message.id,
      contextThroughSequence: sequence,
      model: turnModel,
      retryOfTurnId: null,
      traceId: context.traceId,
    });
  }

  await appendMessageCreateAudit(transaction, {
    organizationId,
    principalId,
    conversationId,
    messageId: message.id,
    requestId: context.requestId,
    traceId: context.traceId,
    intent: input.intent,
    sequence,
    mentioned: mentions.people.map((person) => person.principalId),
    granted: mentions.toGrant,
  });
  return toMessage(message);
}
