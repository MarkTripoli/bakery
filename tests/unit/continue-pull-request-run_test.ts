import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  continuedPullRequestOf,
  openPullRequestToContinue,
  pullRequestForNewRun,
} from "../../apps/server/src/modules/delivery/continued-pull-request.ts";
import { withRunIdentity } from "../../apps/server/src/modules/workflow-adapter/run-identity.ts";
import { openPullRequestOfRun } from "../../apps/web/src/pages/task-delivery/run-after-finish.ts";
import type { DeliveryPullRequest } from "../../apps/web/src/pages/task-delivery/model.ts";
import { registerPullRequest } from "../../apps/server/src/modules/integrations/pull-requests.ts";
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

test("a run after a canceled run still continues the pull request the task opened", async () => {
  const openPullRequest = {
    number: 1971,
    repository_id: REPOSITORY,
    branch: "bakery/run-opened-pr",
    head_sha: HEAD,
  };
  const afterCanceled = answering([openPullRequest]);
  assertEquals(
    await pullRequestForNewRun(afterCanceled.transaction, "org", {
      id: "task",
      repository_id: REPOSITORY,
      status: "canceled",
    }, true),
    {
      number: 1971,
      repositoryId: REPOSITORY,
      branch: "bakery/run-opened-pr",
      headSha: HEAD,
    },
  );
  const afterFailed = answering([openPullRequest]);
  assertEquals(
    (await pullRequestForNewRun(afterFailed.transaction, "org", {
      id: "task",
      repository_id: REPOSITORY,
      status: "failed",
    }, true))?.number,
    1971,
  );
  const stillRunning = answering([openPullRequest]);
  assertEquals(
    await pullRequestForNewRun(stillRunning.transaction, "org", {
      id: "task",
      repository_id: REPOSITORY,
      status: "running",
    }, false),
    null,
  );
  assertEquals(stillRunning.asked.length, 0);
});

test("a draft task with a hand-linked open pull request checks out that pull request's branch", async () => {
  const linked = answering([{
    number: 2286,
    repository_id: REPOSITORY,
    branch: "feature/linked-by-hand",
    head_sha: HEAD,
  }]);
  assertEquals(
    await pullRequestForNewRun(linked.transaction, "org", {
      id: "task",
      repository_id: REPOSITORY,
      status: "draft",
    }, false),
    {
      number: 2286,
      repositoryId: REPOSITORY,
      branch: "feature/linked-by-hand",
      headSha: HEAD,
    },
  );
  const text = linked.asked[0]!.text;
  assertEquals(text.includes("pr.head_branch"), true);
  assertEquals(text.includes("pr.run_id is not null"), false);
});

test("a pull request registered with its head branch stores it for later runs", async () => {
  const { transaction, asked } = answering([]);
  await registerPullRequest(transaction, {
    ...continuing(RUNS[0]!, HEAD),
    headBranch: "feature/linked-by-hand",
  }).catch(() => undefined);
  assertEquals(asked[0]!.text.includes("head_branch"), true);
  assertEquals(asked[0]!.values.includes("feature/linked-by-hand"), true);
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

const ORG = "00000000-0000-4000-8000-0000000000a1";
const TASK = "00000000-0000-4000-8000-0000000000b1";
const PR_ROW = "00000000-0000-4000-8000-0000000000c1";
const RUNS = [
  "00000000-0000-4000-8000-0000000000d1",
  "00000000-0000-4000-8000-0000000000d2",
  "00000000-0000-4000-8000-0000000000d3",
];

function storedPullRequests() {
  const row = {
    id: PR_ROW,
    organizationId: ORG,
    taskId: TASK,
    repositoryId: REPOSITORY,
    providerNumber: 1973,
    url: "https://example.test/pull/1973",
    headSha: "a".repeat(40),
    baseSha: "b".repeat(40),
    status: "open",
    mergedSha: null,
    additions: null,
    deletions: null,
    changedFiles: null,
    providerUpdatedAt: null,
    observedStartedAt: null,
    lastObservedAt: null,
    runId: RUNS[0],
    createdAt: new Date("2026-12-01T10:00:00.000Z"),
    updatedAt: new Date("2026-12-01T10:00:00.000Z"),
    version: 1,
  };
  const transaction = {
    query: (text: string, values: unknown[]) => {
      if (text.includes("insert into")) return Promise.resolve({ rows: [] });
      if (text.includes("update bakery.pull_requests")) {
        row.runId = values[2] as string;
        row.headSha = values[3] as string;
        row.version += 1;
      }
      return Promise.resolve({ rows: [{ ...row }] });
    },
  } as unknown as PgTransactionClient;
  return { transaction, row };
}

function continuing(runId: string, headSha: string) {
  return {
    organizationId: ORG,
    taskId: TASK,
    repositoryId: REPOSITORY,
    providerNumber: 1973,
    url: "https://example.test/pull/1973",
    headSha,
    baseSha: "b".repeat(40),
    runId,
  };
}

test("each continuing run takes over the open pull request it updates", async () => {
  const { transaction } = storedPullRequests();
  for (const [index, runId] of RUNS.slice(1).entries()) {
    const head = String(index + 1).repeat(40);
    const { created, pullRequest } = await registerPullRequest(
      transaction,
      continuing(runId, head),
      { continuesEarlierRun: true },
    );
    assertEquals(created, false);
    assertEquals(pullRequest.runId, runId);
    assertEquals(pullRequest.headSha, head);
    const listed = [{
      ...pullRequest,
      createdAt: pullRequest.createdAt.toISOString(),
      targetBranch: "main",
      mayMerge: true,
      mergeMethod: "squash" as const,
    }];
    assertEquals(openPullRequestOfRun("completed", listed, runId), 1973);
  }
});

test("a run continuing a hand-linked pull request updates its row and opens no second one", async () => {
  const { transaction, row } = storedPullRequests();
  row.runId = null as unknown as string;
  const { created, pullRequest } = await registerPullRequest(
    transaction,
    continuing(RUNS[1]!, "1".repeat(40)),
    { continuesEarlierRun: true },
  );
  assertEquals(created, false);
  assertEquals(pullRequest.id, PR_ROW);
  assertEquals(pullRequest.providerNumber, 1973);
  assertEquals(pullRequest.runId, RUNS[1]);
});

test("a run that does not continue the pull request may not take it over", async () => {
  const { transaction, row } = storedPullRequests();
  let refused = false;
  try {
    await registerPullRequest(transaction, continuing(RUNS[1]!, HEAD));
  } catch {
    refused = true;
  }
  assertEquals(refused, true);
  assertEquals(row.runId, RUNS[0]);
});
