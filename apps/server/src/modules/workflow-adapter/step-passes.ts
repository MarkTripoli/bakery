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
};

type Keyed = Readonly<{ stepKey: string | null }>;

const inLoop = (stepKey: string | null): stepKey is string =>
  stepKey?.includes("@") ?? false;

export function stepPassesOf(
  snapshot: unknown,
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
    return enclosing.map((loop, index) => ({
      loop: loop.kind,
      pass: iterationPath[index]!,
      max: loop.max,
    })).filter((pass) => pass.pass > 0);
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
  const passesOf = stepPassesOf(row?.snapshot);
  return items.map((item) => {
    const passes = passesOf(item.stepKey);
    return passes.length === 0 ? item : { ...item, passes };
  });
}
