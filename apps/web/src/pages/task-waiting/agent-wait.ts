import type { RunResponse, RunStepListResponse } from "../../api/client.ts";
import { agentOfKey } from "../machine-agents.ts";

export type AgentWaitMachine = Readonly<{ workerHostId: string; name: string }>;

type WaitFields = Pick<
  RunResponse,
  "agentWaitReason" | "agentWaitAgentKey" | "agentWaitMachines"
>;

export type AgentWaitReason = NonNullable<WaitFields["agentWaitReason"]>;

export type AgentWait = Readonly<{
  reason: AgentWaitReason;
  agentKey: string | null;
  machines: readonly AgentWaitMachine[];
}>;

export const SHOWN_MACHINES = 3;

type WaitStep = Pick<
  RunStepListResponse["items"][number],
  "id" | "stepKey" | "status"
>;

const OPEN_STEP_STATUSES: readonly string[] = ["pending", "running", "waiting"];

export function agentWaitOf(
  run: Partial<WaitFields> | undefined,
): AgentWait | null {
  const reason = run?.agentWaitReason ?? null;
  if (reason === null) return null;
  return {
    reason,
    agentKey: run?.agentWaitAgentKey ?? null,
    machines: run?.agentWaitMachines ?? [],
  };
}

export function waitsOnSignIn(wait: AgentWait | null): boolean {
  return wait?.reason === "agent_signed_out";
}

export function waitingStepOf<Step extends WaitStep>(
  steps: readonly Step[],
): Step | null {
  return steps.filter((step) => OPEN_STEP_STATUSES.includes(step.status))
    .at(-1) ?? null;
}

export function agentNameKey(
  agentKey: string | null,
): `machines.agent.${"claude" | "codex" | "pi"}` | null {
  const agent = agentKey === null ? null : agentOfKey(agentKey);
  return agent === null ? null : `machines.agent.${agent}`;
}

export type TurnOnFailure = "failed" | "conflict";

export function turnOnFailureOf(
  failure: {
    readonly kind: string;
    readonly problem?: { readonly code: string };
  },
): TurnOnFailure {
  return failure.kind === "problem" &&
      failure.problem?.code === "PRECONDITION_FAILED"
    ? "conflict"
    : "failed";
}
