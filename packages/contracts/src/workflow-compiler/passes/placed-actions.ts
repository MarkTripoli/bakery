import type { WorkflowActionNode, WorkflowNode } from "../schema.ts";
import { childrenOf } from "./review-loop.ts";

export type Placed = Readonly<{ node: WorkflowActionNode; path: string }>;

export function actionsOf(
  nodes: readonly WorkflowNode[],
  prefix: readonly string[],
): Placed[] {
  return nodes.flatMap((node) => {
    const qualified = [...prefix, node.id];
    if (node.kind === "action") return [{ node, path: qualified.join(".") }];
    if (node.kind === "parallel") {
      return node.lanes.flatMap((lane) =>
        actionsOf(lane.steps, [...qualified, lane.id])
      );
    }
    return actionsOf(childrenOf(node), qualified);
  });
}
