import type { PgTransactionClient } from "../../platform/database.ts";
import {
  type ContinuedBranch,
  continuedBranchOf,
  type ContinuedPullRequest,
  continuedPullRequestOf,
  type NamedStartBranch,
  namedStartBranchOf,
  type RunStartPointCode,
  runStartPointOf,
  type StartFromBaseReason,
} from "@bakery/contracts/continued-pull-request";
import { StandardError } from "@bakery/contracts/http";
import type { ResolvedStartBranch } from "../projects/start-branch.ts";

const PULL_REQUEST_BRANCH_SQL = `coalesce(
  pr.head_branch,
  (select step.output ->> 'branch'
     from bakery.run_steps step
    where step.organization_id = pr.organization_id
      and step.run_id = pr.run_id
      and step.status = 'completed'
      and step.output ->> 'repositoryId' = pr.repository_id::text
      and step.output ? 'branch'
    order by step.position desc, step.iteration desc, step.id desc
    limit 1))`;

export {
  type ContinuedPullRequest,
  continuedPullRequestOf,
  type StartFromBaseReason,
};

export async function readRunStartPoint(
  transaction: Pick<PgTransactionClient, "query">,
  organizationId: string,
  runId: string,
): Promise<{ startPoint?: RunStartPointCode }> {
  const row = (await transaction.query<{ snapshot: unknown }>(
    `select snapshot from bakery.workflow_runs
      where organization_id = $1 and id = $2`,
    [organizationId, runId],
  )).rows[0];
  const startPoint = runStartPointOf(row?.snapshot ?? null);
  return startPoint === null ? {} : { startPoint };
}

export type RerunStartPoint =
  | Readonly<{ continuesBranch: ContinuedBranch }>
  | Readonly<{ startsFromBase: Readonly<{ reason: StartFromBaseReason }> }>;

type EarlierRun = Readonly<{
  repositoryId: string;
  branch: string | null;
  headSha: string | null;
  delivered: boolean;
}>;

function fromBase(reason: StartFromBaseReason): RerunStartPoint {
  return { startsFromBase: { reason } };
}

export function rerunStartPoint(
  earlier: EarlierRun | undefined,
  startFresh: boolean,
): RerunStartPoint {
  if (startFresh) return fromBase("start_fresh");
  if (earlier === undefined) return fromBase("no_earlier_run");
  const branch = continuedBranchOf(earlier);
  if (branch === null) return fromBase("earlier_run_pushed_no_branch");
  if (earlier.delivered) return fromBase("earlier_branch_delivered");
  return { continuesBranch: branch };
}

export async function startPointForRerun(
  transaction: PgTransactionClient,
  organizationId: string,
  task: { id: string; repository_id: string | null },
  startFresh: boolean,
): Promise<RerunStartPoint | null> {
  if (task.repository_id === null) return null;
  if (startFresh) return rerunStartPoint(undefined, true);
  const result = await transaction.query<{
    branch: string | null;
    head_sha: string | null;
    delivered: boolean;
  }>(
    `select pushed.branch, pushed.head_sha,
            exists (select 1
                      from bakery.pull_requests pr
                     where pr.organization_id = run.organization_id
                       and pr.run_id = run.id
                       and pr.status <> 'open') as delivered
       from bakery.workflow_runs run
       left join lateral (
         select step.output ->> 'branch' as branch,
                step.output ->> 'headSha' as head_sha
           from bakery.run_steps step
          where step.organization_id = run.organization_id
            and step.run_id = run.id
            and step.status = 'completed'
            and step.output ->> 'repositoryId' = $3
            and step.output ? 'branch'
            and step.output ? 'headSha'
          order by step.position desc, step.iteration desc, step.id desc
          limit 1) pushed on true
      where run.organization_id = $1 and run.task_id = $2
      order by run.created_at desc, run.id desc
      limit 1`,
    [organizationId, task.id, task.repository_id],
  );
  const row = result.rows[0];
  return rerunStartPoint(
    row === undefined ? undefined : {
      repositoryId: task.repository_id,
      branch: row.branch,
      headSha: row.head_sha,
      delivered: row.delivered,
    },
    false,
  );
}

export async function openPullRequestToContinue(
  transaction: PgTransactionClient,
  organizationId: string,
  task: { id: string; repository_id: string | null },
): Promise<ContinuedPullRequest | null> {
  if (task.repository_id === null) return null;
  const result = await transaction.query<{
    number: number;
    repository_id: string;
    branch: string | null;
    head_sha: string;
  }>(
    `select pr.provider_number as number, pr.repository_id, pr.head_sha,
            ${PULL_REQUEST_BRANCH_SQL} as branch
       from bakery.pull_requests pr
      where pr.organization_id = $1 and pr.task_id = $2
        and pr.repository_id = $3 and pr.status = 'open'
      order by pr.provider_number desc
      limit 1`,
    [organizationId, task.id, task.repository_id],
  );
  const row = result.rows[0];
  if (row === undefined) return null;
  return continuedPullRequestOf({
    number: row.number,
    repositoryId: row.repository_id,
    branch: row.branch,
    headSha: row.head_sha,
  });
}

export type NamedBranchStart = Readonly<{
  continuesBranch: ContinuedBranch;
  startBranch: NamedStartBranch;
  continuesPullRequest?: ContinuedPullRequest;
}>;

export async function startPointForNamedBranch(
  transaction: PgTransactionClient,
  organizationId: string,
  taskId: string,
  resolved: ResolvedStartBranch,
): Promise<NamedBranchStart> {
  const { repositoryId, branch, startSha, headSha } = resolved;
  const open = (await transaction.query<{ number: number; task_id: string }>(
    `select pr.provider_number as number, pr.task_id
       from bakery.pull_requests pr
      where pr.organization_id = $1 and pr.repository_id = $2
        and pr.status = 'open' and ${PULL_REQUEST_BRANCH_SQL} = $3
      order by pr.provider_number desc`,
    [organizationId, repositoryId, branch],
  )).rows;
  const own = open.find((pullRequest) => pullRequest.task_id === taskId);
  if (own === undefined && open.length > 0) {
    throw new StandardError({
      code: "UNPROCESSABLE",
      params: {
        issues: [{
          path: ["startBranch"],
          code: "start_branch_pull_request_elsewhere",
          message: "The open pull request on this branch is another task's.",
        }],
      },
    });
  }
  const pushes = startSha === headSha;
  return {
    continuesBranch: { repositoryId, branch, headSha: startSha },
    startBranch: { branch, pushes },
    ...(pushes && own !== undefined
      ? {
        continuesPullRequest: {
          number: own.number,
          repositoryId,
          branch,
          headSha,
        },
      }
      : {}),
  };
}

export type RunPushTarget = Readonly<{
  repositoryId: string;
  branch: string;
  headSha: string;
}>;

type ContinuationSnapshot =
  | Readonly<{ continuesPullRequest?: unknown; continuesBranch?: unknown }>
  | null;

async function readContinuationSnapshot(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<ContinuationSnapshot> {
  const row = (await transaction.query<{ snapshot: unknown }>(
    `select snapshot from bakery.workflow_runs
      where organization_id = $1 and id = $2`,
    [organizationId, runId],
  )).rows[0];
  return (row?.snapshot ?? null) as ContinuationSnapshot;
}

function pushedNamedBranchOf(
  snapshot: ContinuationSnapshot,
): ContinuedBranch | null {
  return namedStartBranchOf(snapshot)?.pushes === true
    ? continuedBranchOf(snapshot?.continuesBranch ?? null)
    : null;
}

export async function runPushedNamedBranch(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<ContinuedBranch | null> {
  return pushedNamedBranchOf(
    await readContinuationSnapshot(transaction, organizationId, runId),
  );
}

export async function runPushTarget(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<RunPushTarget | null> {
  const snapshot = await readContinuationSnapshot(
    transaction,
    organizationId,
    runId,
  );
  return continuedPullRequestOf(snapshot?.continuesPullRequest ?? null) ??
    pushedNamedBranchOf(snapshot);
}

const STATUSES_WITHOUT_LIVE_RUN: ReadonlySet<string> = new Set([
  "draft",
  "completed",
]);

export async function pullRequestForNewRun(
  transaction: PgTransactionClient,
  organizationId: string,
  task: { id: string; repository_id: string | null; status: string },
  currentRunEnded: boolean,
): Promise<ContinuedPullRequest | null> {
  if (!currentRunEnded && !STATUSES_WITHOUT_LIVE_RUN.has(task.status)) {
    return null;
  }
  return await openPullRequestToContinue(transaction, organizationId, task);
}

export async function runContinuedPullRequest(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<ContinuedPullRequest | null> {
  const result = await transaction.query<{ continued: unknown }>(
    `select snapshot -> 'continuesPullRequest' as continued
       from bakery.workflow_runs
      where organization_id = $1 and id = $2`,
    [organizationId, runId],
  );
  return continuedPullRequestOf(result.rows[0]?.continued ?? null);
}
