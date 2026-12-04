import {
  buildWorkflowPlan,
  parseStepKey,
  type WorkflowSemanticDocument,
} from "@bakery/contracts/workflow-compiler";
import type { PgTransactionClient } from "../../platform/database.ts";
import { repeatKeyInLoopItem } from "../delivery/plan-run-view.ts";
import { loadRepairAllowances } from "../delivery/review-store.ts";
import {
  REVIEW_ACTION,
  reviewerStepsAmong,
} from "../knowledge/reviewer-isolation.ts";
import { itemOf, type StepPass } from "./step-passes.ts";

export type StepPhaseRound = {
  round: number;
  maxRounds: number;
  startedAt: string | null;
  passed: boolean;
};

export type StepReview = { phaseRound?: StepPhaseRound };

type Listed = Readonly<{ id: string; stepKey: string | null }> & {
  passes?: StepPass[];
};

type RunStepRow = {
  id: string;
  step_key: string;
  started_at: Date | null;
  action: string | null;
  proceeded: boolean;
};

type GrantedTries = Readonly<{ repeatKey: string; addedTries: number }>;

function phaseRoundsOf(
  snapshot: unknown,
  steps: readonly RunStepRow[],
  granted: readonly GrantedTries[],
) {
  const document = (snapshot as { runtime?: { document?: unknown } } | null)
    ?.runtime?.document;
  if (typeof document !== "object" || document === null) {
    return () => undefined;
  }
  const plan = buildWorkflowPlan(document as WorkflowSemanticDocument);
  return (item: Listed): StepPhaseRound | undefined => {
    const row = steps.find((step) => step.id === item.id);
    if (row?.action !== REVIEW_ACTION) return undefined;
    const passes = item.passes ?? [];
    const eachAt = passes.findLastIndex((pass) => pass.phase !== undefined);
    if (eachAt < 0) return undefined;
    const { qualifiedId } = parseStepKey(row.step_key);
    const loops = plan.steps.find((step) => step.qualifiedId === qualifiedId)
      ?.loops ?? [];
    const each = loops.findLast((loop) => loop.kind === "forEach");
    if (each === undefined) return undefined;
    const phase = itemOf(row.step_key, each.repeat);
    const grantedFor = (repeat: string) => {
      const repeatKey = repeatKeyInLoopItem(phase, repeat);
      return granted.filter((tries) => tries.repeatKey === repeatKey)
        .reduce((total, tries) => total + tries.addedTries, 0);
    };
    const repairs = plan.steps.filter((step) => step.action === REVIEW_ACTION)
      .flatMap((step) => {
        const at = step.loops.findIndex((loop) => loop.repeat === each.repeat);
        return at < 0
          ? []
          : step.loops.slice(at + 1).filter((loop) => loop.kind === "repeat")
            .map((loop) => loop.max + grantedFor(loop.repeat));
      });
    const starts = steps.flatMap((step) =>
      itemOf(step.step_key, each.repeat) === phase && step.started_at !== null
        ? [step.started_at.getTime()]
        : []
    );
    return {
      round: 1 +
        (passes.slice(eachAt + 1).find((pass) => pass.loop === "repeat")
          ?.pass ?? 0),
      maxRounds: 1 + Math.max(0, ...repairs),
      startedAt: starts.length === 0
        ? null
        : new Date(Math.min(...starts)).toISOString(),
      passed: row.proceeded,
    };
  };
}

export async function withStepReviews<Item extends Listed>(
  transaction: Pick<PgTransactionClient, "query">,
  input: Readonly<{ organizationId: string; runId: string }>,
  items: readonly Item[],
): Promise<(Item & { review?: StepReview })[]> {
  const steps = (await transaction.query<RunStepRow>(
    `select step.id, step.step_key, step.started_at, job.action,
            exists (
              select 1 from bakery.review_cycles cycle
              join bakery.delivery_decisions decision
                on decision.organization_id = cycle.organization_id
               and decision.review_cycle_id = cycle.id
             where cycle.organization_id = step.organization_id
               and cycle.run_step_id = step.id
               and decision.decision = 'proceed'
            ) as proceeded
       from bakery.run_steps step
       left join bakery.jobs job
         on job.organization_id = step.organization_id
        and job.run_step_id = step.id
      where step.organization_id = $1 and step.run_id = $2`,
    [input.organizationId, input.runId],
  )).rows;
  if (steps.every((step) => step.action === null)) return [...items];
  const run = (await transaction.query<
    { snapshot: unknown; definition: unknown }
  >(
    `select run.snapshot, version.normalized_spec as definition
       from bakery.workflow_runs run
       left join bakery.workflow_versions version
         on version.organization_id = run.organization_id
        and version.id = run.workflow_version_id
      where run.organization_id = $1 and run.id = $2`,
    [input.organizationId, input.runId],
  )).rows[0];
  const reviewers = new Set(
    (await reviewerStepsAmong(steps, run?.definition ?? null)).map((step) =>
      step.id
    ),
  );
  const phaseRoundOf = phaseRoundsOf(
    run?.snapshot,
    steps,
    await loadRepairAllowances(transaction, input),
  );
  return items.map((item) => {
    if (!reviewers.has(item.id)) return item;
    const phaseRound = phaseRoundOf(item);
    return {
      ...item,
      review: phaseRound === undefined ? {} : { phaseRound },
    };
  });
}
