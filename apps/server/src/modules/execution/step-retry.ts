import { StandardError } from "@bakery/contracts/http";
import { appendAudit, carriesPlanRuntime } from "@bakery/persistence";
import type { PgTransactionClient } from "../../platform/database.ts";
import { reopenEndedRun } from "../work/run-reopen.ts";
import { failStuckEngineStep } from "../workflow-adapter/bakery-postgres-store.ts";
import {
  admitRunRetry,
  type RetryRefusal,
  stepRetryRefusal,
} from "./step-retry-admission.ts";

function conflict(reason: RetryRefusal): never {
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

async function retireStep(
  transaction: PgTransactionClient,
  step: {
    readonly organizationId: string;
    readonly runId: string;
    readonly stepId: string;
    readonly stepKey: string;
  },
): Promise<void> {
  const retired = await countRetiredAttempts(transaction, step);
  await transaction.query(
    `update bakery.run_steps
        set iteration = $4, updated_at = now(), version = version + 1
      where organization_id = $1 and run_id = $2 and id = $3`,
    [step.organizationId, step.runId, step.stepId, -(retired + 1)],
  );
}

async function retireOtherCanceledSteps(
  transaction: PgTransactionClient,
  input: {
    readonly organizationId: string;
    readonly runId: string;
    readonly stepId: string;
  },
): Promise<void> {
  const others = await transaction.query<{ id: string; step_key: string }>(
    `select id, step_key from bakery.run_steps
      where organization_id = $1 and run_id = $2 and id <> $3
        and status = 'canceled' and iteration = 0
      order by position asc, id asc
        for update`,
    [input.organizationId, input.runId, input.stepId],
  );
  for (const other of others.rows) {
    await retireStep(transaction, {
      organizationId: input.organizationId,
      runId: input.runId,
      stepId: other.id,
      stepKey: other.step_key,
    });
  }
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
  const run = await transaction.query<
    { status: string; stopped: boolean; snapshot: unknown }
  >(
    `select status, status = 'canceled' and outcome is not null as stopped,
            snapshot
       from bakery.workflow_runs
      where organization_id = $1 and id = $2
        for update`,
    [organizationId, runId],
  );
  const runRow = run.rows[0];
  if (!runRow) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  const admission = admitRunRetry({
    status: runRow.status,
    stopped: runRow.stopped === true,
    carriesPlan: carriesPlanRuntime(runRow.snapshot),
  });
  if (!admission.admitted) conflict(admission.refusal);
  const runEnding = admission.ending;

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
  const stepRefusal = stepRetryRefusal(runEnding, stepRow);
  if (stepRefusal !== null) conflict(stepRefusal);

  await retireStep(transaction, {
    organizationId,
    runId,
    stepId,
    stepKey: stepRow.step_key,
  });
  if (runEnding === "canceled") {
    await retireOtherCanceledSteps(transaction, {
      organizationId,
      runId,
      stepId,
    });
  }
  await reopenEndedRun(transaction, {
    organizationId,
    runId,
    principalId: input.principalId,
    requestId: input.requestId,
    traceId: input.traceId,
    reason: "step_retry",
    endings: [runEnding],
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
      fromStatus: runEnding,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    },
  });
}
