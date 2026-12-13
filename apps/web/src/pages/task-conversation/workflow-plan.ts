import { DELIVER_PLAN_STEP_KEYS } from "@bakery/contracts/deliver-templates";
import {
  documentPhases,
  linesOutsideCode,
} from "@bakery/contracts/artifact-kinds";

export const SHOWN_PHASES = 5;

export type PlanStepRead = Readonly<{
  id: string;
  stepKey: string;
  status: string;
  output: unknown;
  createdAt: string;
}>;

export type WorkflowPlanDocument = Readonly<{
  stepId: string;
  artifactId: string;
  versionId: string;
}>;

export type WorkflowPlanPhase = Readonly<{
  id: string;
  title: string;
  detail?: string;
}>;

export type WorkflowPlanDecision = "approve" | "request_changes" | "reject";

export type WorkflowPlanStatus =
  | "proposed"
  | "approved"
  | "changes_requested"
  | "rejected";

function isPlanStep(step: PlanStepRead): boolean {
  return DELIVER_PLAN_STEP_KEYS.includes(step.stepKey);
}

function firstArtifact(output: unknown):
  | Readonly<
    { artifactId: string; versionId: string }
  >
  | null {
  if (output === null || typeof output !== "object") return null;
  const artifacts = (output as { artifacts?: unknown }).artifacts;
  if (!Array.isArray(artifacts)) return null;
  const [first] = artifacts as unknown[];
  if (first === null || typeof first !== "object") return null;
  const { artifactId, versionId } = first as Record<string, unknown>;
  return typeof artifactId === "string" && typeof versionId === "string"
    ? { artifactId, versionId }
    : null;
}

export function workflowPlanDocument(
  steps: readonly PlanStepRead[],
): WorkflowPlanDocument | null {
  const published = steps
    .filter((step) => isPlanStep(step) && step.status === "completed")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const step of published) {
    const artifact = firstArtifact(step.output);
    if (artifact !== null) return { stepId: step.id, ...artifact };
  }
  return null;
}

export function planStepReached(steps: readonly PlanStepRead[]): boolean {
  return steps.some(isPlanStep);
}

const PHASE_HEADING = /^##[ \t]+Phase[ \t]+(\d+)[ \t]*:/;

export function workflowPlanPhases(text: string): WorkflowPlanPhase[] {
  const phases = documentPhases(text) ?? [];
  const lines = linesOutsideCode(text);
  return phases.map((phase) => {
    const at = lines.findIndex((line) =>
      Number(PHASE_HEADING.exec(line)?.[1]) === phase.number
    );
    const detail = at < 0
      ? undefined
      : lines.slice(at + 1).find((line) => line.trim() !== "");
    const firstLine = detail === undefined || /^#/.test(detail)
      ? undefined
      : detail.trim().replace(/^[-*+][ \t]+/, "");
    return {
      id: String(phase.number),
      title: phase.title,
      ...(firstLine === undefined ? {} : { detail: firstLine }),
    };
  });
}

export type PlanFooterPlace = "plan-card" | "chat-plan" | "none";

export function planFooterPlace(
  workflowPlan: boolean,
  chatRevision: boolean,
): PlanFooterPlace {
  if (!workflowPlan) return "plan-card";
  return chatRevision ? "chat-plan" : "none";
}

export type PlanSignoff = "needed" | "approved";

export function decidedPlanSignoff(
  planSignoff: PlanSignoff | undefined,
  approvalOpen: boolean,
  latest: WorkflowPlanDecision | null,
): PlanSignoff | undefined {
  return planSignoff === "needed" && !approvalOpen && latest === "approve"
    ? "approved"
    : planSignoff;
}

export function workflowPlanStatus(
  waiting: boolean,
  decision: WorkflowPlanDecision | null,
): WorkflowPlanStatus | null {
  if (waiting) return "proposed";
  if (decision === "approve") return "approved";
  if (decision === "request_changes") return "changes_requested";
  if (decision === "reject") return "rejected";
  return null;
}
