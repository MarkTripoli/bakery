import type { AgentRow } from "./machine-agents.ts";
import type { OperationCard } from "./machine-maintenance.ts";

export type AgentUpdateFailure =
  | "updateFailed"
  | "versionMismatch"
  | "unsupportedAfterUpdate"
  | "busy"
  | "other";

export type AgentUpdate = Readonly<
  | { kind: "none" }
  | { kind: "waiting"; target: string }
  | { kind: "running"; target: string }
  | {
    kind: "failed";
    reason: AgentUpdateFailure;
    target: string;
    message: string | null;
    stuckId: string | null;
  }
>;

const NONE: AgentUpdate = { kind: "none" };

function failureOf(
  reason: "rolledBack" | "notVerified" | "authorityEnded" | "other" | string,
): AgentUpdateFailure {
  switch (reason) {
    case "updateFailed":
    case "versionMismatch":
    case "unsupportedAfterUpdate":
      return reason;
    default:
      return "other";
  }
}

export function agentUpdate(
  row: AgentRow,
  card: OperationCard | null,
): AgentUpdate {
  if (card === null || row.detected === null) return NONE;
  if (card.name !== row.detected.updateKey) return NONE;
  switch (card.kind) {
    case "waitingForIdle":
      return { kind: "waiting", target: card.version };
    case "working":
    case "unknown":
      return { kind: "running", target: card.version };
    case "waitedTooLong":
      return {
        kind: "failed",
        reason: "busy",
        target: card.version,
        message: null,
        stuckId: card.operationId,
      };
    case "failed":
      return {
        kind: "failed",
        reason: failureOf(card.reason),
        target: card.version,
        message: card.message,
        stuckId: null,
      };
    default:
      return NONE;
  }
}

export function updateTarget(
  row: AgentRow,
  update: AgentUpdate,
): string | null {
  if (update.kind === "failed") {
    return update.target || row.detected?.latest || null;
  }
  return row.detected?.latest ?? null;
}
