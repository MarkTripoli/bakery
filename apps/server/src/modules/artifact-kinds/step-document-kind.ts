import type { PgTransactionClient } from "@bakery/persistence";
import { parseStepKey } from "@bakery/contracts/workflow-compiler";
import {
  documentOutputSlotsOf,
  planRuntimeFromSnapshot,
} from "../workflow-adapter/plan-state.ts";

export async function declaredDocumentKind(
  transaction: PgTransactionClient,
  organizationId: string,
  runStepId: string,
): Promise<string | undefined> {
  const row = (await transaction.query<
    { step_key: string; snapshot: Record<string, unknown> | null }
  >(
    `select step.step_key, run.snapshot
       from bakery.run_steps step
       join bakery.workflow_runs run
         on run.organization_id = step.organization_id and run.id = step.run_id
      where step.organization_id = $1 and step.id = $2`,
    [organizationId, runStepId],
  )).rows[0];
  if (!row?.snapshot || !Object.hasOwn(row.snapshot, "runtime")) {
    return undefined;
  }
  const runtime = await planRuntimeFromSnapshot(row.snapshot);
  const { qualifiedId } = parseStepKey(row.step_key);
  const declared = documentOutputSlotsOf(runtime.document).get(qualifiedId);
  return declared?.action === "agent.freeform" ? declared.slot.kind : undefined;
}
