import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import type {
  ExecutionOutcome,
  WorkerExecutor,
} from "../../apps/worker/src/executor.ts";
import {
  createHarnessDispatchExecutor,
  initializeOnce,
} from "../../apps/worker/src/harness-dispatch.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";

function fakeExecutor(name: string, ran: string[]): WorkerExecutor {
  return {
    supportedActions: [`${name}.action`],
    execute(assignment): Promise<ExecutionOutcome> {
      ran.push(`${name}:${assignment.jobId}`);
      return Promise.resolve({ status: "completed", result: { ranOn: name } });
    },
  };
}

function assignment(id: string, agentConfig: unknown): JobAssignment {
  return {
    jobId: id,
    action: "agent.freeform",
    agentConfig,
  } as unknown as JobAssignment;
}

function faultCode(outcome: ExecutionOutcome): unknown {
  return outcome.status === "failed"
    ? (outcome.fault as Record<string, unknown>).code
    : undefined;
}

test("each assignment runs on the harness its agent config names", async () => {
  const ran: string[] = [];
  const claude = fakeExecutor("claude", ran);
  const codex = fakeExecutor("codex", ran);
  const dispatcher = createHarnessDispatchExecutor(
    new Map([["claude_code", claude], ["codex", codex]]),
    claude,
  );
  const signal = new AbortController().signal;
  const onCodex = await dispatcher.execute(
    assignment("job-codex", { harness: "codex" }),
    signal,
  );
  const onClaude = await dispatcher.execute(
    assignment("job-claude", { harness: "claude_code" }),
    signal,
  );
  assertEquals(onCodex, { status: "completed", result: { ranOn: "codex" } });
  assertEquals(onClaude, { status: "completed", result: { ranOn: "claude" } });
  assertEquals(ran, ["codex:job-codex", "claude:job-claude"]);
  assertEquals(dispatcher.supportedActions, ["claude.action", "codex.action"]);
});

test("a review runs on the executor that can review, whatever agent the job names", async () => {
  const ran: string[] = [];
  const reviewing: WorkerExecutor = {
    supportedActions: ["agent.freeform", "review.independent"],
    execute(assignment): Promise<ExecutionOutcome> {
      ran.push(`claude:${assignment.action}`);
      return Promise.resolve({ status: "completed", result: null });
    },
  };
  const codex: WorkerExecutor = {
    supportedActions: ["agent.freeform"],
    execute(assignment): Promise<ExecutionOutcome> {
      ran.push(`codex:${assignment.action}`);
      return Promise.resolve({ status: "completed", result: null });
    },
  };
  const dispatcher = createHarnessDispatchExecutor(
    new Map([["claude_code", reviewing], ["codex", codex]]),
    codex,
  );
  const signal = new AbortController().signal;
  const review = (id: string, agentConfig: unknown) =>
    ({
      jobId: id,
      action: "review.independent",
      agentConfig,
    }) as unknown as JobAssignment;
  await dispatcher.execute(review("named", { harness: "codex" }), signal);
  await dispatcher.execute(review("unnamed", null), signal);
  await dispatcher.execute(assignment("other", { harness: "codex" }), signal);
  assertEquals(ran, [
    "claude:review.independent",
    "claude:review.independent",
    "codex:agent.freeform",
  ]);
});

test("a job that names no harness runs on the default harness", async () => {
  const ran: string[] = [];
  const claude = fakeExecutor("claude", ran);
  const dispatcher = createHarnessDispatchExecutor(
    new Map([["claude_code", claude], ["pi", fakeExecutor("pi", ran)]]),
    claude,
  );
  const signal = new AbortController().signal;
  await dispatcher.execute(assignment("job-null", null), signal);
  await dispatcher.execute(assignment("job-empty", {}), signal);
  assertEquals(ran, ["claude:job-null", "claude:job-empty"]);
});

test("an unknown or not-enabled harness fails the attempt and never falls back", async () => {
  const ran: string[] = [];
  const claude = fakeExecutor("claude", ran);
  const dispatcher = createHarnessDispatchExecutor(
    new Map([["claude_code", claude]]),
    claude,
  );
  const signal = new AbortController().signal;
  const notEnabled = await dispatcher.execute(
    assignment("job-pi", { harness: "pi" }),
    signal,
  );
  const unknown = await dispatcher.execute(
    assignment("job-other", { harness: "gemini" }),
    signal,
  );
  const reviewNotEnabled = await dispatcher.execute(
    {
      jobId: "job-review-pi",
      action: "review.independent",
      agentConfig: { harness: "pi" },
    } as unknown as JobAssignment,
    signal,
  );
  assertEquals(notEnabled.status, "failed");
  assertEquals(faultCode(notEnabled), "HARNESS_NOT_ENABLED");
  assertEquals(reviewNotEnabled.status, "failed");
  assertEquals(faultCode(reviewNotEnabled), "HARNESS_NOT_ENABLED");
  assertEquals(unknown.status, "failed");
  assertEquals(faultCode(unknown), "HARNESS_UNKNOWN");
  assertEquals(ran, []);
  assertEquals(
    await dispatcher.credentialRedactionSecrets?.(
      assignment("job-pi", { harness: "pi" }),
    ),
    [],
  );
});

test("a shared inner executor initializes once for every harness", async () => {
  let initialized = 0;
  const shared = initializeOnce({
    initialize() {
      initialized++;
      return Promise.resolve();
    },
    execute: () => Promise.resolve({ status: "completed", result: null }),
  });
  const wrap = (): WorkerExecutor => ({
    initialize: async () => await shared.initialize?.(),
    execute: shared.execute,
  });
  const first = wrap();
  const dispatcher = createHarnessDispatchExecutor(
    new Map([["claude_code", first], ["codex", wrap()]]),
    first,
  );
  await dispatcher.initialize?.();
  assert(initialized === 1, `initialized ${initialized} times`);
});
