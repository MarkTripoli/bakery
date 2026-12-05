import type { PgTransactionClient } from "../../platform/database.ts";
import { loopItemOf } from "./plan-run-view.ts";

export type ItemRepair = Readonly<{
  disputedFingerprints: readonly string[];
  fixReportArtifactId: string | null;
}>;

type RepairRow = {
  step_key: string;
  artifact_id: string | null;
  fingerprints: unknown;
};

export async function latestRepairOfItem(
  transaction: PgTransactionClient,
  input: {
    readonly organizationId: string;
    readonly runId: string;
    readonly snapshot: unknown;
    readonly item: string;
  },
): Promise<ItemRepair | null> {
  const repairs = await transaction.query<RepairRow>(
    `select step.step_key,
            step.output #>> '{document,artifactId}' as artifact_id,
            jsonb_path_query_array(
              coalesce(step.output, '{}'::jsonb), '$.disputes[*].fingerprint'
            ) as fingerprints
       from bakery.run_steps step
       join bakery.jobs job
         on job.organization_id = step.organization_id
        and job.run_step_id = step.id
      where step.organization_id = $1 and step.run_id = $2
        and step.status = 'completed' and job.action = 'harness.repair'
      order by step.finished_at desc nulls last, step.position desc,
               step.iteration desc, step.id desc`,
    [input.organizationId, input.runId],
  );
  const latest = repairs.rows.find(({ step_key }) =>
    loopItemOf(input.snapshot, step_key) === input.item
  );
  return latest === undefined ? null : {
    disputedFingerprints: Array.isArray(latest.fingerprints)
      ? latest.fingerprints.filter((value): value is string =>
        typeof value === "string"
      )
      : [],
    fixReportArtifactId: latest.artifact_id,
  };
}
