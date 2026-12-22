import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  agentNameKey,
  agentWaitOf,
  turnOnFailureOf,
  waitingStepOf,
  waitsOnSignIn,
} from "../../apps/web/src/pages/task-waiting/agent-wait.ts";

const machine = { workerHostId: "host-1", name: "Mac mini" };
type StepStatus = Parameters<typeof waitingStepOf>[0][number]["status"];
const step = (id: string, status: StepStatus) => ({
  id,
  stepKey: "implement",
  status,
});

test("a run with no wait reason is not waiting on an agent", () => {
  assertEquals(agentWaitOf(undefined), null);
  assertEquals(agentWaitOf({ agentWaitReason: null }), null);
  assertEquals(agentWaitOf({}), null);
});

test("a run that waits carries its agent and machines", () => {
  assertEquals(
    agentWaitOf({
      agentWaitReason: "agent_not_enabled",
      agentWaitAgentKey: "claude_code",
      agentWaitMachines: [machine],
    }),
    {
      reason: "agent_not_enabled",
      agentKey: "claude_code",
      machines: [machine],
    },
  );
});

test("a wait without an agent or machines still reads as a wait", () => {
  assertEquals(
    agentWaitOf({ agentWaitReason: "agent_not_enabled" }),
    { reason: "agent_not_enabled", agentKey: null, machines: [] },
  );
});

test("a run waiting on an expired sign-in reads as a sign-in wait", () => {
  const wait = agentWaitOf({
    agentWaitReason: "agent_signed_out",
    agentWaitAgentKey: "claude_code",
    agentWaitMachines: [machine],
  });
  assertEquals(wait, {
    reason: "agent_signed_out",
    agentKey: "claude_code",
    machines: [machine],
  });
  assertEquals(waitsOnSignIn(wait), true);
  assertEquals(
    waitsOnSignIn(agentWaitOf({ agentWaitReason: "agent_not_enabled" })),
    false,
  );
  assertEquals(waitsOnSignIn(null), false);
});

test("the waiting step is the last one still open", () => {
  const steps = [
    step("a", "completed"),
    step("b", "running"),
    step("c", "pending"),
    step("d", "failed"),
  ];
  assertEquals(waitingStepOf(steps)?.id, "c");
  assertEquals(waitingStepOf([step("a", "completed")]), null);
  assertEquals(waitingStepOf([]), null);
});

test("known agents get a name key and unknown ones get none", () => {
  assertEquals(agentNameKey("claude_code"), "machines.agent.claude");
  assertEquals(agentNameKey("codex"), "machines.agent.codex");
  assertEquals(agentNameKey("acp:something"), null);
  assertEquals(agentNameKey(null), null);
});

test("only a stale settings version is a conflict", () => {
  assertEquals(
    turnOnFailureOf({
      kind: "problem",
      problem: { code: "PRECONDITION_FAILED" },
    }),
    "conflict",
  );
  assertEquals(
    turnOnFailureOf({ kind: "problem", problem: { code: "INTERNAL_ERROR" } }),
    "failed",
  );
  assertEquals(turnOnFailureOf({ kind: "network" }), "failed");
});
