import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  continuedPullRequestOf,
  openPullRequestToContinue,
} from "../../apps/server/src/modules/delivery/continued-pull-request.ts";
import { withRunIdentity } from "../../apps/server/src/modules/workflow-adapter/run-identity.ts";
import { openPullRequestOfRun } from "../../apps/web/src/pages/task-delivery/run-after-finish.ts";
import type { DeliveryPullRequest } from "../../apps/web/src/pages/task-delivery/model.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";

const HEAD = "c".repeat(40);
const REPOSITORY = "00000000-0000-4000-8000-000000000001";

function answering(rows: readonly Record<string, unknown>[]) {
  const asked: { text: string; values: unknown[] }[] = [];
  const transaction = {
    query: (text: string, values: unknown[]) => {
      asked.push({ text, values });
      return Promise.resolve({ rows });
    },
  } as unknown as PgTransactionClient;
  return { transaction, asked };
}

test("a completed task with an open pull request continues it on its branch", async () => {
  const { transaction, asked } = answering([{
    number: 1973,
    repository_id: REPOSITORY,
    branch: "bakery/run-earlier",
    head_sha: HEAD,
  }]);
  assertEquals(
    await openPullRequestToContinue(transaction, "org", {
      id: "task",
      repository_id: REPOSITORY,
    }),
    {
      number: 1973,
      repositoryId: REPOSITORY,
      branch: "bakery/run-earlier",
      headSha: HEAD,
    },
  );
  assertEquals(asked[0]!.values, ["org", "task", REPOSITORY]);
  assertEquals(asked[0]!.text.includes("pr.status = 'open'"), true);
});

test("a task with no open pull request has nothing to continue", async () => {
  const { transaction } = answering([]);
  assertEquals(
    await openPullRequestToContinue(transaction, "org", {
      id: "task",
      repository_id: REPOSITORY,
    }),
    null,
  );
  const unasked = answering([]);
  assertEquals(
    await openPullRequestToContinue(unasked.transaction, "org", {
      id: "task",
      repository_id: null,
    }),
    null,
  );
  assertEquals(unasked.asked.length, 0);
});

test("a continuation without a pushed branch or a full head is not continued", () => {
  const base = {
    number: 7,
    repositoryId: REPOSITORY,
    branch: "bakery/run-earlier",
    headSha: HEAD,
  };
  assertEquals(continuedPullRequestOf(base), base);
  assertEquals(continuedPullRequestOf({ ...base, branch: null }), null);
  assertEquals(continuedPullRequestOf({ ...base, headSha: "abc" }), null);
  assertEquals(continuedPullRequestOf({ ...base, number: 0 }), null);
  assertEquals(continuedPullRequestOf(null), null);
});

test("only the implement step of a repository run is told the head to continue from", () => {
  const run = {
    startFresh: false,
    continueFrom: HEAD,
    repository: true,
    runId: "run",
  };
  assertEquals(
    withRunIdentity({}, { ...run, action: "harness.implement" }),
    { continueFrom: HEAD, bakeryRunId: "run" },
  );
  assertEquals(
    withRunIdentity({}, { ...run, action: "harness.review" }),
    { bakeryRunId: "run" },
  );
  assertEquals(
    withRunIdentity({}, {
      ...run,
      action: "harness.implement",
      repository: false,
    }),
    {},
  );
});

const pullRequest: DeliveryPullRequest = {
  id: "pr-1",
  runId: "run-1",
  providerNumber: 1973,
  url: "https://example.test/pull/1973",
  status: "open",
  mergedSha: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  repositoryId: "repo-1",
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
  targetBranch: "main",
  mayMerge: true,
  mergeMethod: "squash",
};

test("a finished run whose pull request is open offers a run that updates it", () => {
  assertEquals(openPullRequestOfRun("completed", [pullRequest], "run-1"), 1973);
  assertEquals(
    openPullRequestOfRun(
      "completed",
      [{ ...pullRequest, status: "merged" }],
      "run-1",
    ),
    null,
  );
  assertEquals(openPullRequestOfRun("running", [pullRequest], "run-1"), null);
  assertEquals(openPullRequestOfRun("completed", undefined, "run-1"), null);
});
