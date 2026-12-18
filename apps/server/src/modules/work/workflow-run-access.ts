import type { PgTransactionClient } from "../../platform/database.ts";
import { liveActor } from "../workflows/automations/start.ts";

export async function principalMayRunWorkflow(
  transaction: PgTransactionClient,
  organizationId: string,
  principalId: string,
  workflowId: string,
): Promise<boolean> {
  const found = await transaction.query(
    `select 1 from bakery.workflow_definitions
      where organization_id = $1 and id = $2`,
    [organizationId, workflowId],
  );
  if (found.rows.length !== 1) return false;
  return await liveActor(transaction, organizationId, principalId) !== null;
}
