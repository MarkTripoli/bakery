import {
  type DocumentPhase,
  DocumentPhaseSchema,
} from "@bakery/contracts/artifact-kinds";
import {
  buildWorkflowPlan,
  parseStepKey,
  routeExits,
  type WorkflowSemanticDocument,
} from "@bakery/contracts/workflow-compiler";
import type { PgTransactionClient } from "../../platform/database.ts";

export type StepPass = {
  loop: "repeat" | "forEach" | "route";
  pass: number;
  max: number;
  deciding?: true;
  gatedFor?: string;
  gatedForExit?: true;
  phase?: DocumentPhase;
};

type PhasesByStep = ReadonlyMap<string, DocumentPhase>;

export const itemOf = (stepKey: string, loop: string) =>
  stepKey.split(".").slice(0, loop.split(".").length).join(".");

export function repeatKeyInLoopItem(item: string, repeatKey: string): string {
  if (item === "") return repeatKey;
  const inside = repeatKey.split(".").slice(item.split(".").length);
  return [item, ...inside].join(".");
}

type Keyed = Readonly<{ stepKey: string | null }>;

const inLoop = (stepKey: string | null): stepKey is string =>
  stepKey?.includes("@") ?? false;

function onLastRoutePass(
  passes: StepPass[],
  mark: Partial<StepPass>,
): StepPass[] {
  return passes.map((pass, index) =>
    pass.loop === "route" && index === passes.length - 1
      ? { ...pass, ...mark }
      : pass
  );
}

export function stepPassesOf(
  snapshot: unknown,
  marks: Readonly<{
    deciding?: ReadonlySet<string>;
    gatedFor?: ReadonlyMap<string, string>;
    builtPhases?: PhasesByStep;
  }> = {},
): (stepKey: string | null) => StepPass[] {
  const document = (snapshot as { runtime?: { document?: unknown } } | null)
    ?.runtime?.document;
  if (typeof document !== "object" || document === null) return () => [];
  const plan = buildWorkflowPlan(document as WorkflowSemanticDocument);
  const exitsOf = routeExits(document as WorkflowSemanticDocument);
  const heads = (stepKey: string, target: string) => {
    const route = parseStepKey(stepKey).qualifiedId.split(".").slice(0, -1)
      .join(".");
    return exitsOf.get(route)?.has(target) ?? false;
  };
  const loops = new Map(
    plan.steps.map((step) => [step.qualifiedId, step.loops]),
  );
  const placed = (stepKey: string) => {
    const { qualifiedId, iterationPath } = parseStepKey(stepKey);
    const enclosing = loops.get(qualifiedId);
    return enclosing?.length === iterationPath.length
      ? { enclosing, iterationPath }
      : { enclosing: [], iterationPath };
  };
  const phases = new Map(
    [...marks.builtPhases ?? []].flatMap(([stepKey, phase]) => {
      const each = placed(stepKey).enclosing.findLast((loop) =>
        loop.kind === "forEach"
      );
      return each === undefined
        ? []
        : [[itemOf(stepKey, each.repeat), phase] as const];
    }),
  );
  return (stepKey) => {
    if (!inLoop(stepKey)) return [];
    const { enclosing, iterationPath } = placed(stepKey);
    const passes = enclosing.map((loop, index): StepPass => {
      const phase = loop.kind === "forEach"
        ? phases.get(itemOf(stepKey, loop.repeat))
        : undefined;
      return {
        loop: loop.kind,
        pass: iterationPath[index]!,
        max: loop.max,
        ...(phase === undefined ? {} : { phase }),
      };
    }).filter((pass) => pass.pass > 0);
    const gatedFor = marks.gatedFor?.get(stepKey);
    const marked = marks.deciding?.has(stepKey)
      ? onLastRoutePass(passes, { deciding: true })
      : passes;
    return gatedFor === undefined ? marked : onLastRoutePass(
      marked,
      heads(stepKey, gatedFor)
        ? { gatedFor, gatedForExit: true }
        : { gatedFor },
    );
  };
}

async function readBuiltPhases(
  transaction: Pick<PgTransactionClient, "query">,
  input: Readonly<{ organizationId: string; runId: string }>,
): Promise<PhasesByStep> {
  const built = await transaction.query<{ stepKey: string; phase: unknown }>(
    `select step.step_key as "stepKey", job.input -> 'phase' as phase
       from bakery.run_steps step
       join bakery.jobs job
         on job.organization_id = step.organization_id
        and job.run_step_id = step.id
      where step.organization_id = $1 and step.run_id = $2
        and job.input -> 'phase' is not null`,
    [input.organizationId, input.runId],
  );
  return new Map(built.rows.flatMap(({ stepKey, phase }) => {
    const parsed = DocumentPhaseSchema.safeParse(phase);
    return parsed.success ? [[stepKey, parsed.data] as const] : [];
  }));
}

export async function readCurrentPhase(
  transaction: Pick<PgTransactionClient, "query">,
  input: Readonly<{ organizationId: string; runId: string }>,
): Promise<{ currentPhase?: DocumentPhase }> {
  const newest = await transaction.query<{ stepKey: string }>(
    `select step_key as "stepKey" from bakery.run_steps
      where organization_id = $1 and run_id = $2
      order by position desc, id desc
      limit 1`,
    [input.organizationId, input.runId],
  );
  const [step] = await withStepPasses(transaction, input, newest.rows);
  const phase = step?.passes?.find((pass) => pass.phase !== undefined)?.phase;
  return phase === undefined ? {} : { currentPhase: phase };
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
  const gated = await transaction.query<{ stepKey: string; gatedFor: string }>(
    `select distinct step_key as "stepKey",
            input->'route'->>'gatedFor' as "gatedFor"
       from bakery.run_steps
      where organization_id = $1 and run_id = $2
        and input->'route'->>'gatedFor' is not null`,
    [input.organizationId, input.runId],
  );
  const passesOf = stepPassesOf(row?.snapshot, {
    deciding: new Set(decided.rows.map((step) => step.stepKey)),
    gatedFor: new Map(gated.rows.map((step) => [step.stepKey, step.gatedFor])),
    builtPhases: await readBuiltPhases(transaction, input),
  });
  return items.map((item) => {
    const passes = passesOf(item.stepKey);
    return passes.length === 0 ? item : { ...item, passes };
  });
}
