import type { MessageKey } from "@bakery/i18n";
import type { WorkflowDraftRevisionResponse } from "../../api/client.ts";
import { blockLabelOf } from "./publish-changes.ts";

export type StepChange = {
  readonly kind: "added" | "changed" | "removed";
  readonly id: string;
  readonly uses: string;
  readonly name?: string;
  readonly label?: MessageKey;
};

export type ChangeOrigin = {
  readonly kind: WorkflowDraftRevisionResponse["originKind"];
  readonly conversationId: string | null;
};

export type HistoryEntry = {
  readonly id: string;
  readonly replacedAt: string;
  readonly replacedBy: string;
  readonly origin: ChangeOrigin;
  readonly changes: readonly StepChange[];
  readonly undone: readonly StepChange[] | null;
};

export type DraftContent = {
  readonly definition: unknown;
  readonly digest: string;
  readonly originKind?: WorkflowDraftRevisionResponse["originKind"] | null;
  readonly originConversationId?: string | null;
};

function originOfContent(content: DraftContent): ChangeOrigin {
  return {
    kind: content.originKind ?? "person",
    conversationId: content.originConversationId ?? null,
  };
}

type StepFacts = {
  readonly uses: string;
  readonly name?: string;
  readonly label?: MessageKey;
  readonly signature: string;
};

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function collect(nodes: unknown, into: Map<string, StepFacts>): void {
  if (!Array.isArray(nodes)) return;
  for (const raw of nodes) {
    const node = record(raw);
    if (typeof node.id !== "string" || node.id === "") continue;
    const inner = Array.isArray(node.steps) ? node.steps : null;
    const { steps: _steps, ...own } = node;
    const label = typeof node.uses === "string"
      ? undefined
      : blockLabelOf(node);
    into.set(node.id, {
      uses: typeof node.uses === "string" ? node.uses : "",
      ...(label === undefined ? {} : { label }),
      ...(typeof node.name === "string" ? { name: node.name } : {}),
      signature: JSON.stringify(inner === null ? node : own),
    });
    if (inner !== null) collect(inner, into);
  }
}

function stepsOf(definition: unknown): Map<string, StepFacts> {
  const found = new Map<string, StepFacts>();
  collect(record(definition).steps, found);
  return found;
}

export function changesBetween(
  before: unknown,
  after: unknown,
): readonly StepChange[] {
  const was = stepsOf(before);
  const now = stepsOf(after);
  const changes: StepChange[] = [];
  for (const [id, facts] of now) {
    const old = was.get(id);
    if (old === undefined) {
      changes.push({ kind: "added", id, uses: facts.uses, ...nameOf(facts) });
    } else if (old.signature !== facts.signature) {
      changes.push({ kind: "changed", id, uses: facts.uses, ...nameOf(facts) });
    }
  }
  for (const [id, facts] of was) {
    if (!now.has(id)) {
      changes.push({ kind: "removed", id, uses: facts.uses, ...nameOf(facts) });
    }
  }
  return changes;
}

function nameOf(
  facts: StepFacts,
): { readonly name?: string; readonly label?: MessageKey } {
  return {
    ...(facts.name === undefined ? {} : { name: facts.name }),
    ...(facts.label === undefined ? {} : { label: facts.label }),
  };
}

export function historyEntries(
  revisions: readonly WorkflowDraftRevisionResponse[],
  current: DraftContent,
): readonly HistoryEntry[] {
  return revisions.map((revision, index) => {
    const after: DraftContent = index === 0 ? current : revisions[index - 1]!;
    const earlier = revisions[index + 1];
    return {
      id: revision.id,
      replacedAt: revision.replacedAt,
      replacedBy: revision.replacedBy,
      origin: originOfContent(after),
      changes: changesBetween(revision.definition, after.definition),
      undone: earlier !== undefined && earlier.digest === after.digest
        ? changesBetween(earlier.definition, revision.definition)
        : null,
    };
  });
}
