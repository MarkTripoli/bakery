import type { PgTransactionClient } from "../../platform/database.ts";
import {
  mayActOnQuestion,
  type RunPower,
} from "../auth/application/run-grants.ts";
import { isOrganizationAdmin } from "../knowledge/folder-access-store.ts";

export function targetRemovedApprovalSql(question: string): string {
  return `${question}.subject_type = 'run_step' and exists (
    select 1 from bakery.task_targets target
     where target.organization_id = ${question}.organization_id
       and target.task_id = ${question}.task_id
       and not exists (
         select 1 from bakery.storage_entries entry
          where entry.organization_id = target.organization_id
            and entry.id = target.file_id and entry.purged_at is null))`;
}

export async function mayActOnApproval(
  transaction: PgTransactionClient,
  organizationId: string,
  principalId: string,
  row: Parameters<typeof mayActOnQuestion>[3],
  power: RunPower,
): Promise<boolean> {
  if (
    await mayActOnQuestion(transaction, organizationId, principalId, row, power)
  ) return true;
  if (!await isOrganizationAdmin(transaction, organizationId, principalId)) {
    return false;
  }
  const removed = await transaction.query(
    `select 1 from bakery.questions question
      where question.organization_id = $1 and question.id = $2
        and ${targetRemovedApprovalSql("question")}`,
    [organizationId, row.id],
  );
  return removed.rows.length > 0;
}
