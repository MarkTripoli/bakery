export type StepSessionTurn = Readonly<{
  sessionId: string;
  question?: string;
  answer?: string;
}>;

export type StepSessionRequest = Readonly<{
  prompt: string;
  resumeSessionId?: string;
}>;

export type StepReplyDecision =
  | Readonly<{ kind: "reply"; text: string }>
  | Readonly<{ kind: "accepted" }>;

export type StepSessionPorts = Readonly<{
  runTurn(request: StepSessionRequest): Promise<StepSessionTurn>;
  reportQuestion(question: {
    sessionId: string;
    prompt: string;
  }): Promise<void>;
  awaitReply(sessionId: string): Promise<StepReplyDecision>;
}>;

export type StepSessionEnd = Readonly<{
  sessionId: string;
  endedBy: "finished" | "accepted";
  answer: string | undefined;
}>;

export async function runStepWithReplies(
  ports: StepSessionPorts,
  prompt: string,
): Promise<StepSessionEnd> {
  let turn = await ports.runTurn({ prompt });
  const sessionId = turn.sessionId;
  let answer = turn.answer;
  while (turn.question !== undefined) {
    await ports.reportQuestion({ sessionId, prompt: turn.question });
    const decision = await ports.awaitReply(sessionId);
    if (decision.kind === "accepted") {
      return { sessionId, endedBy: "accepted", answer };
    }
    turn = await ports.runTurn({
      prompt: decision.text,
      resumeSessionId: sessionId,
    });
    answer = turn.answer ?? answer;
  }
  return { sessionId, endedBy: "finished", answer };
}
