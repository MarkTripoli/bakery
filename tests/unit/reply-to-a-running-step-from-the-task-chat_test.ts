import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  isStepOpen,
  stepWaitOf,
} from "../../apps/server/src/modules/conversation/step-chat.ts";
import {
  runStepWithReplies,
  type StepReplyDecision,
  type StepSessionPorts,
  type StepSessionRequest,
  type StepSessionTurn,
} from "../../apps/worker/src/step-reply-session.ts";

const SESSION = "11111111-1111-4111-8111-111111111111";

function questionRow(
  status: string,
  answer: { text: string } | null = null,
) {
  return {
    id: "question-1",
    conversation_id: "conversation-1",
    run_id: "run-1",
    step_key: "design",
    harness_session_id: SESSION,
    status,
    options: null,
    answer,
  };
}

test("an open step question is a waiting step bound to its harness session", () => {
  const wait = stepWaitOf(questionRow("open"));
  assertEquals(wait.status, "waiting");
  assertEquals(wait.harnessSessionId, SESSION);
  assertEquals(wait.reply, null);
  assert(isStepOpen(wait));
});

test("an answered step question carries the reply and keeps the step open", () => {
  const wait = stepWaitOf(questionRow("answered", { text: "Warm." }));
  assertEquals(wait.status, "replied");
  assertEquals(wait.reply, "Warm.");
  assertEquals(wait.harnessSessionId, SESSION);
  assert(isStepOpen(wait));
});

test("an expired step question closes the step", () => {
  const wait = stepWaitOf(questionRow("expired"));
  assertEquals(wait.status, "closed");
  assertEquals(isStepOpen(wait), false);
  assertEquals(isStepOpen(null), false);
});

function scriptedPorts(
  turns: StepSessionTurn[],
  decisions: StepReplyDecision[],
) {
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
