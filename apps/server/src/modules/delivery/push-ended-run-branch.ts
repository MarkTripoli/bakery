import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import {
  type DeliveryStepFact,
  lastChangedHeadSha,
  pushedHeadShas,
  readDeliveryStepFacts,
} from "../work/undelivered-reason.ts";
import type {
  EngineStepRequest,
  EngineStepResult,
} from "../workflow-adapter/engine-steps.ts";

export const ENDED_RUN_PUSH_STEP_KEY = "keep-ended-run-work";

export type EndedRun = Readonly<{
  organizationId: string;
  runId: string;
  taskId: string;
  repositoryId: string | null;
  requestedBy: string;
  status: string;
}>;

export type EndedRunPush = (
  request: EngineStepRequest,
) => Promise<EngineStepResult>;

export function endedRunPushRequest(
  run: EndedRun,
  steps: readonly DeliveryStepFact[],
): EngineStepRequest | null {
  if (run.status !== "failed") return null;
  const headSha = lastChangedHeadSha(steps);
  if (headSha === null || pushedHeadShas(steps).includes(headSha)) return null;
  return {
    organizationId: run.organizationId,
    runId: run.runId,
    taskId: run.taskId,
    repositoryId: run.repositoryId,
    requestedBy: run.requestedBy,
    traceId: crypto.randomUUID(),
    stepKey: ENDED_RUN_PUSH_STEP_KEY,
    iteration: 0,
    action: "delivery.push_run_branch",
    input: { headSha },
  };
}

async function readEndedRun(
  database: PgDatabase,
  runId: string,
): Promise<{ run: EndedRun; steps: DeliveryStepFact[] } | null> {
  return await withPgTransaction(database, async (transaction) => {
    const found = await transaction.query<EndedRun>(
      `select run.organization_id as "organizationId", run.id as "runId",
              task.id as "taskId", task.repository_id as "repositoryId",
              run.requested_by as "requestedBy", run.status
         from bakery.workflow_runs run
         join bakery.tasks task
           on task.organization_id = run.organization_id
          and task.id = run.task_id
        where run.id = $1`,
      [runId],
    );
    const run = found.rows[0];
    if (run === undefined) return null;
    const steps = await readDeliveryStepFacts(transaction, run);
    return { run, steps };
  });
}

export async function pushEndedRunBranch(
  database: PgDatabase,
  push: EndedRunPush,
  runId: string,
): Promise<void> {
  const ended = await readEndedRun(database, runId);
  if (ended === null) return;
  const request = endedRunPushRequest(ended.run, ended.steps);
  if (request === null) return;
  try {
    const result = await push(request);
    if (result.kind !== "completed") {
      logEndedRunPushFailure(request, "not_pushed", outcomeCode(result));
      return;
    }
    await recordEndedRunPush(database, request, result.output);
  } catch (error) {
    logEndedRunPushFailure(
      request,
      "push_or_record_threw",
      error instanceof Error ? error.name : typeof error,
    );
  }
}

function outcomeCode(result: EngineStepResult): string {
  if (result.kind === "failed") return result.code;
  if (result.kind === "pending") return result.reason ?? "pending";
  return result.kind;
}

function logEndedRunPushFailure(
  request: EngineStepRequest,
  event: string,
  detail: string,
): void {
  console.warn(JSON.stringify({
    component: "delivery",
    event: `ended_run_branch_${event}`,
    runId: request.runId,
    headSha: (request.input as { headSha: string }).headSha,
    detail,
  }));
}

async function recordEndedRunPush(
  database: PgDatabase,
  request: EngineStepRequest,
  output: unknown,
): Promise<void> {
  await withPgTransaction(database, async (transaction) => {
    await transaction.query(
      `insert into bakery.run_steps (
         organization_id, run_id, step_key, position, iteration, status,
         input, output, dispatch, started_at, finished_at
       )
       select $1, $2, $3, coalesce(max(position), 0) + 1, 0, 'completed',
              $4::jsonb, $5::jsonb, $6::jsonb,
              clock_timestamp(), clock_timestamp()
         from bakery.run_steps
        where organization_id = $1 and run_id = $2
       on conflict (run_id, step_key, iteration) do nothing`,
      [
        request.organizationId,
        request.runId,
        request.stepKey,
        JSON.stringify(request.input),
        JSON.stringify(output),
        JSON.stringify({ action: request.action }),
      ],
    );
  });
}
