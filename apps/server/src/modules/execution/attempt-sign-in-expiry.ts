import type { PgTransactionClient } from "../../platform/database.ts";

const LOGIN_EXPIRED_CODE = "login_expired";

export function isLoginExpiredFault(fault: unknown): boolean {
  if (fault === null || typeof fault !== "object") return false;
  return (fault as { code?: unknown }).code === LOGIN_EXPIRED_CODE;
}

export async function markHarnessSignedOutOnLoginExpiry(
  transaction: PgTransactionClient,
  attempt: {
    organizationId: string;
    jobId: string;
    workerHostId: string;
    status: "completed" | "failed" | "canceled";
    fault: unknown;
  },
): Promise<boolean> {
  if (attempt.status !== "failed" || !isLoginExpiredFault(attempt.fault)) {
    return false;
  }
  const updated = await transaction.query(
    `update bakery.worker_components as component
        set sign_in_state = 'signed_out'
       from bakery.jobs as job
      where job.organization_id = $1
        and job.id = $2
        and component.organization_id = job.organization_id
        and component.worker_host_id = $3
        and component.agent_key = job.agent_config->>'harness'
        and component.sign_in_state is distinct from 'signed_out'`,
    [attempt.organizationId, attempt.jobId, attempt.workerHostId],
  );
  return (updated.rowCount ?? 0) > 0;
}
