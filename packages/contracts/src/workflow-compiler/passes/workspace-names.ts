import type { WorkflowNode } from "../schema.ts";

export function declaredWorkspaceNames(
  nodes: readonly WorkflowNode[],
): Set<string> {
  const names = new Set<string>();
  const visit = (children: readonly WorkflowNode[]): void => {
    for (const node of children) {
      switch (node.kind) {
        case "action":
          if (node.workspace) names.add(node.workspace.name);
          break;
        case "wait":
          break;
        case "sequence":
        case "forEach":
          visit(node.steps);
          break;
        case "branch":
          visit(node.then);
          visit(node.else);
          break;
        case "repeat":
          if (node.seed.form === "sequence") visit(node.seed.steps);
          visit(node.steps);
          break;
        case "parallel":
          for (const lane of node.lanes) visit(lane.steps);
          break;
      }
    }
  };
  visit(nodes);
  return names;
}
