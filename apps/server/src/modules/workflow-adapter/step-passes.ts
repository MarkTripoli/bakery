import {
  buildWorkflowPlan,
  parseStepKey,
  type WorkflowSemanticDocument,
} from "@bakery/contracts/workflow-compiler";
import type { PgTransactionClient } from "../../platform/database.ts";

export type StepPass = {
  loop: "repeat" | "forEach" | "route";
  pass: number;
  max: number;
  deciding?: true;
};

type Keyed = Readonly<{ stepKey: string | null }>;

const inLoop = (stepKey: string | null): stepKey is string =>
  stepKey?.includes("@") ?? false;

function asDeciding(passes: StepPass[]): StepPass[] {
  return passes.map((pass, index) =>
    pass.loop === "route" && index === passes.length - 1
      ? { ...pass, deciding: true }
      : pass
  );
}

export function stepPassesOf(
  snapshot: unknown,
  deciding: ReadonlySet<string> = new Set(),
): (stepKey: string | null) => StepPass[] {
  const document = (snapshot as { runtime?: { document?: unknown } } | null)
    ?.runtime?.document;
  if (typeof document !== "object" || document === null) return () => [];
  const plan = buildWorkflowPlan(document as WorkflowSemanticDocument);
  const loops = new Map(
    plan.steps.map((step) => [step.qualifiedId, step.loops]),
  );
  return (stepKey) => {
    if (!inLoop(stepKey)) return [];
    const { qualifiedId, iterationPath } = parseStepKey(stepKey);
    const enclosing = loops.get(qualifiedId);
    if (enclosing?.length !== iterationPath.length) return [];
    const passes: StepPass[] = enclosing.map((loop, index) => ({
      loop: loop.kind,
      pass: iterationPath[index]!,
      max: loop.max,
    })).filter((pass) => pass.pass > 0);
    return deciding.has(stepKey) ? asDeciding(passes) : passes;
  };
}

export async function withStepPasses<Item extends Keyed>(
  transaction: Pick<PgTransactionClient, "query">,
  input: Readonly<{ organizationId: string; runId: string }>,
  items: readonly Item[],
): Promise<(Item & { passes?: StepPass[] })[]> {
  if (!items.some((item) => inLoop(item.stepKey))) return [...items];
  const row = (await transaction.query<{ snapshot: unknown }>(
    `select snapshot from bakery.workflow_runs
      where organization_id = $1 and id = $2`,
    [input.organizationId, input.runId],
  )).rows[0];
  const decided = await transaction.query<{ stepKey: string }>(
    `select distinct step_key as "stepKey" from bakery.run_steps
      where organization_id = $1 and run_id = $2
        and input->'route'->'deciding' = 'true'::jsonb`,
    [input.organizationId, input.runId],
  );
  const passesOf = stepPassesOf(
    row?.snapshot,
    new Set(decided.rows.map((step) => step.stepKey)),
  );
  return items.map((item) => {
    const passes = passesOf(item.stepKey);
    return passes.length === 0 ? item : { ...item, passes };
  });
}
