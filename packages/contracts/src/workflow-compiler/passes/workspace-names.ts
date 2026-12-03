import type { WorkflowActionNode, WorkflowNode } from "../schema.ts";

export function declaredWorkspaceActions(
  nodes: readonly WorkflowNode[],
): WorkflowActionNode[] {
  const actions: WorkflowActionNode[] = [];
  const visit = (children: readonly WorkflowNode[]): void => {
    for (const node of children) {
      switch (node.kind) {
        case "action":
          if (node.workspace) actions.push(node);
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
        case "route":
          visit(node.seats.map((seat) => seat.step));
          break;
      }
    }
  };
  visit(nodes);
  return actions;
}

export function declaredWorkspaceNames(
  nodes: readonly WorkflowNode[],
): Set<string> {
  return new Set(
    declaredWorkspaceActions(nodes).map((node) => node.workspace!.name),
  );
}

export function namedWorkspaceWriters(
  nodes: readonly WorkflowNode[],
): WorkflowActionNode[] {
  return declaredWorkspaceActions(nodes).filter((node) =>
    node.workspace!.access === "write"
  );
}
