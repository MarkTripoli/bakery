import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import { withPgTransaction } from "@bakery/persistence/postgres";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import {
  mergePullRequest,
  reconcileMergeAttempts,
} from "../../apps/server/src/modules/delivery/merge-dispatch.ts";
import { listMergeAttempts } from "../../apps/server/src/modules/delivery/merge-attempts.ts";
import {
  BASE,
  contextOf,
  fakeGitHub,
  HEAD,
  MERGED,
  openPullRequest,
  withMergeFixture,
} from "../helpers/merge-dispatch-fixture.ts";
import { pinTaskToStartBranch } from "../helpers/start-branch-pin.ts";

test("a merge at the exact head is dispatched once and recorded", async () => {
  await withMergeFixture(async (f, seed) => {
    const github = fakeGitHub({
      pullRequest: openPullRequest(),
      checks: [{ status: "completed", conclusion: "success" }],
      merge: { kind: "merged", mergedSha: MERGED },
    });
    const context = contextOf(seed, null);
    const attempt = await withPgTransaction(
      f.pgDatabase,
      (transaction) =>
        mergePullRequest(
          { github: github.client, broker: f.broker },
          { ...context, transaction } as unknown as ActionContext,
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
    assertEquals(attempt.expectedHeadSha, HEAD);
    assert(attempt.settledAt !== null);
    assertEquals(github.merges, [{ headSha: HEAD, mergeMethod: "squash" }]);
    // The durable row carries the platform's own request and trace ids, never
    // a client header or an empty string.
    const audit = (await f.pgDatabase.query<{
      requestId: string;
      traceId: string;
    }>(
      `select request_id as "requestId", trace_id as "traceId"
         from bakery.pull_request_merge_attempts where id = $1`,
      [attempt.id],
    )).rows[0]!;
    assertEquals(audit.requestId, context.requestId);
    assertEquals(audit.traceId, context.traceId);
    assert(audit.requestId !== "" && audit.traceId !== "");
  });
});

test("a moved head is refused before any provider write", async () => {
  await withMergeFixture(async (f, seed) => {
    const github = fakeGitHub({
      pullRequest: openPullRequest({
        headSha: "9".repeat(40),
      }),
      checks: [{ status: "completed", conclusion: "success" }],
      merge: { kind: "merged", mergedSha: MERGED },
    });
    const error = await assertRejects(
      () =>
        withPgTransaction(f.pgDatabase, (transaction) =>
          mergePullRequest(
            { github: github.client, broker: f.broker },
            contextOf(seed, transaction),
            {
              expectedHeadSha: HEAD,
              expectedBaseSha: BASE,
              ...seed.evidence,
              mergeMethod: "squash",
            },
          )),
      StandardError,
    );
    assertEquals((error as StandardError).code, "STATE_CONFLICT");
    assertEquals(github.merges.length, 0);
  });
});

test("an unknown answer is recorded and settled by a read, never resent", async () => {
  await withMergeFixture(async (f, seed) => {
    const github = fakeGitHub({
      pullRequest: openPullRequest(),
      checks: [{ status: "completed", conclusion: "success" }],
      merge: { kind: "unknown" },
    });
    const attempt = await withPgTransaction(
      f.pgDatabase,
      (transaction) =>
        mergePullRequest(
          { github: github.client, broker: f.broker },
          contextOf(seed, transaction),
          {
            expectedHeadSha: HEAD,
            expectedBaseSha: BASE,
            ...seed.evidence,
            mergeMethod: "squash",
          },
        ),
    );
    assertEquals(attempt.state, "unknown");
    assertEquals(attempt.settledAt, null);
    assertEquals(github.merges.length, 1);

    // The reconciliation reads the pull request and settles the attempt; it
    // never sends a second merge.
    const settled = fakeGitHub({
      pullRequest: openPullRequest({ merged: true, mergedSha: MERGED }),
      checks: [],
      merge: { kind: "merged", mergedSha: MERGED },
    });
    const result = await withPgTransaction(
      f.pgDatabase,
      (transaction) =>
        reconcileMergeAttempts(
          { github: settled.client, broker: f.broker },
          contextOf(seed, transaction),
          { pullRequestId: seed.pullRequestId },
        ),
    );
    assertEquals(result, { reconciled: 1, merged: 1, refused: 0 });
    assertEquals(settled.merges.length, 0);
  });
});

test("a pull request's attempts list newest first, keep their stored state and page by keyset", async () => {
  await withMergeFixture(async (f, seed) => {
    const insert = (state: string, minutesAgo: number, pullRequestId: string) =>
      f.pgDatabase.query(
        `insert into bakery.pull_request_merge_attempts (
           organization_id, pull_request_id, repository_id, provider_number,
           base_branch, expected_head_sha, merge_method, state,
           requested_by_id, request_id, trace_id, created_at)
         select $1, $2, $3, 7, 'main', $4, 'squash', $5, $6, 'r', 't',
                now() - make_interval(mins => $7)`,
        [
          seed.organizationId,
          pullRequestId,
          seed.repositoryId,
          HEAD,
          state,
          seed.principalId,
          minutesAgo,
        ],
      );
    await insert("refused", 30, seed.pullRequestId);
    await insert("unknown", 20, seed.pullRequestId);
    await insert("merged", 10, seed.pullRequestId);
    // Another pull request's attempt must never appear in this list.
    const other = crypto.randomUUID();
    await f.pgDatabase.query(
      `insert into bakery.pull_requests (
         id, organization_id, task_id, repository_id, provider_number, url,
         head_sha, base_sha, status)
       select $1, organization_id, task_id, repository_id, 99,
              'https://example.test/pull/99', head_sha, base_sha, 'open'
         from bakery.pull_requests where id = $2`,
      [other, seed.pullRequestId],
    );
    await insert("merged", 5, other);

    const list = (
      pullRequestId: string,
      query: { cursor?: string; limit?: number } = {},
    ) =>
      withPgTransaction(
        f.pgDatabase,
        (transaction) =>
          listMergeAttempts(
            transaction,
            seed.organizationId,
            seed.principalId,
            "test-cursor-secret",
            { pullRequestId, ...query },
          ),
      );
    const first = await list(seed.pullRequestId, { limit: 2 });
    assertEquals(first.items.map((item) => item.state), ["merged", "unknown"]);
    assert(first.nextCursor !== null);
    const second = await list(seed.pullRequestId, {
      limit: 2,
      cursor: first.nextCursor!,
    });
    assertEquals(second.items.map((item) => item.state), ["refused"]);
    assertEquals(second.nextCursor, null);
    // An unknown attempt reads as unknown and unsettled.
    const unknown = first.items.find((item) => item.state === "unknown")!;
    assertEquals(unknown.settledAt, null);
    // Nothing leaks across pull requests, and a foreign id is an empty page.
    assertEquals((await list(other)).items.length, 1);
    assertEquals((await list(crypto.randomUUID())).items.length, 0);
    // A cursor made for one pull request is refused for another.
    await assertRejects(
      () => list(other, { cursor: first.nextCursor! }),
      StandardError,
    );
  });
});

test("a merge for a task pinned to a start branch targets that branch", async () => {
  await withMergeFixture(async (f, seed) => {
    const task = (await f.pgDatabase.query<{ id: string }>(
      `select task_id as id from bakery.pull_requests where id = $1`,
      [seed.pullRequestId],
    )).rows[0]!;
    await pinTaskToStartBranch(f.pgDatabase, {
      organizationId: seed.organizationId,
      repositoryId: seed.repositoryId,
      taskId: task.id,
      createdBy: seed.principalId,
      branch: "feature/start-here",
    });
    const github = fakeGitHub({
      pullRequest: openPullRequest(),
      checks: [{ status: "completed", conclusion: "success" }],
      merge: { kind: "merged", mergedSha: MERGED },
    });
    const attempt = await withPgTransaction(
      f.pgDatabase,
      (transaction) =>
        mergePullRequest(
          { github: github.client, broker: f.broker },
          contextOf(seed, transaction),
          {
            expectedHeadSha: HEAD,
            expectedBaseSha: BASE,
            ...seed.evidence,
            mergeMethod: "squash",
          },
        ),
    );
    assertEquals(attempt.state, "merged");
    const stored = await f.pgDatabase.query<{ baseBranch: string }>(
      `select base_branch as "baseBranch"
         from bakery.pull_request_merge_attempts where id = $1`,
      [attempt.id],
    );
    assertEquals(stored.rows[0]!.baseBranch, "feature/start-here");
  });
});
