import type { PgTransactionClient } from "../../platform/database.ts";

export const UNFINISHED_BRANCH_PUSHED_OPERATION = "unfinished_branch_pushed";

export const UNFINISHED_BRANCH_PUSH_FAILED_OPERATION =
  "unfinished_branch_push_failed";

export type UnfinishedBranchRecord = Readonly<{
  branch: string;
  headSha: string;
}>;

export async function readPushedUnfinishedBranch(
  transaction: Pick<PgTransactionClient, "query">,
  organizationId: string,
  runId: string,
): Promise<UnfinishedBranchRecord | null> {
  const latest = await transaction.query<
    { operation: string; details: Record<string, unknown> | null }
  >(
    `select operation, details from bakery.audit_events
      where organization_id = $1 and resource_type = 'workflow_run'
        and resource_id = $2
        and operation in ('unfinished_branch_pushed',
                          'unfinished_branch_push_failed', 'runs.reopen')
      order by created_at desc, id desc limit 1`,
    [organizationId, runId],
  );
  const event = latest.rows[0];
  if (event?.operation !== UNFINISHED_BRANCH_PUSHED_OPERATION) return null;
  const { branch, headSha } = event.details ?? {};
  return typeof branch === "string" && typeof headSha === "string"
    ? { branch, headSha }
    : null;
}
