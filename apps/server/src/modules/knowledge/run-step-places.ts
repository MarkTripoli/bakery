import type { PgTransactionClient } from "../../platform/database.ts";
import { loadRepairAllowances } from "../delivery/repair-tries.ts";
import {
  type StepPass,
  withStepPasses,
} from "../workflow-adapter/step-passes.ts";
import {
  type StepReview,
  withStepReviews,
} from "../workflow-adapter/step-reviews.ts";

export type RunStepRef = Readonly<{
  id: string;
  runId: string;
  stepKey: string;
}>;

export type RunStepPlace = Readonly<{
  runStepPasses?: StepPass[];
  runStepReview?: StepReview;
}>;

export async function readRunStepPlaces(
  transaction: PgTransactionClient,
  organizationId: string,
  steps: readonly RunStepRef[],
): Promise<ReadonlyMap<string, RunStepPlace>> {
  const places = new Map<string, RunStepPlace>();
  for (const [runId, inRun] of Map.groupBy(steps, (step) => step.runId)) {
    const input = { organizationId, runId };
    const placed = await withStepReviews(
      transaction,
      input,
      await withStepPasses(transaction, input, inRun),
      () => loadRepairAllowances(transaction, input),
    );
    for (const { id, passes, review } of placed) {
      places.set(id, {
        ...(passes === undefined ? {} : { runStepPasses: passes }),
        ...(review === undefined ? {} : { runStepReview: review }),
      });
    }
  }
  return places;
}
