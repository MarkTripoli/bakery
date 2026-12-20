import {
  buildWorkflowPlan,
  parseStepKey,
  type WorkflowPlan,
  type WorkflowSemanticDocument,
} from "@bakery/contracts/workflow-compiler";
import { REVIEW_LOOP_LIMITS } from "@bakery/contracts/review-evidence";
import type { ReviewLoopLimits } from "@bakery/persistence/repository-admission";

const REVIEW_ACTION = "review.independent";

/**
 * The repeats around a step's body: the loops whose tries are repair cycles.
 * A forEach around a review walks a list; its bound is a count of items, not
 * of tries, so it neither sets the cycle bound nor takes an allowance.
 */
const repairLoops = (step: WorkflowPlan["steps"][number]) =>
  step.loops.filter((loop) => loop.kind === "repeat" && !loop.seed);

/** The bounds to freeze into a plan run's snapshot, or `null` when the plan has no review. */
export function planReviewLoopLimits(
  document: WorkflowSemanticDocument,
): ReviewLoopLimits | null {
  const reviews = buildWorkflowPlan(document).steps.filter((step) =>
    step.kind === "action" && step.action === REVIEW_ACTION
  );
  if (reviews.length === 0) return null;
  const repeats = reviews.flatMap((step) =>
    repairLoops(step).map((loop) => loop.max)
  );
  const maxRepairCycles = repeats.length === 0 ? 0 : Math.min(
    Math.max(...repeats),
    REVIEW_LOOP_LIMITS.maxRepairCyclesCeiling,
  );
  return {
    maxRepairCycles,
    maxLoopDurationMs: document.limits.wallClockMs,
    maxFindings: REVIEW_LOOP_LIMITS.maxFindings,
  };
}

const reviewRepairLoops = (document: WorkflowSemanticDocument) =>
  buildWorkflowPlan(document).steps.filter((step) =>
    step.kind === "action" && step.action === REVIEW_ACTION
  ).flatMap(repairLoops);

export function reviewRepairLoopMembership(
  document: WorkflowSemanticDocument,
): (stepKey: string) => boolean {
  const prefixes = reviewRepairLoops(document).map((loop) => `${loop.repeat}.`);
  return (stepKey) => {
    const { qualifiedId } = parseStepKey(stepKey);
    return prefixes.some((prefix) => qualifiedId.startsWith(prefix));
  };
}

/**
 * The step key of the repeat a plan's review sits in (the one with the largest
 * bound, as in {@link planReviewLoopLimits}), or `null` when the review sits in
 * no repeat. It names the repeat whose bound an allowance of more tries raises.
 */
export function planReviewRepeatKey(
  document: WorkflowSemanticDocument,
): string | null {
  const loops = reviewRepairLoops(document);
  if (loops.length === 0) return null;
  return loops.reduce((best, loop) => loop.max > best.max ? loop : best).repeat;
}

type JsonNode = Readonly<Record<string, unknown>>;

const isNode = (value: unknown): value is JsonNode =>
  typeof value === "object" && value !== null;

function nodesOf(value: unknown, kind: string): JsonNode[] {
  if (!isNode(value)) return [];
  const own = value["kind"] === kind ? [value] : [];
  return [
    ...own,
    ...Object.values(value).flatMap((child) => nodesOf(child, kind)),
  ];
}

const stepPaths = (value: unknown): string[] =>
  nodesOf(value, "ref").flatMap((ref) =>
    ref["root"] === "step" && Array.isArray(ref["path"])
      ? [ref["path"].join(".")]
      : []
  );

export function verdictRepairedByWorkflow(
  document: WorkflowSemanticDocument,
  stepKey: string,
): boolean {
  const { qualifiedId } = parseStepKey(stepKey);
  return nodesOf(document.steps, "repeat").some((repeat) =>
    stepPaths([
      (repeat["seed"] as JsonNode | undefined)?.["currentCandidate"],
      repeat["currentCandidate"],
    ]).some((path) =>
      path === qualifiedId || path.startsWith(`${qualifiedId}.`)
    )
  );
}
