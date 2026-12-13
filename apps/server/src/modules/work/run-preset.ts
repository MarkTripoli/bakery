import { workflowPresetById } from "@bakery/contracts/workflow-presets";
import type { PgTransactionClient } from "../../platform/database.ts";

export async function readRunPresetId(
  transaction: Pick<PgTransactionClient, "query">,
  input: Readonly<{ organizationId: string; runId: string }>,
): Promise<string | null> {
  const row = (await transaction.query<{ catalogKey: string | null }>(
    `select definition.origin_catalog_key as "catalogKey"
       from bakery.workflow_runs run
       join bakery.workflow_versions version
         on version.organization_id = run.organization_id
        and version.id = run.workflow_version_id
       join bakery.workflow_definitions definition
         on definition.organization_id = version.organization_id
        and definition.id = version.workflow_id
      where run.organization_id = $1 and run.id = $2
        and definition.origin_kind = 'catalog'`,
    [input.organizationId, input.runId],
  )).rows[0];
  const key = row?.catalogKey ?? null;
  return key !== null && workflowPresetById(key) !== undefined ? key : null;
}
