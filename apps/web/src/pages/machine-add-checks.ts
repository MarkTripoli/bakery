import type { ArrivalAgents } from "./machine-agent-status.ts";
import type { AddProgress } from "./machine-add.ts";
import type { CodingAgent } from "./machine-state.ts";

export type CheckState =
  | "waiting"
  | "checking"
  | "passed"
  | "failed"
  | "notChecked";

export type StepPhase = "done" | "current" | "upcoming" | "attention";

export function checksPhase(progress: AddProgress | null): StepPhase {
  const kind = progress?.kind;
  if (kind === "ready") return "done";
  if (kind === "attention") return "attention";
  if (kind === "checking") return "current";
  return "upcoming";
}

export type AddCheckId =
  | "connected"
  | "gitShell"
  | "agentsFound"
  | "signedIn";

export type AddCheck = Readonly<{
  id: AddCheckId;
  state: CheckState;
  agents: readonly CodingAgent[];
  needSignIn: readonly CodingAgent[];
  noAgents: boolean;
}>;

const NONE: Pick<AddCheck, "agents" | "needSignIn" | "noAgents"> = {
  agents: [],
  needSignIn: [],
  noAgents: false,
};

function row(id: AddCheckId, state: CheckState, rest: Partial<AddCheck> = {}) {
  return { id, state, ...NONE, ...rest } satisfies AddCheck;
}

export function addChecks(options: {
  progress: AddProgress | null;
  agents: ArrivalAgents | null;
  agentsUnreadable: boolean;
}): AddCheck[] {
  const { progress, agents, agentsUnreadable } = options;
  const kind = progress?.kind ?? "waiting";
  if (kind === "waiting" || kind === "expired" || kind === "canceled") {
    return [
      row("connected", "waiting"),
      row("gitShell", "waiting"),
      row("agentsFound", "waiting"),
      row("signedIn", "waiting"),
    ];
  }
  if (kind === "checking") {
    return [
      row("connected", "passed"),
      row("gitShell", "checking"),
      row("agentsFound", "checking"),
      row("signedIn", "checking"),
    ];
  }
  if (agentsUnreadable || agents?.kind === "attention") {
    return [
      row("connected", "passed"),
      row("gitShell", kind === "attention" ? "failed" : "passed"),
      row("agentsFound", "notChecked"),
      row("signedIn", "notChecked"),
    ];
  }
  if (agents === null || agents.kind === "looking") {
    return [
      row("connected", "passed"),
      row("gitShell", "passed"),
      row("agentsFound", "checking"),
      row("signedIn", "checking"),
    ];
  }
  if (agents.kind === "none") {
    return [
      row("connected", "passed"),
      row("gitShell", "passed"),
      row("agentsFound", "failed", { noAgents: true }),
      row("signedIn", "notChecked"),
    ];
  }
  return [
    row("connected", "passed"),
    row("gitShell", "passed"),
    row("agentsFound", "passed", { agents: agents.agents }),
    row(
      "signedIn",
      agents.needSignIn.length > 0 ? "failed" : "passed",
      { needSignIn: agents.needSignIn },
    ),
  ];
}

export function canFinish(progress: AddProgress | null): boolean {
  return progress?.kind === "ready" || progress?.kind === "attention";
}

export type TimeLeft =
  | Readonly<{ kind: "minutes"; minutes: number }>
  | Readonly<{ kind: "clock"; clock: string }>
  | Readonly<{ kind: "none" }>;

export function timeLeft(expiresAt: string, now: number): TimeLeft {
  const left = Date.parse(expiresAt) - now;
  if (!Number.isFinite(left) || left <= 0) return { kind: "none" };
  if (left > 60_000) {
    return { kind: "minutes", minutes: Math.ceil(left / 60_000) };
  }
  const seconds = Math.ceil(left / 1000);
  return {
    kind: "clock",
    clock: `0:${String(seconds).padStart(2, "0")}`,
  };
}
