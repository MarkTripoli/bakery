import type { PgTransactionClient } from "../../platform/database.ts";

type DisputeRow = {
  finding_body: string;
  review_artifact_id: string | null;
  fix_report_artifact_id: string | null;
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
  const found = await transaction.query<DisputeRow>(
    `select finding.body as finding_body,
            review_step.output #>> '{document,artifactId}' as review_artifact_id,
            repair.artifact_id as fix_report_artifact_id
       from bakery.delivery_decisions decision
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
      cross join lateral (
         select step.output #>> '{document,artifactId}' as artifact_id
           from bakery.run_steps step
           join bakery.jobs job
             on job.organization_id = step.organization_id
            and job.run_step_id = step.id
          where step.organization_id = decision.organization_id
            and step.run_id = decision.run_id
            and job.action = 'harness.repair'
            and step.output -> 'disputes' @> jsonb_build_array(
              jsonb_build_object('fingerprint', blocking.fingerprint)
            )
          order by step.position desc, step.iteration desc, step.id desc
          limit 1
       ) as repair
      where decision.organization_id = $1 and decision.id = $2
      order by blocking.position
      limit 1`,
    [organizationId, decisionId],
  );
  const row = found.rows[0];
  return row === undefined ? null : {
    findingBody: row.finding_body,
    reviewArtifactId: row.review_artifact_id,
    fixReportArtifactId: row.fix_report_artifact_id,
  };
}
