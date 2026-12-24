import { assert, assertEquals, assertFalse } from "../helpers/assert.ts";
import {
  FAKE_CLAUDE_VERSION_PRELUDE,
  SYNTHETIC_CLAUDE_CREDENTIALS,
} from "../helpers/harness-auth.ts";
import { createClaudeHarnessExecutor } from "../../apps/worker/src/claude-harness.ts";
import {
  type AskPerson,
  createAskPerson,
  createStepQuestionTransport,
  parseStepQuestion,
} from "../../apps/worker/src/step-question.ts";
import {
  attemptProofOf,
  WorkerRequestError,
} from "../../apps/worker/src/client.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";
import { prepareScratchRepository } from "../helpers/harness.ts";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";

const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_SESSION_ID = "00000000-0000-4000-8000-000000000002";
const QUESTION_TEXT =
  'Which layout?\n<bakery-question>{"prompt":"Which layout?","options":[{"id":"a","label":"Grid"},{"id":"b","label":"List"}],"allowFreeText":true}</bakery-question>';

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    bytes as unknown as BufferSource,
  );
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

function streamLines(sessionId: string, resultText: string): string {
  return [
    JSON.stringify({
      type: "system",
      subtype: "init",
      session_id: sessionId,
      claude_code_version: "2.1.0",
    }),
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: sessionId,
      result: resultText,
    }),
  ].join("\n") + "\n";
}

async function assignmentFor(scratchDir: string): Promise<JobAssignment> {
  const base = localAssignment();
  const config = {
    schemaVersion: 1,
    workflow: { kind: "fixed" },
    branches: { base: "main", allowedPatterns: ["feature/*"] },
    worktree: { root: ".bakery/worktrees" },
  };
  const { canonicalJson } = await import(
    "../../apps/server/src/platform/canonical-json.ts"
  );
  return {
    ...base,
    agentSessionId: crypto.randomUUID(),
    input: {
      repositoryId: crypto.randomUUID(),
      planArtifact: crypto.randomUUID(),
      repositoryProfile: {
        organizationId: crypto.randomUUID(),
        applicationId: crypto.randomUUID(),
        repositoryId: crypto.randomUUID(),
        id: crypto.randomUUID(),
        revision: 1,
        digest: await sha256Hex(
          new TextEncoder().encode(canonicalJson(config)),
        ),
        config,
        observationId: null,
        observationDigest: null,
        baseSha: null,
      },
      instructions: "Design the page.",
      scratchDir,
    },
  } as JobAssignment;
}

async function twoTurnClaude(
  dir: string,
  turns: readonly [string, string],
): Promise<{ executable: string; log: string }> {
  const authSource = `${dir}/auth-source`;
  await mkdir(authSource, { recursive: true, mode: 0o700 });
  await writeFile(
    `${authSource}/.credentials.json`,
    SYNTHETIC_CLAUDE_CREDENTIALS,
  );
  await writeFile(`${dir}/fake-turn-1.jsonl`, turns[0]);
  await writeFile(`${dir}/fake-turn-2.jsonl`, turns[1]);
  const log = `${dir}/fake-runs.log`;
  const executable = `${dir}/fake-claude`;
  await writeFile(
    executable,
    `#!/bin/sh
${FAKE_CLAUDE_VERSION_PRELUDE}
count=$(cat '${dir}/fake-count' 2>/dev/null || echo 0)
count=$((count + 1))
echo "$count" > '${dir}/fake-count'
{
  echo "run $count"
  printf 'arg:%s\\n' "$@"
  echo "prompt:$(cat)"
} >> '${log}'
if [ "$count" -ge 2 ]; then printf 'changed\\n' >> "$PWD/notes.txt"; fi
cat '${dir}/fake-turn-'"$count"'.jsonl'
`,
  );
  await chmod(executable, 0o755);
  return { executable, log };
}

function executorWith(
  dir: string,
  executable: string,
  askPerson: AskPerson,
  published: { count: number },
) {
  return createClaudeHarnessExecutor({
    publishFor: () => async (request) => {
      published.count++;
      return {
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: await sha256Hex(request.bytes),
      };
    },
    repositoryFor: () => dir,
    claudeExecutable: executable,
    stateDir: `${dir}/worker-state`,
    authSourceDir: `${dir}/auth-source`,
    timeLimitMs: 10_000,
    askPersonFor: () => askPerson,
  });
}

test("a step that asks a question resumes the same session with the reply and ends when the agent finishes", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-question-");
  const fake = await twoTurnClaude(scratch.dir, [
    streamLines(SESSION_ID, QUESTION_TEXT),
    streamLines(SESSION_ID, "Done."),
  ]);
  const published = { count: 0 };
  const asked: { prompt: string; sessionId: string; publishedAtAsk: number }[] =
    [];
  const askPerson: AskPerson = ({ question, sessionId }) => {
    asked.push({
      prompt: question.prompt,
      sessionId,
      publishedAtAsk: published.count,
    });
    return Promise.resolve({ state: "answered", reply: "Use the grid." });
  };
  const outcome = await executorWith(
    scratch.dir,
    fake.executable,
    askPerson,
    published,
  ).execute(await assignmentFor(scratch.dir), new AbortController().signal);
  assertEquals(outcome.status, "completed");
  assertEquals(asked, [{
    prompt: "Which layout?",
    sessionId: SESSION_ID,
    publishedAtAsk: 0,
  }]);
  const runs = await readFile(fake.log, "utf8");
  assert(runs.includes("run 2"));
  assert(runs.includes(`arg:--resume\narg:${SESSION_ID}`));
  assert(runs.includes("prompt:Use the grid."));
  assert(published.count > 0);
});

test("a step that asks a question does not end on it", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-no-end-");
  const fake = await twoTurnClaude(scratch.dir, [
    streamLines(SESSION_ID, QUESTION_TEXT),
    streamLines(SESSION_ID, "Done."),
  ]);
  const published = { count: 0 };
  let release: (value: { state: "answered"; reply: string }) => void = () => {};
  const waiting = new Promise<{ state: "answered"; reply: string }>(
    (resolve) => {
      release = resolve;
    },
  );
  let questionReached: () => void = () => {};
  const reached = new Promise<void>((resolve) => {
    questionReached = resolve;
  });
  const askPerson: AskPerson = () => {
    questionReached();
    return waiting;
  };
  const running = executorWith(
    scratch.dir,
    fake.executable,
    askPerson,
    published,
  ).execute(await assignmentFor(scratch.dir), new AbortController().signal);
  let settled = false;
  void running.then(() => {
    settled = true;
  });
  await reached;
  await new Promise((resolve) => setTimeout(resolve, 50));
  assertFalse(settled);
  assertEquals(published.count, 0);
  release({ state: "answered", reply: "List." });
  assertEquals((await running).status, "completed");
});

test("a question that can never be answered fails the step", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-expired-");
  const fake = await twoTurnClaude(scratch.dir, [
    streamLines(SESSION_ID, QUESTION_TEXT),
    streamLines(SESSION_ID, "Done."),
  ]);
  const outcome = await executorWith(
    scratch.dir,
    fake.executable,
    () => Promise.resolve({ state: "terminal", reason: "expired" }),
    { count: 0 },
  ).execute(await assignmentFor(scratch.dir), new AbortController().signal);
  assertEquals(outcome.status, "failed");
  if (outcome.status !== "failed") throw new Error("unreachable");
  assertEquals(
    (outcome.fault as Record<string, unknown>).code,
    "CLAUDE_HARNESS_QUESTION_UNANSWERED",
  );
});

test("an abort while waiting for the reply cancels the step", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-abort-wait-");
  const fake = await twoTurnClaude(scratch.dir, [
    streamLines(SESSION_ID, QUESTION_TEXT),
    streamLines(SESSION_ID, "Done."),
  ]);
  const controller = new AbortController();
  const outcome = await executorWith(
    scratch.dir,
    fake.executable,
    () => {
      controller.abort();
      return Promise.resolve({ state: "canceled" });
    },
    { count: 0 },
  ).execute(await assignmentFor(scratch.dir), controller.signal);
  assertEquals(outcome.status, "canceled");
});

test("a resumed run on another session id fails the step", async () => {
  const scratch = await prepareScratchRepository(
    "bakery-claude-other-session-",
  );
  const fake = await twoTurnClaude(scratch.dir, [
    streamLines(SESSION_ID, QUESTION_TEXT),
    streamLines(OTHER_SESSION_ID, "Done."),
  ]);
  const outcome = await executorWith(
    scratch.dir,
    fake.executable,
    () => Promise.resolve({ state: "answered", reply: "Grid." }),
    { count: 0 },
  ).execute(await assignmentFor(scratch.dir), new AbortController().signal);
  assertEquals(outcome.status, "failed");
});

test("the question marker parses options, free text and ignores malformed ones", () => {
  assertEquals(parseStepQuestion(QUESTION_TEXT), {
    prompt: "Which layout?",
    options: [{ id: "a", label: "Grid" }, { id: "b", label: "List" }],
    allowFreeText: true,
  });
  assertEquals(parseStepQuestion("Done."), undefined);
  assertEquals(
    parseStepQuestion("<bakery-question>{nope</bakery-question>"),
    undefined,
  );
});

test("a question nobody has answered keeps the run paused", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-paused-");
  const fake = await twoTurnClaude(scratch.dir, [
    streamLines(SESSION_ID, QUESTION_TEXT),
    streamLines(SESSION_ID, "Done."),
  ]);
  const assignment = await assignmentFor(scratch.dir);
  let polls = 0;
  let polledRepeatedly: () => void = () => {};
  const repeatedPolls = new Promise<void>((resolve) => {
    polledRepeatedly = resolve;
  });
  const askPerson = createAskPerson(
    createStepQuestionTransport(
      {
        askStepQuestion: (_attemptId, _proof, question) =>
          question.harnessSessionId === assignment.agentSessionId
            ? Promise.resolve({ questionId: crypto.randomUUID() })
            : Promise.reject(
              new WorkerRequestError("RESOURCE_NOT_FOUND", 404, false),
            ),
        takeStepQuestionReply: () => {
          if (++polls === 3) polledRepeatedly();
          return Promise.resolve({
            state: "pending",
            answer: null,
            reason: null,
          });
        },
      },
      assignment,
      attemptProofOf(assignment)!,
    ),
    1,
  );
  const published = { count: 0 };
  const controller = new AbortController();
  const running = executorWith(
    scratch.dir,
    fake.executable,
    askPerson,
    published,
  ).execute(assignment, controller.signal);
  let settled = false;
  void running.then(() => {
    settled = true;
  });
  await Promise.race([repeatedPolls, running]);
  assertFalse(settled);
  assertEquals(published.count, 0);
  controller.abort();
  assertEquals((await running).status, "canceled");
});

test("a run that predates step replies fails the step as retryable", async () => {
  const scratch = await prepareScratchRepository("bakery-claude-predates-");
  const fake = await twoTurnClaude(scratch.dir, [
    streamLines(SESSION_ID, QUESTION_TEXT),
    streamLines(SESSION_ID, "Done."),
  ]);
  const askPerson = createAskPerson({
    ask: () =>
      Promise.reject(new WorkerRequestError("STATE_CONFLICT", 409, false)),
    takeReply: () => Promise.reject(new Error("nothing was asked")),
  }, 1);
  const outcome = await executorWith(
    scratch.dir,
    fake.executable,
    askPerson,
    { count: 0 },
  ).execute(await assignmentFor(scratch.dir), new AbortController().signal);
  assertEquals(outcome.status, "failed");
  if (outcome.status !== "failed") throw new Error("unreachable");
  const fault = outcome.fault as Record<string, unknown>;
  assertEquals(fault.code, "CLAUDE_HARNESS_QUESTION_UNANSWERED");
  assertEquals(fault.retryable, true);
});

test("asking a person outlasts an unavailable server and an expired question", async () => {
  let asks = 0;
  const polled: string[] = [];
  const replies = [
    () =>
      Promise.reject(
        new WorkerRequestError("WORKER_NETWORK_ERROR", null, true),
      ),
    () =>
      Promise.resolve({
        state: "terminal" as const,
        answer: null,
        reason: "expired",
      }),
    () =>
      Promise.resolve({
        state: "answered" as const,
        answer: { text: "Grid." },
        reason: null,
      }),
  ];
  const askPerson = createAskPerson({
    ask: () => Promise.resolve({ questionId: `question-${++asks}` }),
    takeReply: (questionId) => {
      polled.push(questionId);
      return replies[polled.length - 1]!();
    },
  }, 1);
  const outcome = await askPerson({
    question: { prompt: "Which?" },
    sessionId: SESSION_ID,
    signal: new AbortController().signal,
  });
  assertEquals(outcome, { state: "answered", reply: "Grid." });
  assertEquals(polled, ["question-1", "question-1", "question-2"]);
});

test("asking a person polls until the reply is answered and maps an option to its label", async () => {
  const replies = [
    { state: "pending", answer: null, reason: null },
    { state: "answered", answer: { optionId: "b" }, reason: null },
  ] as const;
  let polls = 0;
  const askPerson = createAskPerson({
    ask: () => Promise.resolve({ questionId: crypto.randomUUID() }),
    takeReply: () => Promise.resolve({ ...replies[polls++] }),
  }, 1);
  const outcome = await askPerson({
    question: {
      prompt: "Which?",
      options: [{ id: "a", label: "Grid" }, { id: "b", label: "List" }],
    },
    sessionId: SESSION_ID,
    signal: new AbortController().signal,
  });
  assertEquals(outcome, { state: "answered", reply: "List" });
  assertEquals(polls, 2);
});
