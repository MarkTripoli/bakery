import {
  buildWorkflowPlan,
  parseStepKey,
  type WorkflowSemanticDocument,
} from "@bakery/contracts/workflow-compiler";
import type { PgTransactionClient } from "../../platform/database.ts";

export type RunStage = "plan" | "implement" | "review";

export type PlanSignoff = "needed" | "approved";

export type ReachedStep = Readonly<{
  stepKey: string;
  status: string;
  decision: string | null;
}>;

const BUILD_ACTION = "harness.implement";
const SIGNOFF_ACTION = "human.approval";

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

function skippedSignoffsByChoice(snapshot: unknown): boolean {
  return (snapshot as { inputs?: { gates?: unknown } } | null)?.inputs
    ?.gates === "none";
}

export function planSignoffOf(
  snapshot: unknown,
  newestFirst: readonly ReachedStep[],
): PlanSignoff | undefined {
  const actions = actionsByStep(snapshot);
  if (actions === undefined) return undefined;
  const ordered = [...actions];
  const build = ordered.findIndex(([, action]) => action === BUILD_ACTION);
  if (build < 0) return undefined;
  const reached = newestFirst.map((step) => ({
    ...step,
    id: parseStepKey(step.stepKey).qualifiedId,
  }));
  const building = reached.some((step) =>
    step.status !== "skipped" && actions.get(step.id) === BUILD_ACTION
  );
  const unreachedApply = !building && !skippedSignoffsByChoice(snapshot);
  // A sign-off that sends the document back is followed, in the same group, by
  // the approval of the document written again. The group stands or falls on
  // its newest answer: the first approval's "request changes" is not the final
  // word once the second one is approved, and an approval that was never needed
  // is not a missing one.
  const groupOf = (id: string) => id.split(".")[0]!;
  const groups = new Map<string, string[]>();
  for (const [id, action] of ordered.slice(0, build)) {
    if (action !== SIGNOFF_ACTION) continue;
    groups.set(groupOf(id), [...(groups.get(groupOf(id)) ?? []), id]);
  }
  const approved = [...groups.values()].flatMap((members) => {
    const latest = reached.find((step) => members.includes(step.id));
    if (latest === undefined) return unreachedApply ? [false] : [];
    if (latest.status === "skipped") return [];
    return [latest.status === "completed" && latest.decision === "approve"];
  });
  if (approved.length === 0) return undefined;
  return approved.every(Boolean) ? "approved" : "needed";
}

export async function readRunStage(
  transaction: Pick<PgTransactionClient, "query">,
  input: Readonly<{ organizationId: string; runId: string }>,
): Promise<{ stage?: RunStage; planSignoff?: PlanSignoff }> {
  const run = (await transaction.query<{ snapshot: unknown }>(
    `select snapshot from bakery.workflow_runs
      where organization_id = $1 and id = $2`,
    [input.organizationId, input.runId],
  )).rows[0];
  const reached = await transaction.query<ReachedStep>(
    `select step_key as "stepKey", status, output ->> 'decision' as decision
       from bakery.run_steps
      where organization_id = $1 and run_id = $2
      order by position desc, id desc`,
    [input.organizationId, input.runId],
  );
  const stage = runStageOf(
    run?.snapshot,
    reached.rows.flatMap((step) =>
      step.status === "skipped" ? [] : [step.stepKey]
    ),
  );
  if (stage === undefined) return {};
  const planSignoff = planSignoffOf(run?.snapshot, reached.rows);
  return planSignoff === undefined ? { stage } : { stage, planSignoff };
}
