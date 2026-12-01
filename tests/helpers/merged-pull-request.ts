import type { PgDatabase } from "@bakery/persistence/postgres";

export type MergeAttemptSeedState = "merged" | "refused" | "unknown";

export type MergedPullRequestSeed = Readonly<{
  organizationId: string;
  taskId: string;
  repositoryId: string;
  runId: string;
  providerNumber: number;
  headSha: string;
  baseSha: string;
  mergedSha: string;
  requestedById: string;
}>;

export async function insertMergeAttempt(
  database: PgDatabase,
  attempt: Readonly<{
    organizationId: string;
    pullRequestId: string;
    repositoryId: string;
    providerNumber: number;
    headSha: string;
    state: MergeAttemptSeedState;
    mergedSha: string | null;
    requestedById: string;
  }>,
): Promise<string> {
  const row = (await database.query<{ id: string }>(
    `insert into bakery.pull_request_merge_attempts (
       organization_id,pull_request_id,repository_id,provider_number,
       base_branch,expected_head_sha,merge_method,state,provider_status,
       merged_sha,requested_by_id,request_id,trace_id,settled_at
     ) values (
       $1,$2,$3,$4,'main',$5,'squash',$6,
       case when $6::text = 'unknown' then null
            when $6::text = 'merged' then 200 else 409 end,
       $7,$8,$9,'seeded-merge-trace',
       case when $6::text = 'unknown' then null else now() end
     )
     returning id`,
    [
      attempt.organizationId,
      attempt.pullRequestId,
      attempt.repositoryId,
      attempt.providerNumber,
      attempt.headSha,
      attempt.state,
      attempt.mergedSha,
      attempt.requestedById,
      `seeded-merge-${crypto.randomUUID()}`,
    ],
  )).rows[0];
  if (!row) throw new Error("MERGE_ATTEMPT_SEED_FAILED");
  return row.id;
}

export async function insertMergedPullRequest(
  database: PgDatabase,
  seed: MergedPullRequestSeed,
): Promise<{ pullRequestId: string; mergeAttemptId: string }> {
  const row = (await database.query<{ id: string }>(
    `insert into bakery.pull_requests (
       id,organization_id,task_id,repository_id,provider_number,url,head_sha,
       base_sha,status,merged_sha,run_id,version
     ) values (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,'merged',$8,$9,1)
     returning id`,
    [
      seed.organizationId,
      seed.taskId,
      seed.repositoryId,
      seed.providerNumber,
      `https://github.com/acme/widgets/pull/${seed.providerNumber}`,
      seed.headSha,
      seed.baseSha,
      seed.mergedSha,
      seed.runId,
    ],
  )).rows[0];
  if (!row) throw new Error("PULL_REQUEST_SEED_FAILED");
  const mergeAttemptId = await insertMergeAttempt(database, {
    organizationId: seed.organizationId,
    pullRequestId: row.id,
    repositoryId: seed.repositoryId,
    providerNumber: seed.providerNumber,
    headSha: seed.headSha,
    state: "merged",
    mergedSha: seed.mergedSha,
    requestedById: seed.requestedById,
  });
  return { pullRequestId: row.id, mergeAttemptId };
}
