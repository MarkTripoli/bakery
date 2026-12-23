import { test } from "node:test";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { assert, assertEquals } from "../helpers/assert.ts";
import { makeTempDir } from "../helpers/temp.ts";
import {
  FAKE_CLAUDE_VERSION_PRELUDE,
  SYNTHETIC_CLAUDE_CREDENTIALS,
} from "../helpers/harness-auth.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";
import {
  askedQuestionText,
  createClaudeHarnessExecutor,
} from "../../apps/worker/src/claude-harness.ts";
import { sha256Hex } from "../../apps/worker/src/harness-common.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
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

const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const INIT =
  `printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0","model":"m","capabilities":[]}'`;
const ASKING =
  `printf '%s\\n' '{"type":"assistant","session_id":"${SESSION_ID}","message":{"id":"m1","content":[{"type":"tool_use","name":"AskUserQuestion","input":{"questions":[{"question":"Which palette?"}]}}]}}'`;
const RESULT =
  `printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}","result":"Done.","total_cost_usd":0.25}'`;

async function runningStepThatAsks(replies: (string | null)[]) {
  const dir = await makeTempDir({ prefix: "bakery-step-question-" });
  const authSource = `${dir}/auth-source`;
  await mkdir(authSource, { recursive: true, mode: 0o700 });
  await writeFile(
    `${authSource}/.credentials.json`,
    SYNTHETIC_CLAUDE_CREDENTIALS,
  );
  const argsLog = `${dir}/args.log`;
  const marker = `${dir}/asked-once`;
  const fake = `${dir}/fake-claude`;
  await writeFile(
    fake,
    `#!/bin/sh\n${FAKE_CLAUDE_VERSION_PRELUDE}\ncat > /dev/null\nprintf '%s\\n' "$@" >> '${argsLog}'\nprintf '%s\\n' '--- end of invocation' >> '${argsLog}'\nif [ -f '${marker}' ]; then\n${INIT}\n${RESULT}\nelse\ntouch '${marker}'\n${INIT}\n${ASKING}\nfi\n`,
  );
  await chmod(fake, 0o755);
  let settled = false;
  const settledWhilePolling: boolean[] = [];
  const asked: { prompt: string; harnessSessionId: string }[] = [];
  let takes = 0;
  const assignment = {
    ...localAssignment(),
    action: "agent.freeform",
    agentSessionId: crypto.randomUUID(),
    input: {
      prompt: "Design the settings page.",
      maxTurns: 3,
      timeout: "30s",
      maxCostUsd: 1,
      allowedTools: [],
    },
  } as JobAssignment;
  const outcome = createClaudeHarnessExecutor({
    publishFor: () => async (request) => ({
      artifactId: crypto.randomUUID(),
      versionId: crypto.randomUUID(),
      sha256: await sha256Hex(request.bytes),
    }),
    repositoryFor: () => dir,
    claudeExecutable: fake,
    stateDir: `${dir}/worker-state`,
    authSourceDir: authSource,
    timeLimitMs: 30_000,
    stepReplyPolling: instantPolling,
    stepQuestionsFor: () => ({
      ask: (value) => {
        asked.push(value);
        return Promise.resolve();
      },
      takeReply: () => {
        settledWhilePolling.push(settled);
        return Promise.resolve(replies[takes++] ?? null);
      },
    }),
  }).execute(assignment, new AbortController().signal);
  await outcome.finally(() => {
    settled = true;
  });
  const log = await readFile(argsLog, "utf8");
  return {
    asked,
    settledWhilePolling,
    invocations: log.split("--- end of invocation\n").filter((entry) =>
      entry !== ""
    ).map((entry) => entry.split("\n")),
  };
}

test("a reply resumes the same Claude session and the step stays open while it waits", async () => {
  const run = await runningStepThatAsks([null, "Warm"]);
  assertEquals(run.asked, [{
    prompt: "Which palette?",
    harnessSessionId: SESSION_ID,
  }]);
  assertEquals(run.invocations.length, 2);
  const [first, resumed] = run.invocations;
  assertEquals(first!.includes("--resume"), false);
  const flag = resumed!.indexOf("--resume");
  assert(flag >= 0);
  assertEquals(resumed![flag + 1], SESSION_ID);
  assertEquals(run.settledWhilePolling, [false, false]);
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
