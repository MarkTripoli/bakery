import {
  ROUTE_LIMIT_FAULT_CODES,
  ROUTE_STUCK_CAUSES,
  routeStuckFaultCode,
} from "@bakery/contracts/workflow-interpreter";
import type { PgTransactionClient } from "../../platform/database.ts";
import { PLAN_LIMIT_REACHED_CODE } from "./bakery-postgres-store.ts";

export type RepeatLimitStop = Readonly<{
  repeatKey: string;
  iterations: number;
  allowed: number;
  max: number;
}>;

export async function readLimitStop(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<RepeatLimitStop | undefined> {
  const latest = await transaction.query<
    { operation: string; details: Record<string, unknown> | null }
  >(
    `select operation, details from bakery.audit_events
      where organization_id = $1 and resource_type = 'workflow_run'
        and resource_id = $2
        and operation in ('workflow.plan_failed', 'runs.reopen')
      order by created_at desc, id desc limit 1`,
    [organizationId, runId],
  );
  const event = latest.rows[0];
  const details = event?.operation === "workflow.plan_failed"
    ? event.details
    : null;
  if (!details || details.code !== PLAN_LIMIT_REACHED_CODE) return undefined;
  const { repeatKey, iterations, allowed, max } = details;
  if (
    typeof repeatKey !== "string" || !Number.isInteger(iterations) ||
    !Number.isInteger(allowed) || !Number.isInteger(max)
  ) return undefined;
  return {
    repeatKey,
    iterations: iterations as number,
    allowed: allowed as number,
    max: max as number,
  };
}

export type RunEndReason = Readonly<{
  code: string;
  stepKey?: string;
  stepOutcome?: string;
  branch?: string;
}>;

export const UNFINISHED_BRANCH_PUSHED_OPERATION =
  "workflow.unfinished_branch_pushed";

async function readUnfinishedRunBranch(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<string | null> {
  const latest = await transaction.query<{ branch: string | null }>(
    `select details ->> 'branch' as branch from bakery.audit_events
      where organization_id = $1 and resource_type = 'workflow_run'
        and resource_id = $2 and operation = $3
      order by created_at desc, id desc limit 1`,
    [organizationId, runId, UNFINISHED_BRANCH_PUSHED_OPERATION],
  );
  return latest.rows[0]?.branch || null;
}

export async function readRunEndReason(
  transaction: PgTransactionClient,
  organizationId: string,
  run: Readonly<{ id: string; status: string }>,
): Promise<RunEndReason | null> {
  if (run.status !== "failed" && run.status !== "canceled") return null;
  const reason = await readAuditedEndReason(
    transaction,
    organizationId,
    run.id,
  );
  if (run.status !== "failed") return reason;
  const branch = await readUnfinishedRunBranch(
    transaction,
    organizationId,
    run.id,
  );
  if (branch === null) return reason;
  return { ...(reason ?? { code: "run_failed" }), branch };
}

async function readAuditedEndReason(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<RunEndReason | null> {
  const latest = await transaction.query<
    { operation: string; details: Record<string, unknown> | null }
  >(
    `select operation, details from bakery.audit_events
      where organization_id = $1 and resource_type = 'workflow_run'
        and resource_id = $2
        and operation in ('workflow.plan_failed', 'workflow.plan_canceled',
                          'runs.dependency_cancel', 'runs.reopen')
      order by created_at desc, id desc limit 1`,
    [organizationId, runId],
  );
  const event = latest.rows[0];
  if (event === undefined || event.operation === "runs.reopen") return null;
  const details = event.details;
  const code = event.operation === "runs.dependency_cancel"
    ? details?.reason
    : details?.code;
  if (!details || typeof code !== "string" || code === "") return null;
  const { stepKey, stepOutcome } = details;
  return {
    code,
    ...(typeof stepKey === "string" && stepKey !== "" ? { stepKey } : {}),
    ...(typeof stepOutcome === "string" && stepOutcome !== ""
      ? { stepOutcome }
      : {}),
  };
}

export async function readSeatStops(
  transaction: PgTransactionClient,
  organizationId: string,
  run: Readonly<{ id: string; status: string }>,
): Promise<{ seatLimitStop: boolean; seatStuckStop: boolean }> {
  if (run.status !== "failed") {
    return { seatLimitStop: false, seatStuckStop: false };
  }
  const found = await transaction.query<
    { seatLimitStop: boolean; seatStuckStop: boolean }
  >(
    `select
       coalesce(bool_or(
         input->'route'->>'ifStuck' is null and error->>'code' = any($3::text[])
       ), false) as "seatLimitStop",
       coalesce(bool_or(
         input->'route'->>'ifStuck' = 'fail' and error->>'code' = any($4::text[])
       ), false) as "seatStuckStop"
      from bakery.run_steps
     where organization_id = $1 and run_id = $2 and status = 'failed'`,
    [
      organizationId,
      run.id,
      ROUTE_LIMIT_FAULT_CODES,
      ROUTE_STUCK_CAUSES.map(routeStuckFaultCode),
    ],
  );
  return found.rows[0]!;
}
