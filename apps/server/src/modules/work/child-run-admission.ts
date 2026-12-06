import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError, unprocessable } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  failureCodeOf,
  internalContext,
  liveActor,
} from "../workflows/automations/start.ts";
import { createRunCommand } from "./run-command.ts";
import { createTaskCommand } from "./postgres.ts";
import { inSavepoint } from "./ticket-sync.ts";
import { readRunFolderFiles } from "./run-input-folders.ts";

export type ChildRunAdmission =
  | Readonly<{ kind: "started"; childRunId: string }>
  | Readonly<{ kind: "refused"; message: string }>;

const SAVEPOINT = "workflow_child_run_start";

export async function childWorkflowName(
  transaction: PgTransactionClient,
  organizationId: string,
  versionId: string,
): Promise<string> {
  const found = await transaction.query<{ name: string }>(
    `select definition.name
       from bakery.workflow_versions version
       join bakery.workflow_definitions definition
         on definition.organization_id = version.organization_id
        and definition.id = version.workflow_id
      where version.organization_id = $1 and version.id = $2`,
    [organizationId, versionId],
  );
  return found.rows[0]?.name ?? "The workflow";
}

export async function taskFilePaths(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<ReadonlySet<string>> {
  const files = await readRunFolderFiles(transaction, {
    organizationId,
    runId,
  });
  return new Set(files.map((file) => file.path));
}

export async function admitChildRun(
  transaction: PgTransactionClient,
  input: Readonly<{
    organizationId: string;
    parentRunId: string;
    parentStepId: string;
    requestedBy: string;
    versionId: string;
    workflowName: string;
    inputs: Record<string, unknown>;
    traceId: string;
  }>,
): Promise<ChildRunAdmission> {
  const parent = await transaction.query<{
    taskId: string;
    title: string;
    taskType: string;
    applicationId: string | null;
    repositoryId: string | null;
    budgetLimitUsd: string;
    environment: string;
  }>(
    `select task.id as "taskId", task.title, task.task_type as "taskType",
            task.application_id as "applicationId",
            task.repository_id as "repositoryId",
            run.budget_limit_usd::text as "budgetLimitUsd", run.environment
       from bakery.workflow_runs run
       join bakery.tasks task
         on task.organization_id = run.organization_id
        and task.id = run.task_id
      where run.organization_id = $1 and run.id = $2`,
    [input.organizationId, input.parentRunId],
  );
  const facts = parent.rows[0];
  const refused = (why: string): ChildRunAdmission => ({
    kind: "refused",
    message: `${input.workflowName} couldn't start: ${why}`,
  });
  if (facts === undefined) return refused("its team's run is gone.");
  const actor = await liveActor(
    transaction,
    input.organizationId,
    input.requestedBy,
  );
  if (actor === null) {
    return refused("the person who started the run can no longer start runs.");
  }
  const trace = { requestId: crypto.randomUUID(), traceId: input.traceId };
  try {
    const childRunId = await inSavepoint(transaction, SAVEPOINT, async () => {
      const taskInput = contractSchemas.TaskCreate.safeParse({
        ...(facts.applicationId === null
          ? {}
          : { applicationId: facts.applicationId }),
        ...(facts.repositoryId === null
          ? {}
          : { repositoryId: facts.repositoryId }),
        taskType: facts.taskType,
        title: `${input.workflowName}: ${facts.title}`.slice(0, 440),
        parentId: facts.taskId,
      });
      if (!taskInput.success) {
        throw unprocessable(["title"], "task_input_invalid", taskInput.error);
      }
      const task = await createTaskCommand(
        internalContext(transaction, actor, trace, {}),
        taskInput.data,
      ) as { id: string; repositoryProfileId: string | null };
      const runInput = contractSchemas.RunCreate.safeParse({
        workflowVersionId: input.versionId,
        executionMode: facts.repositoryId === null
          ? "cloud_only"
          : "repository",
        ...(task.repositoryProfileId === null
          ? {}
          : { repositoryProfileId: task.repositoryProfileId }),
        environment: facts.environment,
        budgetLimitUsd: String(Number(facts.budgetLimitUsd)),
        inputs: input.inputs,
      });
      if (!runInput.success) {
        throw unprocessable(["inputs"], "run_input_invalid", runInput.error);
      }
      const run = await createRunCommand(
        internalContext(transaction, actor, trace, { id: task.id }, {
          operation: "runs.create",
          idempotencyKey: `workflow-seat:${input.parentStepId}`,
          target: `/v1/tasks/${task.id}/runs`,
        }),
        runInput.data,
      );
      await transaction.query(
        `update bakery.workflow_runs
            set spawned_by_run_id = $3, parent_step_id = $4
          where organization_id = $1 and id = $2`,
        [input.organizationId, run.id, input.parentRunId, input.parentStepId],
      );
      return run.id;
    });
    return { kind: "started", childRunId };
  } catch (error) {
    if (!(error instanceof StandardError)) throw error;
    return refused(childStartRefusal(failureCodeOf(error)));
  }
}

export function childStartRefusal(code: string): string {
  if (code.includes("budget")) return "the parent run's budget can't cover it.";
  if (code.includes("input")) {
    return "an input it needs is missing or not valid.";
  }
  if (code.includes("version") || code.includes("workflow")) {
    return "its version is no longer published.";
  }
  return "Bakery couldn't start its run.";
}
