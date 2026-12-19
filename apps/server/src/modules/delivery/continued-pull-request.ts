import type { PgTransactionClient } from "../../platform/database.ts";
import { isGitBranchName } from "../integrations/github-app.ts";

export type ContinuedPullRequest = Readonly<{
  number: number;
  repositoryId: string;
  branch: string;
  headSha: string;
}>;

const FULL_SHA = /^[0-9a-f]{40}$/;

export function continuedPullRequestOf(
  value: unknown,
): ContinuedPullRequest | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const { number, repositoryId, branch, headSha } = record;
  if (
    typeof number !== "number" || !Number.isSafeInteger(number) ||
    number < 1 || typeof repositoryId !== "string" ||
    typeof branch !== "string" || !isGitBranchName(branch) ||
    typeof headSha !== "string" || !FULL_SHA.test(headSha)
  ) return null;
  return { number, repositoryId, branch, headSha };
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
            (select step.output ->> 'branch'
               from bakery.run_steps step
              where step.organization_id = pr.organization_id
                and step.run_id = pr.run_id
                and step.status = 'completed'
                and step.output ->> 'repositoryId' = pr.repository_id::text
                and step.output ? 'branch'
              order by step.position desc, step.iteration desc, step.id desc
              limit 1) as branch
       from bakery.pull_requests pr
      where pr.organization_id = $1 and pr.task_id = $2
        and pr.repository_id = $3 and pr.status = 'open'
        and pr.run_id is not null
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
