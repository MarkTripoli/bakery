import { StandardError, unprocessable } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";

const ENDED_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "canceled",
  "needs_human",
]);

export type RunRestartRequest = Readonly<{
  restartOfRunId: string;
  workflowId?: string;
  presetId?: string;
  inputs?: unknown;
  inputPaths?: unknown;
}>;

type RestartedRunRow = {
  status: string;
  workflow_id: string;
  inputs: unknown;
  used_paths: boolean;
};

function refuse(reason: string): never {
  throw new StandardError({ code: "STATE_CONFLICT", params: { reason } });
}

function assertNothingElseNamesTheWork(request: RunRestartRequest): void {
  for (const field of ["presetId", "inputs", "inputPaths"] as const) {
    if (request[field] !== undefined) {
      throw unprocessable([field], "not_allowed_with_restart");
    }
  }
}

function givenInputs(stored: unknown): Record<string, unknown> {
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) {
    return refuse("restart_inputs_missing");
  }
  return Object.fromEntries(
    Object.entries(stored).filter(([, value]) => value !== null),
  );
}

export async function restartedRunInputs(
  transaction: PgTransactionClient,
  options: Readonly<{
    organizationId: string;
    taskId: string;
    request: RunRestartRequest;
  }>,
): Promise<Record<string, unknown>> {
  const { organizationId, taskId, request } = options;
  assertNothingElseNamesTheWork(request);
  const found = await transaction.query<RestartedRunRow>(
    `select run.status, version.workflow_id,
            run.snapshot -> 'inputs' as inputs,
            (exists (
               select 1 from bakery.run_input_paths path
                where path.organization_id = run.organization_id
                  and path.run_id = run.id
             ) or exists (
               select 1 from bakery.run_input_folders folder
                where folder.organization_id = run.organization_id
                  and folder.run_id = run.id
             )) as used_paths
       from bakery.workflow_runs run
       join bakery.workflow_versions version
         on version.organization_id = run.organization_id
        and version.id = run.workflow_version_id
      where run.organization_id = $1 and run.id = $2 and run.task_id = $3
        and run.kind = 'workflow'`,
    [organizationId, request.restartOfRunId, taskId],
  );
  const run = found.rows[0];
  if (run === undefined) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }
  if (!ENDED_STATUSES.has(run.status)) refuse("restart_run_not_ended");
  if (run.workflow_id !== request.workflowId?.toLowerCase()) {
    refuse("restart_run_other_workflow");
  }
  if (run.used_paths) refuse("restart_inputs_from_paths");
  return givenInputs(run.inputs);
}
