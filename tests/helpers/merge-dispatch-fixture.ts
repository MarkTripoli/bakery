import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import type {
  GitHubAppClient,
  GitHubMergeOutcome,
  GitHubPullRequest,
} from "../../apps/server/src/modules/integrations/github-app.ts";
import {
  enabledConnection,
  type GitHubAppFixture,
  openGitHubAppFixture,
} from "./github-app-registration.ts";

export type { GitHubAppFixture };
import { fakeRepositories } from "./fake-github-app.ts";
import { insertCheckRun } from "./deterministic-checks/run-fixture.ts";
import {
  insertReviewCycle,
  type ReviewRun,
  seedReviewRun,
} from "./review-repair/run-fixture.ts";

export const HEAD = "0123456789abcdef0123456789abcdef01234567";
export const BASE = "2222222222222222222222222222222222222222";
export const POLICY = "c".repeat(64);
export const MERGED = "3333333333333333333333333333333333333333";

export type MergeEvidence = {
  runId: string;
  policyDigest: string;
  reviewCycleId: string;
  checkRunIds: string[];
};

export type Seed = {
  organizationId: string;
  principalId: string;
  repositoryId: string;
  pullRequestId: string;
  fullName: string;
  review: ReviewRun;
  evidence: MergeEvidence;
};

async function seedPullRequest(
  f: GitHubAppFixture,
  connectionId: string,
  resource: { external_id: string; display_name: string },
): Promise<Seed> {
  const organizationId = f.organizationId;
  const principalId = (await f.pgDatabase.query<{ id: string }>(
    `select principal_id as id from bakery.organization_memberships
      where organization_id = $1 and role = 'admin'
      order by created_at, id limit 1`,
    [organizationId],
  )).rows[0]!.id;
  const applicationId = crypto.randomUUID();
  const repositoryId = crypto.randomUUID();
  const conversationId = crypto.randomUUID();
  const taskId = crypto.randomUUID();
  const pullRequestId = crypto.randomUUID();
  const [owner, name] = resource.display_name.split("/");
  await f.pgDatabase.query(
    `insert into bakery.applications (id,organization_id,slug,name)
     values ($1,$2,$3,'Merge Application')`,
    [applicationId, organizationId, `merge-${applicationId}`],
  );
  await f.pgDatabase.query(
    `insert into bakery.repositories (
       id, organization_id, application_id, integration_connection_id,
       provider_repo_id, owner, name, default_branch, version
     ) values ($1,$2,$3,$4,$5,$6,$7,'main',1)`,
    [
      repositoryId,
      organizationId,
      applicationId,
      connectionId,
      resource.external_id,
      owner,
      name,
    ],
  );
  await f.pgDatabase.query(
    `insert into bakery.conversations (
       id,organization_id,application_id,title,created_by
     ) values ($1,$2,$3,'Merge Conversation',$4)`,
    [conversationId, organizationId, applicationId, principalId],
  );
  await f.pgDatabase.query(
    `insert into bakery.tasks (
       id,organization_id,application_id,conversation_id,title,task_type,
       status,priority,created_by
     ) values ($1,$2,$3,$4,'Merge Task','feature','active',50,$5)`,
    [taskId, organizationId, applicationId, conversationId, principalId],
  );
  await f.pgDatabase.query(
    `insert into bakery.pull_requests (
       id,organization_id,task_id,repository_id,provider_number,url,head_sha,
       base_sha,status,version
     ) values ($1,$2,$3,$4,12,$5,$6,$7,'open',1)`,
    [
      pullRequestId,
      organizationId,
      taskId,
      repositoryId,
      `https://github.com/${resource.display_name}/pull/12`,
      HEAD,
      BASE,
    ],
  );
  const review = await seedReviewRun(f.pgDatabase, {
    organizationId,
    principalId,
  });
  const reviewCycleId = await insertReviewCycle(f.pgDatabase, {
    organizationId,
    runId: review.runId,
    runStepId: review.reviewStepId,
    reviewerSessionId: review.reviewerSessionId,
    implementerSessionId: review.implementerSessionId,
    headSha: HEAD,
    baseSha: BASE,
    policyDigest: POLICY,
  });
  const checkRunId = await insertCheckRun(f.pgDatabase, {
    organizationId,
    runId: review.runId,
    headSha: HEAD,
    baseSha: BASE,
    policyDigest: POLICY,
    result: "passed",
  });
  return {
    organizationId,
    principalId,
    repositoryId,
    pullRequestId,
    fullName: resource.display_name,
    review,
    evidence: {
      runId: review.runId,
      policyDigest: POLICY,
      reviewCycleId,
      checkRunIds: [checkRunId],
    },
  };
}

export type Script = {
  pullRequest: GitHubPullRequest;
  checks: { status: string; conclusion: string | null }[];
  merge: GitHubMergeOutcome;
};

export function fakeGitHub(script: Script) {
  const merges: { headSha: string; mergeMethod: string }[] = [];
  const client = {
    readPullRequest: () => Promise.resolve(script.pullRequest),
    listCheckRuns: () =>
      Promise.resolve({
        checkRuns: script.checks.map((run, index) => ({
          id: index + 1,
          name: `check-${index}`,
          headSha: script.pullRequest.headSha,
          status: run.status,
          conclusion: run.conclusion,
          startedAt: null,
          completedAt: null,
          appId: null,
          appSlug: null,
        })),
        hasNext: false,
        totalCount: script.checks.length,
      }),
    mergePullRequest: (request: { headSha: string; mergeMethod: string }) => {
      merges.push({
        headSha: request.headSha,
        mergeMethod: request.mergeMethod,
      });
      return Promise.resolve(script.merge);
    },
  } as unknown as GitHubAppClient;
  return { client, merges };
}

export function openPullRequest(overrides: Partial<GitHubPullRequest> = {}) {
  return {
    number: 12,
    state: "open" as const,
    merged: false,
    headSha: HEAD,
    baseSha: BASE,
    baseRef: "main",
    mergedSha: null,
    updatedAt: "2026-10-01T00:00:00Z",
    url: "https://github.com/acme/widgets/pull/12",
    openedAt: null,
    closedAt: null,
    mergedAt: null,
    additions: null,
    deletions: null,
    changedFiles: null,
    ...overrides,
  };
}

export function contextOf(
  seed: Seed,
  transaction: unknown,
  pullRequestId = seed.pullRequestId,
): ActionContext {
  return {
    request: new Request(
      `http://test/v1/pull-requests/${pullRequestId}/merge`,
      { headers: { "Bakery-Organization-Id": seed.organizationId } },
    ),
    params: { id: pullRequestId },
    requestId: crypto.randomUUID(),
    traceId: crypto.randomUUID(),
    signal: new AbortController().signal,
    authority: {
      organizationId: seed.organizationId,
      subject: { principalId: seed.principalId },
    },
    transaction,
  } as unknown as ActionContext;
}

export async function withMergeFixture(
  run: (
    f: GitHubAppFixture,
    seed: Seed,
    connectionId: string,
  ) => Promise<void>,
) {
  const f = await openGitHubAppFixture();
  try {
    const { connectionId, selected } = await enabledConnection(f, {
      repositories: fakeRepositories(1, ["admin"]),
      selected: 1,
    });
    const seed = await seedPullRequest(f, connectionId, selected[0]);
    await run(f, seed, connectionId);
  } finally {
    await f.finish();
  }
}
