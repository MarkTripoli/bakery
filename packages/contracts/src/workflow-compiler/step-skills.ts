import type { WorkflowSemanticDocument } from "./schema.ts";
import { actionsOf } from "./passes/reviewer-inputs.ts";

export function stepSkillsOf(
  document: WorkflowSemanticDocument,
): ReadonlyMap<string, readonly string[]> {
  return new Map(
    actionsOf(document.steps, []).flatMap(({ node, path }) =>
      node.skills === undefined || node.skills.length === 0
        ? []
        : [[path, node.skills] as const]
    ),
  );
}
