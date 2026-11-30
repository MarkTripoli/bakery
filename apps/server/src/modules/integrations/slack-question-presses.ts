import type { ActionContext } from "@bakery/contracts/action-registry";
import {
  organizationId as toOrganizationId,
  principalId as toPrincipalId,
} from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import {
  type PgDatabase,
  type PgTransactionClient,
  withPgTransaction,
} from "../../platform/database.ts";
import { resolveOrganizationActor } from "../auth/adapters/authority-postgres.ts";
import { effectivePermissions } from "../auth/application/authorize.ts";
import { mayActOnQuestion } from "../auth/application/run-grants.ts";
import { cancelConversationTurn } from "../conversation/conversations.ts";
import { answerQuestion } from "../conversation/questions.ts";
import { internalContext } from "../workflows/automations/start.ts";
import {
  type RequestSlackDependencies,
  sendRequestSlackEphemeral,
} from "../work/request-slack.ts";
import {
  slackLinkAccountReply,
  type SlackPress,
  type SlackPressReply,
} from "../work/request-slack-press.ts";
import { findSlackIdentityLink } from "./slack-identity-links.ts";
import {
  decodeSlackQuestionButton,
  type SlackQuestionAnswerPress,
  type SlackQuestionButtonAction,
  type SlackTurnStopPress,
} from "./slack-question-buttons.ts";

export const SLACK_QUESTION_NOT_LINKED =
  "Nothing was answered. Your Slack account is not linked to a Bakery account, so Bakery cannot tell who is answering. Link your account, then press the button again.";
export const SLACK_QUESTION_NOT_YOURS =
  "Nothing changed. This button is for someone else, so Bakery did not record your press.";
export const SLACK_QUESTION_EXPIRED =
  "Nothing was answered. This question expired before you answered it.";
export const SLACK_QUESTION_CLOSED =
  "Nothing was answered. This question was closed before you answered it.";
export const SLACK_QUESTION_STALE =
  "Nothing changed. This question changed after the buttons were sent. Open the latest message and answer there.";
export const SLACK_TURN_STALE =
  "Nothing changed. The work changed after the Stop button was sent. Open the latest message and stop it there.";
export const SLACK_TURN_ALREADY_STOPPED =
  "Nothing changed. This work has already finished or is already stopping.";
export const SLACK_TURN_STOPPED = "Stopped. Bakery is stopping this work now.";
export const SLACK_QUESTION_NOT_RECORDED =
  "Your press was not recorded. Try again.";
const TURN_STOP_PERMISSION = "conversationTurn:write";
const TURN_STOP_OPERATION = "conversationTurns.cancel";
const FINISHED_TURN = new Set([
  "completed",
  "failed",
  "canceled",
  "cancel_requested",
]);

export type SlackQuestionPressOutcome =
  | Readonly<{ kind: "answered"; label: string }>
  | Readonly<{ kind: "already_answered"; name: string }>
  | Readonly<{ kind: "expired" }>
  | Readonly<{ kind: "closed" }>
  | Readonly<{ kind: "stale" }>
  | Readonly<{ kind: "stopped" }>
  | Readonly<{ kind: "already_stopped" }>
  | Readonly<{ kind: "turn_stale" }>
  | Readonly<{ kind: "not_yours" }>
  | Readonly<{ kind: "not_linked" }>
  | Readonly<{ kind: "not_recorded" }>;

type Actor = Awaited<ReturnType<typeof resolveOrganizationActor>>;

type QuestionFacts = {
  id: string;
  kind: string;
  status: string;
  version: number;
  options: { id: string; label: string }[] | null;
  audience: { type: string; principalIds?: string[] };
  answered_by_name: string | null;
};

type TurnFacts = { id: string; status: string; version: number };

const trace = () => ({
  requestId: crypto.randomUUID(),
  traceId: crypto.randomUUID(),
});

async function linkedHuman(
  transaction: PgTransactionClient,
  organizationId: string,
  press: SlackPress,
): Promise<
  Readonly<{ actor: Actor; principalId: string }> | "not_linked" | "not_yours"
> {
  const link = await findSlackIdentityLink(transaction, {
    organizationId,
    appId: press.appId,
    teamId: press.teamId,
    userId: press.userId,
  });
  if (link === undefined || link.state !== "active" || !link.memberCurrent) {
    return "not_linked";
  }
  let actor: Actor;
  try {
    actor = await resolveOrganizationActor(
      transaction,
      toPrincipalId(link.principalId),
      toOrganizationId(organizationId),
    );
  } catch (error) {
    if (error instanceof StandardError) return "not_yours";
    throw error;
  }
  if (actor.subject.principalType !== "human") return "not_yours";
  return { actor, principalId: link.principalId };
}

async function loadQuestion(
  transaction: PgTransactionClient,
  organizationId: string,
  questionId: string,
): Promise<QuestionFacts | undefined> {
  const found = await transaction.query<QuestionFacts>(
    `select q.id, q.kind, q.version, q.options, q.audience,
            case when q.status = 'open' and q.expires_at is not null
                      and q.expires_at <= now() then 'expired'
                 else q.status end as status,
            answerer.display_name as answered_by_name
       from bakery.questions q
       left join bakery.principals answerer on answerer.id = q.answered_by
      where q.organization_id = $1 and q.id = $2`,
    [organizationId, questionId],
  );
  return found.rows[0];
}

function settledQuestion(
  question: QuestionFacts,
): SlackQuestionPressOutcome | undefined {
  switch (question.status) {
    case "open":
      return undefined;
    case "answered":
      return {
        kind: "already_answered",
        name: question.answered_by_name ?? "Someone",
      };
    case "expired":
      return { kind: "expired" };
    default:
      return { kind: "closed" };
  }
}

async function answerPress(
  transaction: PgTransactionClient,
  organizationId: string,
  press: SlackPress,
  button: SlackQuestionAnswerPress,
): Promise<SlackQuestionPressOutcome> {
  const human = await linkedHuman(transaction, organizationId, press);
  if (typeof human === "string") return { kind: human };
  const question = await loadQuestion(
    transaction,
    organizationId,
    button.questionId,
  );
  if (
    question === undefined || question.kind !== "question" ||
    !(await mayActOnQuestion(
      transaction,
      organizationId,
      human.principalId,
      question,
      "answer",
    ))
  ) return { kind: "not_yours" };
  const settled = settledQuestion(question);
  if (settled !== undefined) return settled;
  const option = question.options?.[button.optionIndex];
  if (question.version !== button.version || option === undefined) {
    return { kind: "stale" };
  }
  await answerQuestion(
    internalContext(transaction, human.actor, trace(), { id: question.id }),
    { answer: { optionId: option.id } },
  );
  return { kind: "answered", label: option.label };
}

async function stopPress(
  transaction: PgTransactionClient,
  organizationId: string,
  press: SlackPress,
  button: SlackTurnStopPress,
): Promise<SlackQuestionPressOutcome> {
  const human = await linkedHuman(transaction, organizationId, press);
  if (typeof human === "string") return { kind: human };
  const found = await transaction.query<TurnFacts>(
    `select id, status, version from bakery.conversation_turns
      where organization_id = $1 and id = $2`,
    [organizationId, button.turnId],
  );
  const turn = found.rows[0];
  if (
    turn === undefined ||
    !effectivePermissions(human.actor).includes(TURN_STOP_PERMISSION)
  ) return { kind: "not_yours" };
  if (FINISHED_TURN.has(turn.status)) return { kind: "already_stopped" };
  if (turn.version !== button.version) return { kind: "turn_stale" };
  const context: ActionContext = {
    ...internalContext(transaction, human.actor, trace(), { id: turn.id }),
    commandMetadata: {
      operation: TURN_STOP_OPERATION,
      idempotencyKey:
        `slack-stop:${press.appId}:${press.teamId}:${press.userId}:${press.actionTs}`,
      target: turn.id,
      expectedVersion: button.version,
    },
  } as ActionContext;
  await cancelConversationTurn(context);
  return { kind: "stopped" };
}

async function recheckAnswer(
  database: PgDatabase,
  organizationId: string,
  button: SlackQuestionAnswerPress,
): Promise<SlackQuestionPressOutcome> {
  const question = await withPgTransaction(
    database,
    (transaction) =>
      loadQuestion(transaction, organizationId, button.questionId),
  );
  if (question === undefined) return { kind: "not_recorded" };
  return settledQuestion(question) ??
    (question.version === button.version
      ? { kind: "not_recorded" }
      : { kind: "stale" });
}

async function recheckStop(
  database: PgDatabase,
  organizationId: string,
  button: SlackTurnStopPress,
): Promise<SlackQuestionPressOutcome> {
  const found = await database.query<TurnFacts>(
    `select id, status, version from bakery.conversation_turns
      where organization_id = $1 and id = $2`,
    [organizationId, button.turnId],
  );
  const turn = found.rows[0];
  if (turn === undefined) return { kind: "not_recorded" };
  if (FINISHED_TURN.has(turn.status)) return { kind: "already_stopped" };
  return turn.version === button.version
    ? { kind: "not_recorded" }
    : { kind: "turn_stale" };
}

export async function decideSlackQuestionPress(
  database: PgDatabase,
  organizationId: string,
  press: SlackPress & Readonly<{ decision: SlackQuestionButtonAction }>,
): Promise<SlackQuestionPressOutcome> {
  const button = decodeSlackQuestionButton(press.decision, press.requestId);
  if (button === null) return { kind: "not_yours" };
  try {
    return await withPgTransaction(
      database,
      (transaction) =>
        button.kind === "answer"
          ? answerPress(transaction, organizationId, press, button)
          : stopPress(transaction, organizationId, press, button),
    );
  } catch (error) {
    if (!(error instanceof StandardError)) return { kind: "not_recorded" };
    if (error.code === "RESOURCE_NOT_FOUND") return { kind: "not_yours" };
    if (
      error.code !== "STATE_CONFLICT" && error.code !== "PRECONDITION_FAILED"
    ) return { kind: "not_recorded" };
    return button.kind === "answer"
      ? await recheckAnswer(database, organizationId, button)
      : await recheckStop(database, organizationId, button);
  }
}

function escapeSlack(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(
    ">",
    "&gt;",
  );
}

export function slackQuestionAnswered(label: string): string {
  return `Answered: ${
    escapeSlack(label)
  }. Bakery recorded your answer under your name.`;
}

export function slackQuestionAlreadyAnswered(name: string): string {
  return `Nothing changed. ${escapeSlack(name)} already answered this.`;
}

export function slackQuestionPressReply(
  publicBaseUrl: string,
  organizationId: string,
  outcome: SlackQuestionPressOutcome,
): SlackPressReply {
  switch (outcome.kind) {
    case "answered":
      return { text: slackQuestionAnswered(outcome.label) };
    case "already_answered":
      return { text: slackQuestionAlreadyAnswered(outcome.name) };
    case "expired":
      return { text: SLACK_QUESTION_EXPIRED };
    case "closed":
      return { text: SLACK_QUESTION_CLOSED };
    case "stale":
      return { text: SLACK_QUESTION_STALE };
    case "stopped":
      return { text: SLACK_TURN_STOPPED };
    case "already_stopped":
      return { text: SLACK_TURN_ALREADY_STOPPED };
    case "turn_stale":
      return { text: SLACK_TURN_STALE };
    case "not_yours":
      return { text: SLACK_QUESTION_NOT_YOURS };
    case "not_recorded":
      return { text: SLACK_QUESTION_NOT_RECORDED };
    case "not_linked":
      return slackLinkAccountReply(
        publicBaseUrl,
        organizationId,
        SLACK_QUESTION_NOT_LINKED,
      );
  }
}

export async function answerSlackQuestionPress(
  options: RequestSlackDependencies & { database: PgDatabase },
  organizationId: string,
  press: SlackPress,
  outcome: SlackQuestionPressOutcome,
): Promise<"shown" | "not_shown"> {
  const reply = slackQuestionPressReply(
    options.publicBaseUrl,
    organizationId,
    outcome,
  );
  return await sendRequestSlackEphemeral(options, {
    organizationId,
    teamId: press.teamId,
    channelId: press.channelId,
    userId: press.userId,
    text: reply.text,
    ...(reply.blocks === undefined ? {} : { blocks: reply.blocks }),
    idempotencyKey:
      `slack-press:${press.appId}:${press.teamId}:${press.userId}:${press.actionTs}`,
  });
}
