import { canonicalJson } from "../../platform/canonical-json.ts";

const MAX_DIAGNOSTICS = 100;
const BINDING_FIELDS = ["uses", "agentVersionId", "agent"] as const;
const STRUCTURAL_FIELDS: ReadonlySet<string> = new Set(["steps", "agents"]);

export type WorkflowEditIssue = Readonly<{
  path: string;
  code: string;
  message: string;
}>;

export type WorkflowEditValidation = Readonly<{
  valid: boolean;
  errors: readonly WorkflowEditIssue[];
  warnings: readonly WorkflowEditIssue[];
}>;

export type WorkflowEditChangeSummary = {
  stepsAdded: string[];
  stepsRemoved: string[];
  stepsChanged: string[];
  requirementChanges: string[];
  bindingChanges: string[];
  workflowAgentsChanged: boolean;
  otherChanges: string[];
  diagnostics: {
    valid: boolean;
    errors: WorkflowEditIssue[];
    warnings: WorkflowEditIssue[];
  };
};

type Document = Readonly<Record<string, unknown>>;

function asDocument(value: unknown): Document {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Document
    : {};
}

function sameValue(left: unknown, right: unknown): boolean {
  return canonicalJson(left ?? null) === canonicalJson(right ?? null);
}

function stepsByKey(document: Document): Map<string, Document> {
  const steps = Array.isArray(document.steps) ? document.steps : [];
  const keyed = new Map<string, Document>();
  steps.forEach((step: unknown, index: number) => {
    const fields = asDocument(step);
    const key = typeof fields.id === "string" && fields.id !== ""
      ? fields.id
      : `/steps/${index}`;
    if (!keyed.has(key)) keyed.set(key, fields);
  });
  return keyed;
}

function copyIssues(issues: readonly WorkflowEditIssue[]): WorkflowEditIssue[] {
  return issues.slice(0, MAX_DIAGNOSTICS).map((issue) => ({
    path: issue.path,
    code: issue.code,
    message: issue.message,
  }));
}

export function summarizeWorkflowEdit(
  base: unknown,
  proposed: unknown,
  validation: WorkflowEditValidation,
): WorkflowEditChangeSummary {
  const before = asDocument(base);
  const after = asDocument(proposed);
  const beforeSteps = stepsByKey(before);
  const afterSteps = stepsByKey(after);
  const kept = [...afterSteps.keys()].filter((key) => beforeSteps.has(key));
  const changed = kept.filter((key) =>
    !sameValue(beforeSteps.get(key), afterSteps.get(key))
  );
  const fieldChanged = (key: string, field: string) =>
    !sameValue(beforeSteps.get(key)?.[field], afterSteps.get(key)?.[field]);
  const topLevel = new Set([...Object.keys(before), ...Object.keys(after)]);
  return {
    stepsAdded: [...afterSteps.keys()].filter((key) => !beforeSteps.has(key)),
    stepsRemoved: [...beforeSteps.keys()].filter((key) => !afterSteps.has(key)),
    stepsChanged: changed,
    requirementChanges: changed.filter((key) => fieldChanged(key, "requires")),
    bindingChanges: changed.filter((key) =>
      BINDING_FIELDS.some((field) => fieldChanged(key, field))
    ),
    workflowAgentsChanged: !sameValue(before.agents, after.agents),
    otherChanges: [...topLevel]
      .filter((field) => !STRUCTURAL_FIELDS.has(field))
      .filter((field) => !sameValue(before[field], after[field]))
      .sort(),
    diagnostics: {
      valid: validation.valid,
      errors: copyIssues(validation.errors),
      warnings: copyIssues(validation.warnings),
    },
  };
}
