import { reviewLoopFromSnapshot } from "@bakery/persistence/repository-admission";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  loadRepairAllowances,
  loadStepOutputs,
  readLatestDecision,
} from "./review-store.ts";
import {
  loopItemOf,
  loopSnapshotOf,
  planDeliveryFrom,
} from "./plan-run-view.ts";
import { planReviewRepeatKey } from "../review-loop/limits.ts";
import type { PlanHostFacts } from "../workflow-adapter/bakery-postgres-store.ts";
import { planRuntimeFromSnapshot } from "../workflow-adapter/plan-state.ts";
import { repeatKeyInLoopItem } from "../workflow-adapter/step-passes.ts";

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
  const declared = planReviewRepeatKey(document);
  if (declared === null) return false;
  const reviewed = await transaction.query<{ step_key: string }>(
    `select step.step_key from bakery.review_cycles cycle
       join bakery.run_steps step
         on step.organization_id = cycle.organization_id
        and step.id = cycle.run_step_id
      where cycle.organization_id = $1 and cycle.id = $2`,
    [organizationId, reviewCycleId],
  );
  const item = loopItemOf(run.runSnapshot, reviewed.rows[0]?.step_key ?? null);
  const failed = await transaction.query(
    `select 1 from bakery.run_steps
      where organization_id = $1 and run_id = $2
        and status in ('failed', 'timed_out') and starts_with(step_key, $3)
      limit 1`,
    [organizationId, runId, `${repeatKeyInLoopItem(item, declared)}@`],
  );
  return failed.rows.length > 0;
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
    return Object.keys(limitExtras).length === 0
      ? {}
      : { repeatExtra: limitExtras };
  }
  const latest = await readLatestDecision(transaction, {
    organizationId,
    runId,
  });
  if (latest?.decision === "stop") return { halt: PLAN_DELIVERY_STOPPED_CODE };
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
    ...(delivery === undefined
      ? {}
      : { delivery: delivery as PlanHostFacts["delivery"] }),
    ...(Object.keys(repeatExtra).length === 0 ? {} : { repeatExtra }),
  };
}
