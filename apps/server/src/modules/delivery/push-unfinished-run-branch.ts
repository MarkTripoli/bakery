import { appendAudit } from "@bakery/persistence";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  attemptProducedCandidateSql,
  KEPT_WORK_BUNDLE_MEDIA_TYPE,
} from "../execution/kept-work.ts";
import type {
  EngineStepRequest,
  EngineStepResult,
  RunEndFollowUp,
} from "../workflow-adapter/engine-steps.ts";
import { UNFINISHED_BRANCH_PUSHED_OPERATION } from "../workflow-adapter/limit-stop.ts";

export const UNFINISHED_BRANCH_PUSH_FAILED_OPERATION =
  "workflow.unfinished_branch_push_failed";

const UNFINISHED_PUSH_RETRY_MS = 10_000;

export type UnfinishedRunBranchDependencies = Readonly<{
  transact: <Result>(
    work: (transaction: PgTransactionClient) => Promise<Result>,
  ) => Promise<Result>;
  push: (request: EngineStepRequest) => Promise<EngineStepResult>;
}>;

type UnfinishedWork = Readonly<{
  organizationId: string;
  taskId: string;
  repositoryId: string;
  requestedBy: string;
  headSha: string;
}>;

async function readLastChangedHead(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<string | null> {
  const result = await transaction.query<{ headSha: string }>(
    `select version.subject_revision as "headSha"
       from bakery.artifact_versions version
       join bakery.job_attempts attempt
         on attempt.organization_id = version.organization_id
        and attempt.id = version.attempt_id
      where version.organization_id = $1 and version.run_id = $2
        and version.media_type = $3
        and version.publication_status = 'current'
        and version.purged_at is null
        and version.subject_revision is not null
        and version.subject_revision
          is distinct from version.subject_base_revision
        and ${attemptProducedCandidateSql("attempt")}
      order by version.created_at desc, version.id desc
      limit 1`,
    [organizationId, runId, KEPT_WORK_BUNDLE_MEDIA_TYPE],
  );
  return result.rows[0]?.headSha ?? null;
}

async function readUnfinishedWork(
  transaction: PgTransactionClient,
  runId: string,
): Promise<UnfinishedWork | null> {
  const found = await transaction.query<{
    organizationId: string;
    taskId: string;
    repositoryId: string | null;
    requestedBy: string;
    status: string;
  }>(
    `select run.organization_id as "organizationId", run.task_id as "taskId",
            task.repository_id as "repositoryId",
            run.requested_by as "requestedBy", run.status
       from bakery.workflow_runs run
       join bakery.tasks task
         on task.organization_id = run.organization_id and task.id = run.task_id
      where run.id = $1`,
    [runId],
  );
  const run = found.rows[0];
  if (run?.status !== "failed" || run.repositoryId === null) return null;
  const headSha = await readLastChangedHead(
    transaction,
    run.organizationId,
    runId,
  );
  if (headSha === null) return null;
  const recorded = await transaction.query(
    `select 1 from bakery.audit_events
      where organization_id = $1 and resource_type = 'workflow_run'
        and resource_id = $2 and operation = $3
        and details ->> 'headSha' = $4
      limit 1`,
    [run.organizationId, runId, UNFINISHED_BRANCH_PUSHED_OPERATION, headSha],
  );
  if (recorded.rows.length > 0) return null;
  return {
    organizationId: run.organizationId,
    taskId: run.taskId,
    repositoryId: run.repositoryId,
    requestedBy: run.requestedBy,
    headSha,
  };
}

export async function readHeadThisRunPushed(
  transaction: PgTransactionClient,
  input: Readonly<{
    organizationId: string;
    runId: string;
    repositoryId: string;
    branch: string;
  }>,
): Promise<string | null> {
  const result = await transaction.query<{ pushedHead: string | null }>(
    `select pushed.head as "pushedHead"
       from (
         select step.output ->> 'headSha' as head, step.finished_at as at
           from bakery.run_steps step
          where step.organization_id = $1 and step.run_id = $2
            and step.status = 'completed'
            and step.output ->> 'repositoryId' = $3
            and step.output ->> 'branch' = $4
         union all
         select event.details ->> 'headSha' as head, event.created_at as at
           from bakery.audit_events event
          where event.organization_id = $1
            and event.resource_type = 'workflow_run'
            and event.resource_id = $5 and event.operation = $6
            and event.details ->> 'repositoryId' = $3
            and event.details ->> 'branch' = $4
       ) pushed
      where pushed.head is not null
      order by pushed.at desc nulls last
      limit 1`,
    [
      input.organizationId,
      input.runId,
      input.repositoryId,
      input.branch,
      input.runId,
      UNFINISHED_BRANCH_PUSHED_OPERATION,
    ],
  );
  return result.rows[0]?.pushedHead ?? null;
}

export async function pushUnfinishedRunBranch(
  dependencies: UnfinishedRunBranchDependencies,
  runId: string,
): Promise<RunEndFollowUp | null> {
  const work = await dependencies.transact((transaction) =>
    readUnfinishedWork(transaction, runId)
  );
  if (work === null) return null;
  const traceId = crypto.randomUUID();
  const result = await dependencies.push({
    organizationId: work.organizationId,
    runId,
    taskId: work.taskId,
    repositoryId: work.repositoryId,
    requestedBy: work.requestedBy,
    traceId,
    stepKey: "run_end.push_run_branch",
    iteration: 0,
    action: "delivery.push_run_branch",
    input: { headSha: work.headSha },
  });
  if (result.kind === "pending") {
    return { retryAfterMs: UNFINISHED_PUSH_RETRY_MS };
  }
  const audited = {
    organizationId: work.organizationId,
    principalId: work.requestedBy,
    resourceType: "workflow_run",
    resourceId: runId,
    requestId: `run-end:${runId}`,
    traceId,
  };
  await dependencies.transact(async (transaction) => {
    if (result.kind === "completed") {
      const { branch } = result.output as { branch: string };
      await appendAudit(transaction, {
        ...audited,
        operation: UNFINISHED_BRANCH_PUSHED_OPERATION,
        details: {
          repositoryId: work.repositoryId,
          branch,
          headSha: work.headSha,
        },
      });
    } else if (result.kind === "failed") {
      await appendAudit(transaction, {
        ...audited,
        operation: UNFINISHED_BRANCH_PUSH_FAILED_OPERATION,
        outcome: "failed",
        details: { code: result.code, headSha: work.headSha },
      });
    }
  });
  return null;
}
