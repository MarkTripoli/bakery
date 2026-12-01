import type { MessageKey } from "@bakery/i18n";
import type { WorkflowDefinitionProposalResponse } from "../../api/client.ts";
import { ACTION_TITLES } from "../library/workflow-state.ts";

export const STEPS_SHOWN_FIRST = 8;

export type ProposalStep = {
  readonly id: string;
  readonly title: string;
};

export type ProposalPhase =
  | "idle"
  | "sending"
  | "unknown"
  | "forbidden"
  | "stale"
  | "conflict"
  | "error";

type Translate = (key: MessageKey) => string;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};

export function proposalSteps(
  definition: unknown,
  translate: Translate,
): ProposalStep[] {
  const steps = record(definition).steps;
  if (!Array.isArray(steps)) return [];
  return steps.flatMap((raw, index) => {
    const step = record(raw);
    const uses = typeof step.uses === "string" ? step.uses : "";
    if (uses === "") return [];
    const named = typeof step.name === "string" && step.name !== ""
      ? step.name
      : null;
    const key = ACTION_TITLES[uses];
    return [{
      id: typeof step.id === "string" ? step.id : String(index),
      title: named ?? (key === undefined ? uses : translate(key)),
    }];
  });
}

export function isChangeToDraft(
  proposal: Pick<WorkflowDefinitionProposalResponse, "baseDraftVersion">,
): boolean {
  return proposal.baseDraftVersion !== null &&
    proposal.baseDraftVersion !== undefined;
}

export function decisionPhase(failure: {
  kind: string;
  problem?: { status: number; retryable: boolean; code?: string };
}): ProposalPhase {
  if (failure.kind !== "problem" || !failure.problem) return "unknown";
  const { status, retryable, code } = failure.problem;
  if (retryable || status >= 500 || status === 408) return "unknown";
  if (status === 403) return "forbidden";
  if (code === "IDEMPOTENCY_PAYLOAD_MISMATCH") return "error";
  if (status === 412) return "stale";
  if (status === 409) return "conflict";
  return "error";
}
