import type { WorkflowEditProposalResponse } from "../../api/client.ts";
import { failureStatus, problemReason } from "../../app/async-state.ts";

export type SuggestionMark = "new" | "changed" | "removed";

export type Preview = {
  readonly definition: unknown;
  readonly marks: ReadonlyMap<string, SuggestionMark>;
};

export type ChangeKind =
  | "adds"
  | "removes"
  | "changes"
  | "requirements"
  | "bindings"
  | "agents"
  | "other";

export type ChangeLine = {
  readonly kind: ChangeKind;
  readonly items: readonly string[];
};

export type Refusal =
  | "decided"
  | "forbidden"
  | "versionMoved"
  | "failed";

const DECIDED_REASON = "workflow_edit_proposal_decided";

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};

const stepKeys = (definition: unknown): readonly string[] => {
  const steps = record(definition).steps;
  return Array.isArray(steps)
    ? steps.map((raw, index) => {
      const id = record(raw).id;
      return typeof id === "string" && id !== "" ? id : `/steps/${index}`;
    })
    : [];
};

export function pendingSuggestions(
  items: readonly WorkflowEditProposalResponse[],
): WorkflowEditProposalResponse[] {
  return items
    .filter((item) => item.status === "proposed")
    .sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
    );
}

export function previewOf(
  current: unknown,
  proposal: Pick<WorkflowEditProposalResponse, "definition" | "changeSummary">,
): Preview {
  const summary = proposal.changeSummary;
  const marks = new Map<string, SuggestionMark>();
  for (const id of summary.stepsAdded) marks.set(id, "new");
  for (const id of summary.stepsChanged) marks.set(id, "changed");
  const proposed = record(proposal.definition);
  const steps = Array.isArray(proposed.steps) ? [...proposed.steps] : [];
  const before = Array.isArray(record(current).steps)
    ? record(current).steps as unknown[]
    : [];
  const beforeKeys = stepKeys(current);
  const kept = new Set(stepKeys(proposal.definition));
  const removed = summary.stepsRemoved
    .filter((id) => beforeKeys.includes(id) && !kept.has(id))
    .map((id) => ({ id, index: beforeKeys.indexOf(id) }))
    .sort((a, b) => a.index - b.index);
  for (const { id, index } of removed) {
    steps.splice(Math.min(index, steps.length), 0, before[index]);
    marks.set(id, "removed");
  }
  return { definition: { ...proposed, steps }, marks };
}

export function isStale(
  proposal: Pick<WorkflowEditProposalResponse, "draftId" | "baseDraftVersion">,
  draft: { readonly id: string; readonly version: number } | null,
): boolean {
  return draft === null || draft.id !== proposal.draftId ||
    draft.version !== proposal.baseDraftVersion;
}

export function refusalOf(failure: unknown): Refusal {
  const status = failureStatus(failure);
  if (status === 403) return "forbidden";
  if (status === 409 && problemReason(failure) === DECIDED_REASON) {
    return "decided";
  }
  if (status === 409 || status === 412) return "versionMoved";
  return "failed";
}

export function changeLines(
  summary: WorkflowEditProposalResponse["changeSummary"],
): ChangeLine[] {
  const lines: ChangeLine[] = [
    { kind: "adds", items: summary.stepsAdded },
    { kind: "removes", items: summary.stepsRemoved },
    { kind: "changes", items: summary.stepsChanged },
    { kind: "requirements", items: summary.requirementChanges },
    { kind: "bindings", items: summary.bindingChanges },
    {
      kind: "agents",
      items: summary.workflowAgentsChanged ? [""] : [],
    },
    { kind: "other", items: summary.otherChanges },
  ];
  return lines.filter((line) => line.items.length > 0);
}
