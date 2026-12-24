import { appendAudit } from "@bakery/persistence/event-audit";
import { type PgDatabase, withPgTransaction } from "../../platform/database.ts";
import { attemptProducedCandidateSql } from "../execution/kept-work.ts";
import type {
  EngineStepRequest,
  EngineStepResult,
} from "../workflow-adapter/engine-steps.ts";
import {
  readPushedUnfinishedBranch,
  UNFINISHED_BRANCH_PUSH_FAILED_OPERATION,
  UNFINISHED_BRANCH_PUSHED_OPERATION,
} from "../workflow-adapter/unfinished-branch.ts";

const BUNDLE_MEDIA_TYPE = "application/x-git-bundle";

const UNFINISHED_STATUSES: readonly string[] = ["failed", "canceled"];

export const UNFINISHED_PUSH_RETRY = { attempts: 3, delayMs: 5_000 };

export type UnfinishedRun = Readonly<{
  organizationId: string;
  runId: string;
  taskId: string;
  repositoryId: string | null;
  requestedBy: string;
  status: string;
  headSha: string | null;
  pushedHeadSha: string | null;
}>;

export type UnfinishedPushOutcome =
  & Readonly<{ branch: string; headSha: string }>
  & (
    | Readonly<{ kind: "pushed" }>
    | Readonly<{ kind: "failed"; code: string; reason: string }>
  );

export type UnfinishedRunStore = Readonly<{
  read(runId: string): Promise<UnfinishedRun | null>;
  record(run: UnfinishedRun, outcome: UnfinishedPushOutcome): Promise<void>;
  awaiting(limit: number): Promise<string[]>;
}>;

export type UnfinishedRunBranchDependencies = Readonly<{
  store: UnfinishedRunStore;
  push: (request: EngineStepRequest) => Promise<EngineStepResult>;
  branchName: (runId: string) => string;
  retry?: Readonly<{ attempts: number; delayMs: number }>;
}>;

const latestMergeFaultSql = (run: string) =>
  `select merge_attempt.result->'fault'->>'code'
     from bakery.job_attempts merge_attempt
     join bakery.jobs job
       on job.organization_id = merge_attempt.organization_id
      and job.id = merge_attempt.job_id
     join bakery.run_steps step
       on step.organization_id = job.organization_id
      and step.id = job.run_step_id
    where step.organization_id = ${run}.organization_id
      and step.run_id = ${run}.id
      and job.action = 'delivery.merge_target'
    order by merge_attempt.created_at desc, merge_attempt.id desc
    limit 1`;

const candidateHeadSql = (run: string) =>
  `select version.subject_revision
     from bakery.artifact_versions version
     join bakery.job_attempts attempt
       on attempt.organization_id = version.organization_id
      and attempt.id = version.attempt_id
    where version.organization_id = ${run}.organization_id
      and version.run_id = ${run}.id
      and version.media_type = '${BUNDLE_MEDIA_TYPE}'
      and version.publication_status = 'current'
      and version.purged_at is null
      and version.subject_revision is distinct from version.subject_base_revision
      and ${attemptProducedCandidateSql("attempt")}
      and (${latestMergeFaultSql(run)}) is distinct from 'MERGE_TARGET_CONFLICT'
    order by version.created_at desc, version.id desc
    limit 1`;

export function postgresUnfinishedRunStore(
  database: PgDatabase,
): UnfinishedRunStore {
  return {
    async read(runId) {
      return await withPgTransaction(database, async (transaction) => {
        const found = await transaction.query<
          Omit<UnfinishedRun, "pushedHeadSha">
        >(
          `select run.organization_id as "organizationId", run.id as "runId",
                  run.task_id as "taskId", run.repository_id as "repositoryId",
                  run.requested_by as "requestedBy", run.status,
                  (${candidateHeadSql("run")}) as "headSha"
             from bakery.workflow_runs run
            where run.id = $1 and run.kind = 'workflow'`,
          [runId],
        );
        const run = found.rows[0];
        if (run === undefined) return null;
        const pushed = await readPushedUnfinishedBranch(
          transaction,
          run.organizationId,
          run.runId,
        );
        return { ...run, pushedHeadSha: pushed?.headSha ?? null };
      });
    },
    async record(run, outcome) {
      await withPgTransaction(database, async (transaction) => {
        const current = await transaction.query<{ status: string }>(
          `select status from bakery.workflow_runs
            where organization_id = $1 and id = $2 for update`,
          [run.organizationId, run.runId],
        );
        const status = current.rows[0]?.status;
        if (status === undefined || !UNFINISHED_STATUSES.includes(status)) {
          return;
        }
        const pushed = await readPushedUnfinishedBranch(
          transaction,
          run.organizationId,
          run.runId,
        );
        if (pushed?.headSha === outcome.headSha) return;
        const { kind, ...details } = outcome;
        const audited = await appendAudit(transaction, {
          organizationId: run.organizationId,
          principalId: run.requestedBy,
          operation: kind === "pushed"
            ? UNFINISHED_BRANCH_PUSHED_OPERATION
            : UNFINISHED_BRANCH_PUSH_FAILED_OPERATION,
          resourceType: "workflow_run",
          resourceId: run.runId,
          outcome: kind === "pushed" ? "succeeded" : "failed",
          requestId: `unfinished-branch:${run.runId}:${crypto.randomUUID()}`,
          traceId: crypto.randomUUID().replaceAll("-", ""),
          details,
        });
        if (audited !== 1) {
          throw new Error("UNFINISHED_BRANCH_AUDIT_INSERT_FAILED");
        }
      });
    },
    async awaiting(limit) {
      return await withPgTransaction(database, async (transaction) => {
        const found = await transaction.query<{ runId: string }>(
          `select run.id as "runId"
             from bakery.workflow_runs run
            where run.kind = 'workflow' and run.status = 'canceled'
              and run.finished_at > clock_timestamp() - interval '1 day'
              and exists (${candidateHeadSql("run")})
              and not exists (
                select 1 from bakery.audit_events record
                 where record.organization_id = run.organization_id
                   and record.resource_type = 'workflow_run'
                   and record.resource_id = run.id::text
                   and record.operation in ('unfinished_branch_pushed',
                                            'unfinished_branch_push_failed')
                   and not exists (
                     select 1 from bakery.audit_events reopen
                      where reopen.organization_id = run.organization_id
                        and reopen.resource_type = 'workflow_run'
                        and reopen.resource_id = run.id::text
                        and reopen.operation = 'runs.reopen'
                        and reopen.created_at > record.created_at
                   )
              )
            order by run.finished_at asc, run.id asc
            limit $1`,
          [limit],
        );
        return found.rows.map((row) => row.runId);
      });
    },
  };
}

async function pushWithRetries(
  deps: UnfinishedRunBranchDependencies,
  request: EngineStepRequest,
): Promise<EngineStepResult> {
  const { attempts, delayMs } = deps.retry ?? UNFINISHED_PUSH_RETRY;
  for (let attempt = 1;; attempt++) {
    const result = await deps.push(request).catch(
      (error: unknown): EngineStepResult => ({
        kind: "failed",
        code: "RUN_BRANCH_PUSH_FAILED",
        message: error instanceof Error ? error.name : "unknown_error",
      }),
    );
    if (result.kind !== "pending" || attempt >= attempts) return result;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
}

function outcomeOf(
  result: EngineStepResult,
  pushed: Readonly<{ branch: string; headSha: string }>,
): UnfinishedPushOutcome {
  switch (result.kind) {
    case "completed":
      return { ...pushed, kind: "pushed" };
    case "failed":
      return {
        ...pushed,
        kind: "failed",
        code: result.code,
        reason: result.message,
      };
    default:
      return {
        ...pushed,
        kind: "failed",
        code: "RUN_BRANCH_PUSH_UNAVAILABLE",
        reason: result.kind === "pending"
          ? result.reason ?? "pending"
          : result.kind,
      };
  }
}

export function createUnfinishedRunBranchFollowUp(
  deps: UnfinishedRunBranchDependencies,
) {
  return {
    async afterRunEnded(runId: string): Promise<void> {
      const run = await deps.store.read(runId);
      if (run === null || !UNFINISHED_STATUSES.includes(run.status)) return;
      const { headSha } = run;
      if (headSha === null || headSha === run.pushedHeadSha) return;
      const branch = deps.branchName(runId);
      const result = await pushWithRetries(deps, {
        organizationId: run.organizationId,
        runId,
        taskId: run.taskId,
        repositoryId: run.repositoryId,
        requestedBy: run.requestedBy,
        traceId: crypto.randomUUID().replaceAll("-", ""),
        stepKey: "run_end.push_unfinished_branch",
        iteration: 0,
        action: "delivery.push_run_branch",
        input: { branch, headSha },
      });
      await deps.store.record(run, outcomeOf(result, { branch, headSha }));
    },
    endedRunsAwaitingFollowUp: (limit: number) => deps.store.awaiting(limit),
  };
}
