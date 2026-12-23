export type StepWaitStatus = "waiting" | "replied" | "closed";

export type StepWaitClosure = "accepted" | "finished";

export type StepWait = Readonly<{
  taskId: string;
  conversationId: string;
  runId: string;
  stepId: string;
  harnessSessionId: string;
  questionMessageId: string;
  status: StepWaitStatus;
  reply: string | null;
  closure: StepWaitClosure | null;
}>;

export type StepChatMessage = Readonly<{
  conversationId: string;
  taskId: string;
  runId: string;
  stepId: string;
  harnessSessionId: string;
  kind: "step_question" | "step_reply";
  body: string;
}>;

export type StepChatStore = {
  appendMessage(message: StepChatMessage): Promise<string>;
  readWait(conversationId: string, stepId: string): Promise<StepWait | null>;
  writeWait(wait: StepWait): Promise<void>;
};

export type StepQuestion = Readonly<{
  taskId: string;
  conversationId: string;
  runId: string;
  stepId: string;
  harnessSessionId: string;
  prompt: string;
}>;

export type StepReply = Readonly<{
  conversationId: string;
  stepId: string;
  body: string;
}>;

export type StepReplyOutcome =
  | Readonly<{ delivered: true; harnessSessionId: string; wait: StepWait }>
  | Readonly<{ delivered: false }>;

export async function askStepQuestion(
  store: StepChatStore,
  question: StepQuestion,
): Promise<StepWait> {
  const questionMessageId = await store.appendMessage({
    conversationId: question.conversationId,
    taskId: question.taskId,
    runId: question.runId,
    stepId: question.stepId,
    harnessSessionId: question.harnessSessionId,
    kind: "step_question",
    body: question.prompt,
  });
  const wait: StepWait = {
    taskId: question.taskId,
    conversationId: question.conversationId,
    runId: question.runId,
    stepId: question.stepId,
    harnessSessionId: question.harnessSessionId,
    questionMessageId,
    status: "waiting",
    reply: null,
    closure: null,
  };
  await store.writeWait(wait);
  return wait;
}

export async function postStepReply(
  store: StepChatStore,
  reply: StepReply,
): Promise<StepReplyOutcome> {
  const wait = await store.readWait(reply.conversationId, reply.stepId);
  if (wait === null || wait.status !== "waiting") return { delivered: false };
  await store.appendMessage({
    conversationId: wait.conversationId,
    taskId: wait.taskId,
    runId: wait.runId,
    stepId: wait.stepId,
    harnessSessionId: wait.harnessSessionId,
    kind: "step_reply",
    body: reply.body,
  });
  const replied: StepWait = { ...wait, status: "replied", reply: reply.body };
  await store.writeWait(replied);
  return {
    delivered: true,
    harnessSessionId: wait.harnessSessionId,
    wait: replied,
  };
}

export async function takeStepReply(
  store: StepChatStore,
  conversationId: string,
  stepId: string,
): Promise<{ harnessSessionId: string; body: string } | null> {
  const wait = await store.readWait(conversationId, stepId);
  if (wait === null || wait.status !== "replied" || wait.reply === null) {
    return null;
  }
  return { harnessSessionId: wait.harnessSessionId, body: wait.reply };
}

export async function closeStepWait(
  store: StepChatStore,
  conversationId: string,
  stepId: string,
  closure: StepWaitClosure,
): Promise<StepWait | null> {
  const wait = await store.readWait(conversationId, stepId);
  if (wait === null || wait.status === "closed") return wait;
  const closed: StepWait = { ...wait, status: "closed", closure };
  await store.writeWait(closed);
  return closed;
}

export function isStepOpen(wait: StepWait | null): boolean {
  return wait !== null && wait.status !== "closed";
}
