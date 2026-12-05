import {
  buildWorkflowPlan,
  parseStepKey,
  type WorkflowSemanticDocument,
} from "@bakery/contracts/workflow-compiler";
import type { PgTransactionClient } from "../../platform/database.ts";

export type RunStage = "plan" | "implement" | "review";

const BUILD_ACTION = "harness.implement";

const STAGE_OF_ACTION: ReadonlyMap<string, RunStage> = new Map([
  [BUILD_ACTION, "implement"],
  ["harness.repair", "implement"],
  ["review.independent", "review"],
]);

function actionsByStep(
  snapshot: unknown,
): ReadonlyMap<string, string> | undefined {
  const document = (snapshot as { runtime?: { document?: unknown } } | null)
    ?.runtime?.document;
  if (typeof document !== "object" || document === null) return undefined;
  try {
    return new Map(
      buildWorkflowPlan(document as WorkflowSemanticDocument).steps.flatMap(
        (step) => step.action ? [[step.qualifiedId, step.action] as const] : [],
      ),
    );
  } catch {
    return undefined;
  }
}

export function runStageOf(
  snapshot: unknown,
  newestFirst: readonly string[],
): RunStage | undefined {
  const actions = actionsByStep(snapshot);
  if (actions === undefined) return undefined;
  if (![...actions.values()].includes(BUILD_ACTION)) return undefined;
  for (const stepKey of newestFirst) {
    const action = actions.get(parseStepKey(stepKey).qualifiedId);
    const stage = action === undefined
      ? undefined
      : STAGE_OF_ACTION.get(action);
    if (stage !== undefined) return stage;
  }
  return "plan";
}

export async function readRunStage(
  transaction: Pick<PgTransactionClient, "query">,
  input: Readonly<{ organizationId: string; runId: string }>,
): Promise<{ stage?: RunStage }> {
  const run = (await transaction.query<{ snapshot: unknown }>(
    `select snapshot from bakery.workflow_runs
      where organization_id = $1 and id = $2`,
    [input.organizationId, input.runId],
  )).rows[0];
  const reached = await transaction.query<{ stepKey: string }>(
    `select step_key as "stepKey" from bakery.run_steps
      where organization_id = $1 and run_id = $2 and status <> 'skipped'
      order by position desc, id desc`,
    [input.organizationId, input.runId],
  );
  const stage = runStageOf(
    run?.snapshot,
    reached.rows.map((step) => step.stepKey),
  );
  return stage === undefined ? {} : { stage };
}
