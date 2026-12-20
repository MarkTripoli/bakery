import { reviewLoopFromSnapshot } from "@bakery/persistence/repository-admission";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  loadRepairAllowances,
  loadStepOutputs,
  readLatestDecision,
} from "./review-store.ts";
import {
  isInLoopItem,
  loopItemOf,
  loopSnapshotOf,
  planDeliveryFrom,
} from "./plan-run-view.ts";
import { readRunRecord } from "./run-decisions.ts";
import {
  REVIEW_STOP_OPERATION,
  VERDICT_STOP_OPERATION,
} from "./finalize-review.ts";
import { reviewRepairLoopMembership } from "../review-loop/limits.ts";
import type { PlanHostFacts } from "../workflow-adapter/bakery-postgres-store.ts";
import { planRuntimeFromSnapshot } from "../workflow-adapter/plan-state.ts";

/** The failure code a plan run ends with when its review loop recorded a stop. */
export const PLAN_DELIVERY_STOPPED_CODE = "delivery_loop_stopped";

export const PLAN_REPAIR_FAILED_CODE = "delivery_repair_failed";

export const LIMIT_DECISION_SUBJECT_KIND = "workflow_run";

async function loadLimitExtras(
  transaction: PgTransactionClient,
  run: { readonly organizationId: string; readonly runId: string },
): Promise<Record<string, number>> {
  const decisions = await transaction.query<
    { detail: { repeatKey?: unknown; addedTries?: unknown } | null }
  >(
    `select detail from bakery.decisions_ledger
      where organization_id = $1 and subject_kind = $2 and subject_id = $3
        and kind = 'limit_change'
      order by decided_at, id`,
    [run.organizationId, LIMIT_DECISION_SUBJECT_KIND, run.runId],
  );
  const extras: Record<string, number> = {};
  for (const { detail } of decisions.rows) {
    if (
      typeof detail?.repeatKey === "string" &&
      typeof detail.addedTries === "number"
    ) {
      extras[detail.repeatKey] = (extras[detail.repeatKey] ?? 0) +
        detail.addedTries;
    }
  }
  return extras;
}

const REVIEW_JOB_STOP_REASONS: ReadonlySet<string> = new Set([
  "reviewer_unavailable",
  "review_failed",
]);

const REVIEW_STOP_OPERATIONS = [
  REVIEW_STOP_OPERATION,
  VERDICT_STOP_OPERATION,
] as const;

async function stopAnsweredByRetry(
  transaction: PgTransactionClient,
  run: { readonly organizationId: string; readonly runId: string },
  decisionId: string,
): Promise<boolean> {
  const answered = await transaction.query<{ answered: boolean }>(
    `select exists (
       select 1
         from bakery.audit_events stop
         join bakery.run_steps step
           on step.organization_id = stop.organization_id
          and step.id::text = stop.details ->> 'runStepId'
        where stop.organization_id = $1
          and stop.operation = any($4::text[])
          and stop.details ->> 'runId' = $2::text
          and stop.details ->> 'decisionId' = $3::text
          and step.run_id = $2::uuid
          and step.iteration < 0
     ) as answered`,
    [run.organizationId, run.runId, decisionId, REVIEW_STOP_OPERATIONS],
  );
  return answered.rows[0]?.answered === true;
}

async function repairRoundFailed(
  transaction: PgTransactionClient,
  run: {
    readonly organizationId: string;
    readonly runId: string;
    readonly runSnapshot: unknown;
  },
  reviewCycleId: string | null,
): Promise<boolean> {
  const { organizationId, runId } = run;
  const { document } = await planRuntimeFromSnapshot(run.runSnapshot);
  const inRepairLoop = reviewRepairLoopMembership(document);
  const reviewed = await transaction.query<{ step_key: string }>(
    `select step.step_key from bakery.review_cycles cycle
       join bakery.run_steps step
         on step.organization_id = cycle.organization_id
        and step.id = cycle.run_step_id
      where cycle.organization_id = $1 and cycle.id = $2`,
    [organizationId, reviewCycleId],
  );
  const item = loopItemOf(run.runSnapshot, reviewed.rows[0]?.step_key ?? null);
  const failed = await transaction.query<{ step_key: string }>(
    `select step_key from bakery.run_steps
      where organization_id = $1 and run_id = $2
        and iteration >= 0
        and status in ('failed', 'timed_out')`,
    [organizationId, runId],
  );
  return failed.rows.some(({ step_key }) =>
    isInLoopItem(item, step_key) && inRepairLoop(step_key)
  );
}

/** The host's facts about one plan run, for the engine's next decision. */
export async function readPlanHost(
  transaction: PgTransactionClient,
  run: {
    readonly organizationId: string;
    readonly runId: string;
    readonly runSnapshot: unknown;
  },
): Promise<PlanHostFacts> {
  const { organizationId, runId } = run;
  const limitExtras = await loadLimitExtras(transaction, run);
  if (reviewLoopFromSnapshot(run.runSnapshot) === null) {
    return {
      ...await readRunRecord(transaction, run),
      ...(Object.keys(limitExtras).length === 0
        ? {}
        : { repeatExtra: limitExtras }),
    };
  }
  const latest = await readLatestDecision(transaction, {
    organizationId,
    runId,
  });
  const reviewJobStop = latest !== null && latest.decision === "stop" &&
    REVIEW_JOB_STOP_REASONS.has(latest.reason);
  const answered = reviewJobStop &&
    await stopAnsweredByRetry(transaction, run, latest.id);
  const stopped = latest?.decision === "stop" && !answered;
  if (
    stopped &&
    (reviewJobStop || latest.reason === "repair_cycles_exhausted")
  ) {
    return { halt: PLAN_DELIVERY_STOPPED_CODE };
  }
  if (
    latest?.decision === "repair" &&
    await repairRoundFailed(transaction, run, latest.reviewCycleId)
  ) return { halt: PLAN_REPAIR_FAILED_CODE };
  const snapshot = await loopSnapshotOf(transaction, {
    organizationId,
    runId,
    snapshot: run.runSnapshot,
  });
  const stepOutputs = await loadStepOutputs(transaction, {
    organizationId,
    runId,
  });
  const delivery = planDeliveryFrom(snapshot, stepOutputs);
  const repeatExtra: Record<string, number> = { ...limitExtras };
  for (
    const allowance of await loadRepairAllowances(transaction, {
      organizationId,
      runId,
    })
  ) {
    repeatExtra[allowance.repeatKey] = (repeatExtra[allowance.repeatKey] ?? 0) +
      allowance.addedTries;
  }
  return {
    ...await readRunRecord(transaction, run),
    ...(stopped
      ? { halt: PLAN_DELIVERY_STOPPED_CODE, haltYieldsToDecisionStop: true }
      : {}),
    ...(delivery === undefined
      ? {}
      : { delivery: delivery as PlanHostFacts["delivery"] }),
    ...(Object.keys(repeatExtra).length === 0 ? {} : { repeatExtra }),
  };
}
