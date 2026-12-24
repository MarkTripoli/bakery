import type { AgentUpdate } from "./machine-agent-update.ts";
import { agentOfFailedChecks, type AgentRow } from "./machine-agents.ts";
import {
  type CodingAgent,
  type MachineReason,
  machineReason,
} from "./machine-state.ts";

export type AgentStatus =
  | "ready"
  | "signIn"
  | "updateAvailable"
  | "unsupported"
  | "unreadable"
  | "checking"
  | "updating"
  | "updateFailed";

export function agentStatus(
  row: AgentRow,
  update: AgentUpdate = { kind: "none" },
): AgentStatus {
  const detected = row.detected;
  if (detected === null) return "checking";
  if (update.kind === "waiting" || update.kind === "running") return "updating";
  if (update.kind === "failed") return "updateFailed";
  if (detected.version === null) return "unreadable";
  if (!detected.supported) return "unsupported";
  if (row.state === "signedOut" || row.state === "notSignedIn") return "signIn";
  return detected.latest === null ? "ready" : "updateAvailable";
}

export function canTakeWork(row: AgentRow): boolean {
  const status = agentStatus(row);
  return status === "ready" || status === "updateAvailable";
}

export function lastDetectedAt(rows: readonly AgentRow[]): string | null {
  const times = rows.flatMap((row) =>
    row.detected?.observedAt ? [row.detected.observedAt] : []
  );
  return times.sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? null;
}

export type FoundAgents =
  | Readonly<{ kind: "looking" }>
  | Readonly<{ kind: "none" }>
  | Readonly<{
    kind: "found";
    agents: readonly CodingAgent[];
    needSignIn: readonly CodingAgent[];
    ready: boolean;
  }>;

export function foundAgents(rows: readonly AgentRow[] | null): FoundAgents {
  if (rows === null) return { kind: "looking" };
  if (rows.length === 0) return { kind: "none" };
  if (rows.some((row) => agentStatus(row) === "checking")) {
    return { kind: "looking" };
  }
  return {
    kind: "found",
    agents: rows.map((row) => row.agent),
    needSignIn: rows.filter((row) => agentStatus(row) === "signIn").map((row) =>
      row.agent
    ),
    ready: rows.every(canTakeWork),
  };
}

export type ArrivalAgents = FoundAgents | Readonly<{ kind: "attention" }>;

const MODEL_CHECK = /^capability:model(:[a-z_]+)?$/;

export function onlyModelChecks(failedCheckIds: unknown): boolean {
  return Array.isArray(failedCheckIds) && failedCheckIds.length > 0 &&
    failedCheckIds.every((id) =>
      typeof id === "string" && MODEL_CHECK.test(id)
    );
}

export function arrivalAgents(
  progress: "ready" | "attention",
  failedCheckIds: readonly unknown[],
  rows: readonly AgentRow[] | null,
): ArrivalAgents {
  if (progress === "ready" || rows === null) return foundAgents(rows);
  return onlySignInFailed(failedCheckIds, rows)
    ? foundAgents(rows)
    : { kind: "attention" };
}

function onlySignInFailed(
  failedCheckIds: readonly unknown[],
  rows: readonly AgentRow[],
): boolean {
  return rows.length === 0
    ? onlyModelChecks(failedCheckIds)
    : agentOfFailedChecks(failedCheckIds, rows) !== null;
}

export function failedChecksBesideSignIn(
  machine: Parameters<typeof machineReason>[0],
  rows: readonly AgentRow[],
): MachineReason | null {
  if (machineReason(machine)?.kind !== "signedOut") return null;
  const beside = machineReason({ ...machine, signedOutAgentKeys: [] });
  if (beside?.kind !== "checkFailed") return null;
  return onlySignInFailed(machine.failedCheckIds ?? [], rows) ? null : beside;
}
