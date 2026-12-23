import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { askedQuestionText } from "../../apps/worker/src/claude-harness.ts";
import {
  type StepQuestionChannel,
  stepQuestionChannel,
  waitForStepReply,
} from "../../apps/worker/src/step-question-wait.ts";

const question = { prompt: "Which palette?", harnessSessionId: "session-1" };

const instantPolling = {
  initialDelayMs: 1,
  maxDelayMs: 4,
  sleep: () => Promise.resolve(),
};

function scriptedChannel(replies: (string | null)[]) {
  const asked: { prompt: string; harnessSessionId: string }[] = [];
  let takes = 0;
  const channel: StepQuestionChannel = {
    ask: (value) => {
      asked.push(value);
      return Promise.resolve();
    },
    takeReply: () => Promise.resolve(replies[takes++] ?? null),
  };
  return { channel, asked, takes: () => takes };
}

test("a question the agent asks is read from its tool call", () => {
  assertEquals(
    askedQuestionText({
      type: "tool_use",
      name: "AskUserQuestion",
      input: { questions: [{ question: "  Which palette?  " }] },
    }),
    "Which palette?",
  );
  assertEquals(
    askedQuestionText({ type: "tool_use", name: "Read", input: {} }),
    undefined,
  );
});

test("a waiting step reports its question once and returns the reply for the same session", async () => {
  const { channel, asked, takes } = scriptedChannel([null, null, "Warm"]);
  const reply = await waitForStepReply(
    channel,
    question,
    new AbortController().signal,
    instantPolling,
  );
  assertEquals(reply, "Warm");
  assertEquals(asked, [question]);
  assertEquals(takes(), 3);
});

test("a step that is stopped while waiting resumes nothing", async () => {
  const stopper = new AbortController();
  const { channel, takes } = scriptedChannel([null, null, "Warm"]);
  const reply = await waitForStepReply(channel, question, stopper.signal, {
    ...instantPolling,
    sleep: () => {
      stopper.abort();
      return Promise.resolve();
    },
  });
  assertEquals(reply, null);
  assertEquals(takes(), 1);
});

test("the channel sends the question and the take through the attempt's client", async () => {
  const calls: string[] = [];
  const channel = stepQuestionChannel(
    {
      askStepQuestion: (attemptId, _proof, asked) => {
        calls.push(`ask:${attemptId}:${asked.harnessSessionId}`);
        return Promise.resolve("question-1");
      },
      takeStepReply: (attemptId) => {
        calls.push(`take:${attemptId}`);
        return Promise.resolve("Warm");
      },
    },
    "attempt-1",
    {
      leaseToken: "lease",
      fence: "1",
      workerSessionId: "worker-session",
      workerSessionGeneration: "1",
    },
  );
  const signal = new AbortController().signal;
  await channel.ask(question, signal);
  assertEquals(await channel.takeReply(signal), "Warm");
  assertEquals(calls, ["ask:attempt-1:session-1", "take:attempt-1"]);
});
