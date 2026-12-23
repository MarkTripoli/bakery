import { assert, assertEquals, assertFalse } from "../helpers/assert.ts";
import type { ExecutionOutcome } from "../../apps/worker/src/executor.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
import {
  buildCoordinatorTurnJobInput,
  COORDINATOR_TURN_ACTION,
} from "../../packages/contracts/src/coordinator-turn.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";
import {
  executorFor,
  fakeClaude,
  fixture,
  initLine,
  resultLine,
} from "../helpers/fake-claude-coordinator.ts";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const REPLY = { type: "reply" as const, body: "It lives in auth/login.ts." };

function repositoryChatAssignment(): JobAssignment {
  return {
    ...localAssignment(),
    action: COORDINATOR_TURN_ACTION,
    input: buildCoordinatorTurnJobInput({
      turnId: crypto.randomUUID(),
      conversationId: crypto.randomUUID(),
      contextThroughSequence: "1",
      messages: [{
        sequence: "1",
        authorId: crypto.randomUUID(),
        messageType: "user_message",
        intent: "agent_request",
        body: "Where is the login handler?",
      }],
      scope: {
        applicationId: crypto.randomUUID(),
        repositoryId: crypto.randomUUID(),
        taskId: null,
      },
      openQuestions: [],
      currentPlanRevision: null,
    }),
  } as JobAssignment;
}

function faultCode(outcome: ExecutionOutcome): unknown {
  assertEquals(outcome.status, "failed");
  if (outcome.status !== "failed") throw new Error("unreachable");
  return (outcome.fault as Record<string, unknown>).code;
}

test("a repository chat with no task answers with read-only tools only", async () => {
  const f = await fixture();
  const fake = await fakeClaude(f, [
    initLine(),
    resultLine({ structured_output: { effects: [REPLY] } }),
  ]);
  const outcome = await executorFor(f, fake).execute(
    repositoryChatAssignment(),
    new AbortController().signal,
  );
  assertEquals(outcome.status, "completed");
  const args = (await readFile(f.argsPath, "utf8")).split("\n");
  assertEquals(args[args.indexOf("--tools") + 1], "Read,Glob,Grep");
  assertEquals(args[args.indexOf("--allowedTools") + 1], "Read,Glob,Grep");
  for (const writer of ["Edit", "Write", "Bash", "NotebookEdit"]) {
    assertFalse(args.join(" ").includes(writer), writer);
  }
});

test("a repository chat run that changes the checkout faults instead of answering", async () => {
  const f = await fixture();
  const fake = await fakeClaude(
    f,
    [initLine(), resultLine({ structured_output: { effects: [REPLY] } })],
    "echo changed > created-by-model.txt",
  );
  const outcome = await executorFor(f, fake).execute(
    repositoryChatAssignment(),
    new AbortController().signal,
  );
  assertEquals(faultCode(outcome), "CLAUDE_COORDINATOR_WROTE_FILES");
  assert(outcome.status !== "completed");
});
