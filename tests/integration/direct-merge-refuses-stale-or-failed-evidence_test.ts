import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { withPgTransaction } from "@bakery/persistence/postgres";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { mergePullRequest } from "../../apps/server/src/modules/delivery/merge-dispatch.ts";
import { insertCheckRun } from "../helpers/deterministic-checks/run-fixture.ts";
import { insertReviewCycle } from "../helpers/review-repair/run-fixture.ts";
import {
  BASE,
  contextOf,
  fakeGitHub,
  type GitHubAppFixture,
  HEAD,
  MERGED,
  type MergeEvidence,
  openPullRequest,
  POLICY,
  type Seed,
  withMergeFixture,
} from "../helpers/merge-dispatch-fixture.ts";

const OTHER_HEAD = "4".repeat(40);
const OTHER_BASE = "5".repeat(40);
const OTHER_POLICY = "d".repeat(64);

type Refusal = { code: string; reason: unknown };

function passingGitHub() {
  return fakeGitHub({
    pullRequest: openPullRequest(),
    checks: [{ status: "completed", conclusion: "success" }],
    merge: { kind: "merged", mergedSha: MERGED },
  });
}

async function attemptRows(f: GitHubAppFixture, seed: Seed): Promise<number> {
  const rows = await f.pgDatabase.query<{ count: string }>(
    `select count(*)::text as count from bakery.pull_request_merge_attempts
      where organization_id = $1 and pull_request_id = $2`,
    [seed.organizationId, seed.pullRequestId],
  );
  return Number(rows.rows[0]?.count);
}

async function refusedMerge(
  f: GitHubAppFixture,
  seed: Seed,
  evidence: MergeEvidence,
  expected: { head?: string; base?: string } = {},
): Promise<Refusal> {
  const github = passingGitHub();
  const error = await assertRejects(
    () =>
      withPgTransaction(f.pgDatabase, (transaction) =>
        mergePullRequest(
          { github: github.client, broker: f.broker },
          contextOf(seed, transaction) as ActionContext,
          {
            expectedHeadSha: expected.head ?? HEAD,
            expectedBaseSha: expected.base ?? BASE,
            ...evidence,
            mergeMethod: "squash",
          },
        )),
    StandardError,
  );
  assertEquals(github.merges, []);
  assertEquals(f.github.tokenRequests.length, 0);
  assertEquals(await attemptRows(f, seed), 0);
  return { code: error.code, reason: error.params?.reason };
}

async function reviewCycle(
  f: GitHubAppFixture,
  seed: Seed,
  ordinal: number,
  overrides: {
    headSha?: string;
    baseSha?: string;
    policyDigest?: string;
    blockingCount?: number;
  },
): Promise<string> {
  return await insertReviewCycle(f.pgDatabase, {
    organizationId: seed.organizationId,
    runId: seed.review.runId,
    runStepId: seed.review.reviewStepId,
    reviewerSessionId: seed.review.reviewerSessionId,
    implementerSessionId: seed.review.implementerSessionId,
    ordinal,
    headSha: overrides.headSha ?? HEAD,
    baseSha: overrides.baseSha ?? BASE,
    policyDigest: overrides.policyDigest ?? POLICY,
    status: overrides.blockingCount ? "changes_requested" : "approved",
    findingCount: overrides.blockingCount ?? 0,
    blockingCount: overrides.blockingCount ?? 0,
  });
}

test("a clean review with a failed check is refused before any provider call (#57 AC2)", async () => {
  await withMergeFixture(async (f, seed) => {
    const failed = await insertCheckRun(f.pgDatabase, {
      organizationId: seed.organizationId,
      runId: seed.review.runId,
      headSha: HEAD,
      baseSha: BASE,
      policyDigest: POLICY,
      result: "failed",
      reason: "exit_nonzero",
      exitCode: 1,
    });
    assertEquals(
      await refusedMerge(f, seed, {
        ...seed.evidence,
        checkRunIds: [...seed.evidence.checkRunIds, failed],
      }),
      { code: "STATE_CONFLICT", reason: "checks_not_passed" },
    );
  });
});

test("a review with unaccepted blocking findings is refused before any provider call", async () => {
  await withMergeFixture(async (f, seed) => {
    const blocking = await reviewCycle(f, seed, 1, { blockingCount: 1 });
    assertEquals(
      await refusedMerge(f, seed, {
        ...seed.evidence,
        reviewCycleId: blocking,
      }),
      { code: "STATE_CONFLICT", reason: "review_findings_blocking" },
    );
  });
});

test("a policy, base or candidate that changed after review is refused as stale (#57 AC1)", async () => {
  await withMergeFixture(async (f, seed) => {
    assertEquals(
      await refusedMerge(f, seed, {
        ...seed.evidence,
        policyDigest: OTHER_POLICY,
      }),
      { code: "PRECONDITION_FAILED", reason: "review_evidence_stale" },
    );

    const oldBase = await reviewCycle(f, seed, 1, { baseSha: OTHER_BASE });
    assertEquals(
      await refusedMerge(f, seed, {
        ...seed.evidence,
        reviewCycleId: oldBase,
      }),
      { code: "PRECONDITION_FAILED", reason: "review_evidence_stale" },
    );

    const oldHead = await reviewCycle(f, seed, 2, { headSha: OTHER_HEAD });
    assertEquals(
      await refusedMerge(f, seed, {
        ...seed.evidence,
        reviewCycleId: oldHead,
      }),
      { code: "PRECONDITION_FAILED", reason: "review_evidence_stale" },
    );

    await f.pgDatabase.query(
      "update bakery.pull_requests set head_sha = $3 where organization_id = $1 and id = $2",
      [seed.organizationId, seed.pullRequestId, OTHER_HEAD],
    );
    assertEquals(
      await refusedMerge(f, seed, seed.evidence, { head: OTHER_HEAD }),
      { code: "PRECONDITION_FAILED", reason: "review_evidence_stale" },
    );
  });
});

test("a candidate whose review and checks all pass still merges once", async () => {
  await withMergeFixture(async (f, seed) => {
    const github = passingGitHub();
    const attempt = await withPgTransaction(
      f.pgDatabase,
      (transaction) =>
        mergePullRequest(
          { github: github.client, broker: f.broker },
          contextOf(seed, transaction) as ActionContext,
          {
            expectedHeadSha: HEAD,
            expectedBaseSha: BASE,
            ...seed.evidence,
            mergeMethod: "squash",
          },
        ),
    );
    assertEquals(attempt.state, "merged");
    assertEquals(attempt.mergedSha, MERGED);
    assertEquals(github.merges, [{ headSha: HEAD, mergeMethod: "squash" }]);
    assertEquals(await attemptRows(f, seed), 1);
  });
});
