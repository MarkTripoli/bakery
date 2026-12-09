import {
  BUILT_IN_ARTIFACT_KINDS,
  isWriterPrivateKind,
} from "../../artifact-kinds.ts";
import { type DiagnosticCollector, pointerOf } from "../diagnostics.ts";
import { documentOutputSlot } from "../document-slots.ts";
import type {
  WorkflowActionNode,
  WorkflowNode,
  WorkflowSemanticDocument,
} from "../schema.ts";
import { childrenOf } from "./review-loop.ts";
import type { NodeLocations } from "./shape.ts";

export function isReviewerAction(
  node: Pick<WorkflowActionNode, "action" | "role" | "requires">,
): boolean {
  return node.action === "review.independent" || node.role === "reviewer" ||
    node.requires.includes("reviewer");
}

type Placed = Readonly<{ node: WorkflowActionNode; path: string }>;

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

function writerPrivateOutputs(placed: readonly Placed[]): ReadonlySet<string> {
  return new Set(
    placed.flatMap(({ node, path }) => {
      const slot = documentOutputSlot(node.action, node.outputs);
      const kind = BUILT_IN_ARTIFACT_KINDS.get(node.outputs?.[0]?.kind ?? "");
      return slot !== undefined && isWriterPrivateKind(kind)
        ? [`${path}.outputs.${slot}`]
        : [];
    }),
  );
}

export function isReviewerStep(
  document: WorkflowSemanticDocument,
  qualifiedId: string,
): boolean {
  return actionsOf(document.steps, []).some(({ node, path }) =>
    path === qualifiedId && isReviewerAction(node)
  );
}

export function checkReviewerInputs(
  document: WorkflowSemanticDocument,
  locations: NodeLocations,
  collector: DiagnosticCollector,
): void {
  const placed = actionsOf(document.steps, []);
  const forbidden = [...writerPrivateOutputs(placed)];
  if (forbidden.length === 0) return;
  for (const { node } of placed.filter(({ node }) => isReviewerAction(node))) {
    node.inputs?.forEach((slot, index) => {
      if (slot.from.kind !== "ref" || slot.from.root !== "step") return;
      const read = slot.from.path.join(".");
      if (
        forbidden.some((output) =>
          read === output || read.startsWith(`${output}.`)
        )
      ) {
        collector.add(
          pointerOf([...locations.get(node) ?? [], "inputs", index, "from"]),
          "review_input_forbidden",
        );
      }
    });
  }
}
