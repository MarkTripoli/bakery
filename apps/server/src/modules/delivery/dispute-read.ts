import type { PgTransactionClient } from "../../platform/database.ts";
import { loopItemOf, loopSnapshotOf } from "./plan-run-view.ts";
import { latestRepairOfItem } from "./repair-disputes.ts";

type DisputeRow = {
  run_id: string;
  snapshot: unknown;
  review_step_key: string;
  fingerprint: string;
  finding_body: string;
  review_artifact_id: string | null;
};

export type DeliveryDispute = Readonly<{
  findingBody: string;
  reviewArtifactId: string | null;
  fixReportArtifactId: string | null;
}>;

export async function reviewStoppedOnDispute(
  transaction: PgTransactionClient,
  organizationId: string,
  runStepId: string,
): Promise<boolean> {
  const found = await transaction.query(
    `select 1
       from bakery.review_cycles cycle
       join bakery.delivery_decisions decision
         on decision.organization_id = cycle.organization_id
        and decision.review_cycle_id = cycle.id
      where cycle.organization_id = $1 and cycle.run_step_id = $2
        and decision.reason = 'dispute_upheld'
      limit 1`,
    [organizationId, runStepId],
  );
  return found.rows.length > 0;
}

export async function loadDeliveryDispute(
  transaction: PgTransactionClient,
  organizationId: string,
  decisionId: string,
): Promise<DeliveryDispute | null> {
  const blocking = await transaction.query<DisputeRow>(
    `select decision.run_id, run.snapshot,
            review_step.step_key as review_step_key,
            blocking.fingerprint, finding.body as finding_body,
            review_step.output #>> '{document,artifactId}' as review_artifact_id
       from bakery.delivery_decisions decision
       join bakery.workflow_runs run
         on run.organization_id = decision.organization_id
        and run.id = decision.run_id
       join bakery.review_cycles cycle
         on cycle.organization_id = decision.organization_id
        and cycle.id = decision.review_cycle_id
       join bakery.run_steps review_step
         on review_step.organization_id = cycle.organization_id
        and review_step.id = cycle.run_step_id
      cross join lateral jsonb_array_elements_text(
         decision.blocking_fingerprints
       ) with ordinality as blocking(fingerprint, position)
       join bakery.review_findings finding
         on finding.organization_id = cycle.organization_id
        and finding.review_cycle_id = cycle.id
        and finding.fingerprint = blocking.fingerprint
      where decision.organization_id = $1 and decision.id = $2
      order by blocking.position`,
    [organizationId, decisionId],
  );
  const first = blocking.rows[0];
  if (first === undefined) return null;
  const run = {
    organizationId,
    runId: first.run_id,
    snapshot: await loopSnapshotOf(transaction, {
      organizationId,
      runId: first.run_id,
      snapshot: first.snapshot,
    }),
  };
  const repair = await latestRepairOfItem(transaction, {
    ...run,
    item: loopItemOf(run.snapshot, first.review_step_key),
  });
  const row = blocking.rows.find(({ fingerprint }) =>
    repair?.disputedFingerprints.includes(fingerprint)
  );
  return repair === null || row === undefined ? null : {
    findingBody: row.finding_body,
    reviewArtifactId: row.review_artifact_id,
    fixReportArtifactId: repair.fixReportArtifactId,
  };
}
