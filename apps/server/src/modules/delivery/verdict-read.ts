import { DOCUMENT_VERDICT_METADATA } from "@bakery/contracts/artifact-kinds";
import type { PgTransactionClient } from "../../platform/database.ts";

export async function loadVerdictArtifactId(
  transaction: PgTransactionClient,
  organizationId: string,
  decisionId: string,
): Promise<string | null> {
  const found = await transaction.query<{ artifact_id: string }>(
    `select version.artifact_id
       from bakery.delivery_decisions decision
       join bakery.run_steps step
         on step.organization_id = decision.organization_id
        and step.run_id = decision.run_id
       join bakery.artifact_versions version
         on version.organization_id = step.organization_id
        and version.run_step_id = step.id
        and version.id::text = step.output #>> '{artifacts,0,versionId}'
      where decision.organization_id = $1 and decision.id = $2
        and version.metadata ->> $3 = 'changes'
      order by version.created_at desc, version.id desc
      limit 1`,
    [organizationId, decisionId, DOCUMENT_VERDICT_METADATA],
  );
  return found.rows[0]?.artifact_id ?? null;
}
