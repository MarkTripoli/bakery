import type {
  ConversationTurnResponse,
  MessageResponse,
} from "../../api/client.ts";

export const NO_ANSWERING_AGENT = "coordinator_unconfigured";
export const ANSWERER_FALLBACK_INTENT = "agent_output";

export type SideChatRow =
  | Readonly<{ kind: "question"; id: string; message: MessageResponse }>
  | Readonly<{
    kind: "answer";
    id: string;
    message: MessageResponse;
    question: string;
  }>
  | Readonly<{ kind: "notice"; id: string; body: string }>
  | Readonly<{
    kind: "pending";
    id: string;
    turn: ConversationTurnResponse;
  }>
  | Readonly<{
    kind: "stopped";
    id: string;
    question: string;
  }>
  | Readonly<{
    kind: "failed";
    id: string;
    turn: ConversationTurnResponse;
    question: string;
    reason: string;
    retryable: boolean;
    unconfigured: boolean;
  }>;

export function sideChatRows(
  messages: readonly MessageResponse[],
  turns: readonly ConversationTurnResponse[],
): SideChatRow[] {
  const turnOf = new Map<string, ConversationTurnResponse>();
  for (const turn of turns) {
    const known = turnOf.get(turn.triggerMessageId);
    if (known === undefined || turn.createdAt > known.createdAt) {
      turnOf.set(turn.triggerMessageId, turn);
    }
  }
  const rows: SideChatRow[] = [];
  const latestQuestionId = messages.filter((message) =>
    message.messageType === "user"
  ).at(-1)?.id;
  let question: MessageResponse | null = null;
  let answered = false;
  const closeQuestion = () => {
    if (question === null || answered) return;
    const turn = turnOf.get(question.id);
    if (turn === undefined) return;
    if (
      turn.status === "queued" || turn.status === "active" ||
      turn.status === "cancel_requested"
    ) {
      rows.push({ kind: "pending", id: `${turn.id}:pending`, turn });
    } else if (turn.status === "canceled") {
      rows.push({
        kind: "stopped",
        id: `${turn.id}:stopped`,
        question: question.body,
      });
    } else if (turn.status === "failed") {
      rows.push({
        kind: "failed",
        id: `${turn.id}:failed`,
        turn,
        question: question.body,
        reason: turn.failure?.detail ?? turn.failure?.title ?? "",
        retryable: question.id === latestQuestionId,
        unconfigured: turn.failure?.code === NO_ANSWERING_AGENT,
      });
    }
  };
  for (const message of messages) {
    if (message.messageType === "user") {
      closeQuestion();
      question = message;
      answered = false;
      rows.push({ kind: "question", id: message.id, message });
    } else if (
      message.messageType === "system" &&
      message.intent === ANSWERER_FALLBACK_INTENT && question !== null
    ) {
      rows.push({ kind: "notice", id: message.id, body: message.body });
    } else if (message.messageType === "assistant" && question !== null) {
      answered = true;
      rows.push({
        kind: "answer",
        id: message.id,
        message,
        question: question.body,
      });
    }
  }
  closeQuestion();
  return rows;
}

export function sendToTaskText(question: string, answer: string): string {
  const quoted = (label: string, text: string) =>
    text.split("\n").map((line, index) =>
      index === 0 ? `> ${label}: ${line}` : `> ${line}`
    ).join("\n");
  return `From my side chat:\n${quoted("Q", question)}\n${
    quoted("A", answer)
  }\n\n`;
}

export function livePendingTurn(
  turns: readonly ConversationTurnResponse[],
): ConversationTurnResponse | undefined {
  return turns.find((turn) =>
    turn.status === "queued" || turn.status === "active" ||
    turn.status === "cancel_requested"
  );
}
