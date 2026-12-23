import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  askStepQuestion,
  closeStepWait,
  isStepOpen,
  postStepReply,
  type StepChatMessage,
  type StepChatStore,
  type StepWait,
  takeStepReply,
} from "../../apps/server/src/modules/conversation/step-chat.ts";
import {
  runStepWithReplies,
  type StepReplyDecision,
  type StepSessionPorts,
  type StepSessionRequest,
  type StepSessionTurn,
} from "../../apps/worker/src/step-reply-session.ts";

const SESSION = "11111111-1111-4111-8111-111111111111";

const question = {
  taskId: "task-1",
  conversationId: "conversation-1",
  runId: "run-1",
  stepId: "design",
  harnessSessionId: SESSION,
  prompt: "Which palette should the mock use?",
};

function memoryStore() {
  const messages: StepChatMessage[] = [];
  const waits = new Map<string, StepWait>();
  const store: StepChatStore = {
    appendMessage: (message) => {
      messages.push(message);
      return Promise.resolve(`message-${messages.length}`);
    },
    readWait: (conversationId, stepId) =>
      Promise.resolve(waits.get(`${conversationId}:${stepId}`) ?? null),
    writeWait: (wait) => {
      waits.set(`${wait.conversationId}:${wait.stepId}`, wait);
      return Promise.resolve();
    },
  };
  return { store, messages };
}

test("an agent question is stored as a task-chat message and the step waits", async () => {
  const { store, messages } = memoryStore();
  const wait = await askStepQuestion(store, question);
  assertEquals(messages.length, 1);
  assertEquals(messages[0]?.kind, "step_question");
  assertEquals(messages[0]?.conversationId, "conversation-1");
  assertEquals(messages[0]?.body, question.prompt);
  assertEquals(wait.status, "waiting");
  assertEquals(wait.harnessSessionId, SESSION);
  assert(isStepOpen(wait));
});

test("a reply is routed to the waiting step's own harness session", async () => {
  const { store, messages } = memoryStore();
  await askStepQuestion(store, question);
  const outcome = await postStepReply(store, {
    conversationId: "conversation-1",
    stepId: "design",
    body: "Use the warm palette.",
  });
  assert(outcome.delivered);
  if (!outcome.delivered) return;
  assertEquals(outcome.harnessSessionId, SESSION);
  assertEquals(messages.at(-1)?.kind, "step_reply");
  assertEquals(await takeStepReply(store, "conversation-1", "design"), {
    harnessSessionId: SESSION,
    body: "Use the warm palette.",
  });
  assert(isStepOpen(outcome.wait));
});

test("a reply to a step that is not waiting delivers nothing", async () => {
  const { store, messages } = memoryStore();
  const outcome = await postStepReply(store, {
    conversationId: "conversation-1",
    stepId: "design",
    body: "Anyone there?",
  });
  assertEquals(outcome.delivered, false);
  assertEquals(messages.length, 0);
});

test("the step stays open after a reply and closes only on accept or finish", async () => {
  const { store } = memoryStore();
  await askStepQuestion(store, question);
  await postStepReply(store, {
    conversationId: "conversation-1",
    stepId: "design",
    body: "Warm.",
  });
  const closed = await closeStepWait(
    store,
    "conversation-1",
    "design",
    "accepted",
  );
  assertEquals(closed?.status, "closed");
  assertEquals(closed?.closure, "accepted");
  assertEquals(isStepOpen(closed), false);
  const late = await postStepReply(store, {
    conversationId: "conversation-1",
    stepId: "design",
    body: "Too late.",
  });
  assertEquals(late.delivered, false);
});

function scriptedPorts(turns: StepSessionTurn[], decisions: StepReplyDecision[]) {
  const requests: StepSessionRequest[] = [];
  const reported: string[] = [];
  const ports: StepSessionPorts = {
    runTurn: (request) => {
      requests.push(request);
      return Promise.resolve(turns.shift()!);
    },
    reportQuestion: ({ prompt }) => {
      reported.push(prompt);
      return Promise.resolve();
    },
    awaitReply: () => Promise.resolve(decisions.shift()!),
  };
  return { ports, requests, reported };
}

test("the same agent session continues with the reply", async () => {
  const { ports, requests, reported } = scriptedPorts(
    [
      { sessionId: SESSION, question: "Which palette?" },
      { sessionId: SESSION, answer: "Mock done in the warm palette." },
    ],
    [{ kind: "reply", text: "Warm." }],
  );
  const end = await runStepWithReplies(ports, "Design the page.");
  assertEquals(reported, ["Which palette?"]);
  assertEquals(requests[0], { prompt: "Design the page." });
  assertEquals(requests[1], { prompt: "Warm.", resumeSessionId: SESSION });
  assertEquals(end.sessionId, SESSION);
  assertEquals(end.endedBy, "finished");
  assertEquals(end.answer, "Mock done in the warm palette.");
});

test("the step stays open across several questions until the person accepts", async () => {
  const { ports, requests } = scriptedPorts(
    [
      { sessionId: SESSION, question: "Which palette?" },
      { sessionId: SESSION, question: "Rounded corners?", answer: "Draft." },
    ],
    [{ kind: "reply", text: "Warm." }, { kind: "accepted" }],
  );
  const end = await runStepWithReplies(ports, "Design the page.");
  assertEquals(requests.length, 2);
  assertEquals(end.endedBy, "accepted");
  assertEquals(end.answer, "Draft.");
  assertEquals(end.sessionId, SESSION);
});
