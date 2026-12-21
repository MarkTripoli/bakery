import type { MessageKey } from "@bakery/i18n";
import type {
  AgentDefinitionResponse,
  AgentVersionResponse,
  WorkflowVersionResponse,
} from "../../api/client.ts";
import type { TreeStep } from "./workflow-tree.ts";

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
const text = (value: unknown): string => typeof value === "string" ? value : "";

export type VersionState =
  | "draft"
  | "inUse"
  | "paused"
  | "published"
  | "retired";

export function versionState(
  version: Pick<WorkflowVersionResponse, "id" | "status">,
  activeVersionId: string | null,
  workflowOn: boolean,
): VersionState {
  if (version.status === "draft") return "draft";
  if (version.status === "retired") return "retired";
  if (version.id !== activeVersionId) return "published";
  return workflowOn ? "inUse" : "paused";
}

/** The versions newest first (highest revision), so the one just made leads. */
export function newestFirst(
  versions: readonly WorkflowVersionResponse[],
): WorkflowVersionResponse[] {
  return [...versions].sort((a, b) =>
    b.revision - a.revision || b.id.localeCompare(a.id)
  );
}

export function newestPublished(
  versions: readonly WorkflowVersionResponse[],
): WorkflowVersionResponse | null {
  return newestFirst(versions).find((version) =>
    version.status === "published"
  ) ?? null;
}

/** The version a page shows by default: the one in use, else the newest published, else the newest. */
export function defaultVersion(
  versions: readonly WorkflowVersionResponse[],
  activeVersionId: string | null,
): WorkflowVersionResponse | null {
  const ordered = newestFirst(versions);
  return ordered.find((version) => version.id === activeVersionId) ??
    ordered.find((version) => version.status === "published") ??
    ordered[0] ?? null;
}

/** A published version that is not the one in use can be made the one in use. */
export function canUse(
  version: Pick<WorkflowVersionResponse, "id" | "status">,
  activeVersionId: string | null,
): boolean {
  return versionState(version, activeVersionId, true) === "published";
}

/** One step of a version, as the stored specification says it. */
export type StepView = {
  readonly id: string;
  /** The action the step runs, as registered (for example `task.brief`). */
  readonly uses: string;
  /** The agent version the step is bound to: its own, else the workflow's binding for its action. */
  readonly agentVersionId: string | null;
};

/** The steps of a version's normalized specification, in order; nothing is guessed when it is not shaped as expected. */
export function stepsOf(
  version: Pick<WorkflowVersionResponse, "normalizedSpec">,
): StepView[] {
  const spec = record(version.normalizedSpec);
  const bindings = record(spec.agents);
  const steps = Array.isArray(spec.steps) ? spec.steps : [];
  return steps.flatMap((raw) => {
    const step = record(raw);
    const id = text(step.id);
    const uses = text(step.uses);
    if (id === "" || uses === "") return [];
    const own = text(step.agentVersionId);
    const bound = text(bindings[uses]);
    return [{
      id,
      uses,
      agentVersionId: own !== "" ? own : bound !== "" ? bound : null,
    }];
  });
}

/** An agent version resolved to the agent it belongs to. */
export type AgentBinding = {
  readonly agentName: string;
  readonly revision: number;
};

/** Index agent versions by their id, with the agent's name, so a step can say "Agent: name, version n". */
export function agentBindings(
  agents: readonly AgentDefinitionResponse[],
  versionsByAgent: ReadonlyMap<string, readonly AgentVersionResponse[]>,
): Map<string, AgentBinding> {
  const found = new Map<string, AgentBinding>();
  for (const agent of agents) {
    for (const version of versionsByAgent.get(agent.id) ?? []) {
      found.set(version.id, {
        agentName: agent.name,
        revision: version.revision,
      });
    }
  }
  return found;
}

/** A file name for an exported version: the workflow's slug and the version's number. */
export function exportFileName(slug: string, revision: number): string {
  const safe = slug.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return `${safe === "" ? "workflow" : safe}-v${revision}.yaml`;
}

export const PICKER_STEPS: readonly string[] = [
  "rpi.research",
  "rpi.design",
  "rpi.plan",
  "harness.implement",
  "harness.repair",
  "quality.check",
  "review.independent",
  "agent.freeform",
  "delivery.merge",
  "http.request",
  "message.send",
  "document.write",
  "human.approval",
  "people.tag",
  "workflow.start",
];

export type StepFamily = "agents" | "actions" | "people" | "logic";

export const STEP_FAMILIES: readonly StepFamily[] = [
  "agents",
  "actions",
  "people",
  "logic",
];

export const ACTION_FAMILY: Readonly<Record<string, StepFamily>> = {
  "task.brief": "agents",
  "rpi.research": "agents",
  "rpi.design": "agents",
  "rpi.plan": "agents",
  "harness.implement": "agents",
  "harness.repair": "agents",
  "agent.review": "agents",
  "review.independent": "agents",
  "agent.freeform": "agents",
  "quality.check": "actions",
  "delivery.merge": "actions",
  "delivery.prepare": "actions",
  "delivery.deploy": "actions",
  "delivery.health": "actions",
  "artifact.publish": "actions",
  "workflow.stop": "actions",
  "http.request": "actions",
  "message.send": "actions",
  "document.write": "actions",
  "human.approval": "people",
  "people.tag": "people",
  "workflow.start": "logic",
};

export const SUGGESTED_STEPS: readonly string[] = [
  "human.approval",
  "people.tag",
  "agent.freeform",
];

export type ReadoutCounts = {
  readonly steps: number;
  readonly agents: number;
  readonly approvals: number;
  readonly toFix: number;
};

export function readoutCounts(
  drawn: readonly Pick<TreeStep, "id" | "uses" | "end">[],
  flagged: ReadonlySet<string>,
): ReadoutCounts {
  const real = drawn.filter((step) => step.end !== true);
  const approvals = real.filter((step) => step.uses === "human.approval")
    .length;
  return {
    steps: real.length,
    agents: real.filter((step) => ACTION_FAMILY[step.uses] === "agents")
      .length,
    approvals,
    toFix: real.filter((step) => flagged.has(step.id)).length,
  };
}

export const ACTION_TITLES: Readonly<Record<string, MessageKey>> = {
  "task.brief": "library.workflow.action.taskBrief",
  "rpi.research": "library.workflow.action.rpiResearch",
  "rpi.design": "library.workflow.action.rpiDesign",
  "rpi.plan": "library.workflow.action.rpiPlan",
  "harness.implement": "library.workflow.action.harnessImplement",
  "harness.repair": "library.workflow.action.harnessRepair",
  "agent.review": "library.workflow.action.agentReview",
  "review.independent": "library.workflow.action.reviewIndependent",
  "agent.freeform": "library.workflow.action.agentFreeform",
  "human.approval": "library.workflow.action.humanApproval",
  "people.tag": "library.workflow.action.peopleTag",
  "workflow.start": "library.workflow.action.workflowStart",
  "http.request": "library.workflow.action.httpRequest",
  "message.send": "library.workflow.action.messageSend",
  "document.write": "library.workflow.action.documentWrite",
  "workflow.stop": "library.workflow.action.workflowStop",
  "quality.check": "library.workflow.action.qualityCheck",
  "delivery.merge": "library.workflow.action.deliveryMerge",
  "delivery.prepare": "library.workflow.action.deliveryPrepare",
  "delivery.deploy": "library.workflow.action.deliveryDeploy",
  "delivery.health": "library.workflow.action.deliveryHealth",
  "artifact.publish": "library.workflow.action.artifactPublish",
};

/** The spec's sentence under a step's name; the actions it has none for show only their name. */
/** The glyph each step type carries in the editor's diagram (design-ux, #67). */
export const ACTION_ICONS: Readonly<Record<string, string>> = {
  "task.brief": "document",
  "rpi.research": "search",
  "rpi.design": "document",
  "rpi.plan": "plan",
  "harness.implement": "terminal",
  "harness.repair": "refresh",
  "quality.check": "check",
  "agent.review": "shield",
  "review.independent": "shield",
  "delivery.merge": "integration",
  "delivery.push_run_branch": "integration",
  "delivery.open_pull_request": "integration",
  "agent.freeform": "document",
  "artifact.publish": "file",
  "human.approval": "person",
  "people.tag": "bell",
  "workflow.start": "integration",
  "http.request": "integration",
  "message.send": "bell",
  "document.write": "file",
  "workflow.stop": "close",
  "tool.call": "integration",
};

export const ACTION_LINES: Readonly<Record<string, string>> = {
  "task.brief": "library.workflow.actionLine.taskBrief",
  "rpi.research": "library.workflow.actionLine.rpiResearch",
  "rpi.design": "library.workflow.actionLine.rpiDesign",
  "rpi.plan": "library.workflow.actionLine.rpiPlan",
  "harness.implement": "library.workflow.actionLine.harnessImplement",
  "harness.repair": "library.workflow.actionLine.harnessRepair",
  "agent.review": "library.workflow.actionLine.agentReview",
  "review.independent": "library.workflow.actionLine.reviewIndependent",
  "agent.freeform": "library.workflow.actionLine.agentFreeform",
  "human.approval": "library.workflow.actionLine.humanApproval",
  "people.tag": "library.workflow.actionLine.peopleTag",
  "workflow.start": "library.workflow.actionLine.workflowStart",
  "http.request": "library.workflow.actionLine.httpRequest",
  "message.send": "library.workflow.actionLine.messageSend",
  "document.write": "library.workflow.actionLine.documentWrite",
  "workflow.stop": "library.workflow.actionLine.workflowStop",
  "quality.check": "library.workflow.actionLine.qualityCheck",
  "delivery.merge": "library.workflow.actionLine.deliveryMerge",
};

/** The name a card carries, for a problem row that names it. */
export function stepName(
  step: TreeStep,
  translate: (key: never, values?: Record<string, string>) => string,
): string {
  if (step.problem === "unknown") {
    return translate("library.editor.card.unknown" as never);
  }
  if (step.problem === "unreadable") {
    return translate("library.editor.card.unreadable" as never);
  }
  if (step.name !== undefined) return step.name;
  const key = ACTION_TITLES[step.uses];
  return key === undefined ? step.uses : translate(key as never);
}

export function stepLine(
  step: TreeStep,
  translate: (key: never, values?: Record<string, string>) => string,
): string | undefined {
  if (step.description !== undefined) return step.description;
  const key = ACTION_LINES[step.uses];
  return key === undefined ? undefined : translate(key as never);
}

export function stepGlyph(step: TreeStep): string | undefined {
  if (step.uses === "agent.freeform" && step.role === "reviewer") {
    return "shield";
  }
  return ACTION_ICONS[step.uses];
}
