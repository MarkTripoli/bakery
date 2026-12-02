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

type LeafStep = {
  readonly id: string;
  readonly step: Record<string, unknown>;
};

function leafSteps(definition: unknown, prefix = ""): LeafStep[] {
  const steps = record(definition).steps;
  if (!Array.isArray(steps)) return [];
  return steps.flatMap((raw) => {
    const step = record(raw);
    if (typeof step.id !== "string") return [];
    const id = prefix + step.id;
    return Array.isArray(step.steps)
      ? leafSteps(step, `${id}.`)
      : [{ id, step }];
  });
}

function titleOf(step: Record<string, unknown>, translate: Translate): string {
  const uses = typeof step.uses === "string" ? step.uses : "";
  const named = typeof step.name === "string" && step.name !== ""
    ? step.name
    : null;
  const key = ACTION_TITLES[uses];
  return named ?? (key === undefined ? uses : translate(key));
}

const lastSegment = (id: string): string => id.split(".").pop() ?? id;

export function proposalSteps(
  definition: unknown,
  translate: Translate,
): ProposalStep[] {
  return leafSteps(definition).flatMap(({ id, step }) =>
    typeof step.uses === "string" && step.uses !== ""
      ? [{ id, title: titleOf(step, translate) }]
      : []
  );
}

export type ChangeDetail =
  | { readonly kind: "first" }
  | { readonly kind: "after"; readonly step: string }
  | {
    readonly kind: "renamed";
    readonly before: string;
    readonly after: string;
  }
  | { readonly kind: "other" }
  | { readonly kind: "none" };

export type ProposalChange = {
  readonly id: string;
  readonly kind: "added" | "changed" | "removed";
  readonly title: string;
  readonly detail: ChangeDetail;
};

export type ProposalChanges = {
  readonly items: readonly ProposalChange[];
  readonly kept: number;
};

export function proposalChanges(
  proposal: Pick<
    WorkflowDefinitionProposalResponse,
    "definition" | "stepChanges"
  >,
  translate: Translate,
): ProposalChanges | null {
  const raw = proposal.stepChanges;
  if (raw === null || raw === undefined) return null;
  const leaves = leafSteps(proposal.definition);
  const proposed = new Map(
    leaves.map(({ id, step }) => [id, titleOf(step, translate)]),
  );
  const named = (id: string, title: string) =>
    title === "" ? lastSegment(id) : title;
  const items = raw.map((change): ProposalChange => {
    const before = change.before === null
      ? null
      : named(change.stepId, titleOf(record(change.before), translate));
    const after = change.after === null
      ? null
      : named(change.stepId, titleOf(record(change.after), translate));
    if (change.change === "added") {
      return {
        id: change.stepId,
        kind: "added",
        title: after ?? lastSegment(change.stepId),
        detail: change.previousStepId === null ? { kind: "first" } : {
          kind: "after",
          step: proposed.get(change.previousStepId) ??
            lastSegment(change.previousStepId),
        },
      };
    }
    if (change.change === "removed") {
      return {
        id: change.stepId,
        kind: "removed",
        title: before ?? lastSegment(change.stepId),
        detail: { kind: "none" },
      };
    }
    return {
      id: change.stepId,
      kind: "changed",
      title: after ?? lastSegment(change.stepId),
      detail: before !== null && after !== null && before !== after
        ? { kind: "renamed", before, after }
        : { kind: "other" },
    };
  });
  const touched = items.filter((item) => item.kind !== "removed").length;
  return { items, kept: Math.max(0, leaves.length - touched) };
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
