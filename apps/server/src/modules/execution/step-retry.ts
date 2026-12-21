import { StandardError } from "@bakery/contracts/http";
import { appendAudit, carriesPlanRuntime } from "@bakery/persistence";
import type { PgTransactionClient } from "../../platform/database.ts";
import { reopenFailedRun } from "../work/run-reopen.ts";
import { failStuckEngineStep } from "../workflow-adapter/bakery-postgres-store.ts";

function conflict(reason: string): never {
  throw new StandardError({ code: "STATE_CONFLICT", params: { reason } });
}

export async function countRetiredAttempts(
  client: Pick<PgTransactionClient, "query">,
  row: {
    readonly organizationId: string;
    readonly runId: string;
    readonly stepKey: string;
  },
): Promise<number> {
  const result = await client.query<{ retired: number }>(
    `select count(*)::int as retired
       from bakery.run_steps
      where organization_id = $1 and run_id = $2 and step_key = $3
        and iteration < 0`,
    [row.organizationId, row.runId, row.stepKey],
  );
  return result.rows[0]?.retired ?? 0;
}

export async function retryFailedStep(
  transaction: PgTransactionClient,
  input: {
    readonly organizationId: string;
    readonly principalId: string;
    readonly runId: string;
    readonly stepId: string;
    readonly requestId: string;
    readonly traceId: string;
    readonly reason?: string;
  },
): Promise<void> {
  const { organizationId, runId, stepId } = input;
  await transaction.query(
    `select id from bakery.workflow_runs
      where organization_id = $1 and id = $2
        for update`,
    [organizationId, runId],
  );
  await failStuckEngineStep(transaction, {
    organizationId,
    runId,
    runStepId: stepId,
  });
  const run = await transaction.query<{ status: string; snapshot: unknown }>(
    `select status, snapshot from bakery.workflow_runs
      where organization_id = $1 and id = $2
        for update`,
    [organizationId, runId],
  );
  const runRow = run.rows[0];
  if (!runRow) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  if (runRow.status !== "failed") conflict("run_not_failed");
  if (!carriesPlanRuntime(runRow.snapshot)) conflict("plan_runs_only");

  const step = await transaction.query<
    { step_key: string; status: string; iteration: number }
  >(
    `select step_key, status, iteration from bakery.run_steps
      where organization_id = $1 and run_id = $2 and id = $3
        for update`,
    [organizationId, runId, stepId],
  );
  const stepRow = step.rows[0];
  if (!stepRow) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  if (stepRow.iteration !== 0) conflict("step_not_current");
  if (stepRow.status !== "failed") conflict("step_not_failed");

  const retired = await countRetiredAttempts(transaction, {
    organizationId,
    runId,
    stepKey: stepRow.step_key,
  });
  await transaction.query(
    `update bakery.run_steps
        set iteration = $4, updated_at = now(), version = version + 1
      where organization_id = $1 and run_id = $2 and id = $3`,
    [organizationId, runId, stepId, -(retired + 1)],
  );
  await reopenFailedRun(transaction, {
    organizationId,
    runId,
    principalId: input.principalId,
    requestId: input.requestId,
    traceId: input.traceId,
    reason: "step_retry",
  });
  await appendAudit(transaction, {
    organizationId,
    principalId: input.principalId,
    operation: "runs.retry",
    resourceType: "workflow_run",
    resourceId: runId,
    requestId: input.requestId,
    traceId: input.traceId,
    details: {
      stepKey: stepRow.step_key,
      stepId,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    },
  });
}
