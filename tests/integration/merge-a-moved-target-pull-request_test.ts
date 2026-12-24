import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { withPgTransaction } from "@bakery/persistence/postgres";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { mergePullRequest } from "../../apps/server/src/modules/delivery/merge-dispatch.ts";
import { createMergeEntry } from "../../apps/server/src/modules/delivery/merge-entries.ts";
import { processMergeEntry } from "../../apps/server/src/modules/delivery/merge-queue.ts";
import { insertCheckRun } from "../helpers/deterministic-checks/run-fixture.ts";
import { seedReviewRun } from "../helpers/review-repair/run-fixture.ts";
import {
  BASE,
  contextOf,
  fakeGitHub,
  type GitHubAppFixture,
  HEAD,
  MERGED,
  openPullRequest,
  POLICY,
  type Seed,
  withMergeFixture,
} from "../helpers/merge-dispatch-fixture.ts";

const MERGED_HEAD = "6".repeat(40);
const TARGET = "7".repeat(40);
const PUSHED = "8".repeat(40);

async function recordTargetMerge(
  f: GitHubAppFixture,
  seed: Seed,
  runId: string,
  status: "completed" | "running" = "completed",
): Promise<void> {
  const stepId = crypto.randomUUID();
  await f.pgDatabase.query(
    `insert into bakery.run_steps (id, organization_id, run_id, step_key,
       position, iteration, status, input, output)
     values ($1, $2, $3, 'merge_target', 7, 0, $4, '{}', $5::jsonb)`,
    [
      stepId,
      seed.organizationId,
      runId,
      status,
      JSON.stringify({
        repositoryId: seed.repositoryId,
        headSha: MERGED_HEAD,
        previousHeadSha: HEAD,
        targetSha: TARGET,
        changed: true,
        conflictingFiles: [],
        omittedConflictingFiles: 0,
      }),
    ],
  );
  await f.pgDatabase.query(
    `insert into bakery.jobs (id, organization_id, run_step_id, action, status,
       current_fence)
     values ($1, $2, $3, 'delivery.merge_target', $4, 1)`,
    [crypto.randomUUID(), seed.organizationId, stepId, status],
  );
}

async function movePullRequest(
  f: GitHubAppFixture,
  seed: Seed,
  headSha: string,
): Promise<void> {
  await f.pgDatabase.query(
    `update bakery.pull_requests set head_sha = $3, base_sha = $4
      where organization_id = $1 and id = $2`,
    [seed.organizationId, seed.pullRequestId, headSha, TARGET],
  );
}

async function passedAt(
  f: GitHubAppFixture,
  seed: Seed,
  headSha: string,
): Promise<string> {
  return await insertCheckRun(f.pgDatabase, {
    organizationId: seed.organizationId,
    runId: seed.review.runId,
    headSha,
    baseSha: BASE,
    policyDigest: POLICY,
    result: "passed",
  });
}

function githubAt(headSha: string) {
  return fakeGitHub({
    pullRequest: openPullRequest({ headSha, baseSha: TARGET }),
    checks: [{ status: "completed", conclusion: "success" }],
    merge: { kind: "merged", mergedSha: MERGED },
  });
}

function directMerge(
  f: GitHubAppFixture,
  seed: Seed,
  github: ReturnType<typeof githubAt>,
  headSha: string,
  checkRunIds: string[],
) {
  return withPgTransaction(f.pgDatabase, (transaction) =>
    mergePullRequest(
      { github: github.client, broker: f.broker },
      contextOf(seed, transaction) as ActionContext,
      {
        ...seed.evidence,
        checkRunIds,
        expectedHeadSha: headSha,
        expectedBaseSha: TARGET,
        mergeMethod: "squash",
      },
    ));
}

async function refusedReason(
  f: GitHubAppFixture,
  seed: Seed,
  headSha: string,
  checkRunIds: string[],
): Promise<unknown> {
  const github = githubAt(headSha);
  const error = await assertRejects(
    () => directMerge(f, seed, github, headSha, checkRunIds),
    StandardError,
  );
  assertEquals(github.merges, []);
  return error.params?.reason;
}

test("a pull request holding the merged target merges directly", async () => {
  await withMergeFixture(async (f, seed) => {
    await recordTargetMerge(f, seed, seed.review.runId);
    await movePullRequest(f, seed, MERGED_HEAD);
    const check = await passedAt(f, seed, MERGED_HEAD);
    const github = githubAt(MERGED_HEAD);
    const attempt = await directMerge(f, seed, github, MERGED_HEAD, [check]);
    assertEquals(attempt.state, "merged");
    assertEquals(github.merges, [{
      headSha: MERGED_HEAD,
      mergeMethod: "squash",
    }]);
  });
});

test("a pull request holding the merged target merges through the queue", async () => {
  await withMergeFixture(async (f, seed) => {
    await recordTargetMerge(f, seed, seed.review.runId);
    await movePullRequest(f, seed, MERGED_HEAD);
    const check = await passedAt(f, seed, MERGED_HEAD);
    const entry = await withPgTransaction(
      f.pgDatabase,
      (transaction) =>
        createMergeEntry(transaction, seed.organizationId, seed.principalId, {
          requestId: crypto.randomUUID(),
          traceId: crypto.randomUUID(),
          create: {
            ...seed.evidence,
            checkRunIds: [check],
            pullRequestId: seed.pullRequestId,
            repositoryId: seed.repositoryId,
            targetBranch: "main",
            expectedHeadSha: MERGED_HEAD,
            expectedBaseSha: TARGET,
          },
        }),
    );
    const github = githubAt(MERGED_HEAD);
    const result = await processMergeEntry(
      { github: github.client, broker: f.broker },
      f.pgDatabase,
      {
        organizationId: seed.organizationId,
        mergeEntryId: entry.id,
        traceId: crypto.randomUUID(),
      },
      new AbortController().signal,
    );
    assertEquals(result.kind, "processed");
    assertEquals(github.merges, [{
      headSha: MERGED_HEAD,
      mergeMethod: "squash",
    }]);
  });
});

test("a commit pushed after the recorded merge is refused", async () => {
  await withMergeFixture(async (f, seed) => {
    await recordTargetMerge(f, seed, seed.review.runId);
    await movePullRequest(f, seed, PUSHED);
    const check = await passedAt(f, seed, PUSHED);
    assertEquals(
      await refusedReason(f, seed, PUSHED, [check]),
      "review_evidence_stale",
    );
  });
});

test("checks of the reviewed commit alone do not admit the merged head", async () => {
  await withMergeFixture(async (f, seed) => {
    await recordTargetMerge(f, seed, seed.review.runId);
    await movePullRequest(f, seed, MERGED_HEAD);
    assertEquals(
      await refusedReason(f, seed, MERGED_HEAD, seed.evidence.checkRunIds),
      "check_evidence_stale",
    );
  });
});

test("a merge recorded by another run or an unfinished step does not count", async () => {
  await withMergeFixture(async (f, seed) => {
    const other = await seedReviewRun(f.pgDatabase, {
      organizationId: seed.organizationId,
      principalId: seed.principalId,
    });
    await recordTargetMerge(f, seed, other.runId);
    await recordTargetMerge(f, seed, seed.review.runId, "running");
    await movePullRequest(f, seed, MERGED_HEAD);
    const check = await passedAt(f, seed, MERGED_HEAD);
    assertEquals(
      await refusedReason(f, seed, MERGED_HEAD, [check]),
      "review_evidence_stale",
    );
  });
});
