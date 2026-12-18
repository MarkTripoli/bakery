import type {
  TeamTemplateTeam,
  TeamWorkflowTemplate,
} from "@bakery/contracts/team-workflow-templates";
import { stepsOfTree, treeOf } from "./workflow-tree.ts";

export type TemplateTeamFilter = "all" | TeamTemplateTeam;
export type TemplateGlyph = "agent" | "ask" | "approval" | "if" | "step";

const PERSON_ACTIONS: ReadonlySet<string> = new Set([
  "human.ask",
  "human.approval",
]);
const GLYPH_LIMIT = 4;

function glyphOf(step: Readonly<Record<string, unknown>>): TemplateGlyph {
  if (step.branch !== undefined) return "if";
  switch (step.uses) {
    case "agent.freeform":
      return "agent";
    case "human.ask":
      return "ask";
    case "human.approval":
      return "approval";
    default:
      return "step";
  }
}

export function templateGlyphs(
  template: TeamWorkflowTemplate,
): readonly TemplateGlyph[] {
  return template.definition.steps.slice(0, GLYPH_LIMIT).map(glyphOf);
}

export function templateStepCount(template: TeamWorkflowTemplate): number {
  return stepsOfTree(treeOf(template.definition)).length;
}

export function templateAsksAPerson(template: TeamWorkflowTemplate): boolean {
  return stepsOfTree(treeOf(template.definition)).some((step) =>
    PERSON_ACTIONS.has(step.uses)
  );
}

export function matchingTemplates(
  templates: readonly TeamWorkflowTemplate[],
  team: TemplateTeamFilter,
  query: string,
  wordsOf: (template: TeamWorkflowTemplate) => string,
): readonly TeamWorkflowTemplate[] {
  const needle = query.trim().toLocaleLowerCase();
  return templates.filter((template) =>
    (team === "all" || template.team === team) &&
    (needle === "" || wordsOf(template).toLocaleLowerCase().includes(needle))
  );
}
