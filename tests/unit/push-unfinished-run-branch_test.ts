import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  createUnfinishedRunBranchFollowUp,
  type UnfinishedPushOutcome,
  type UnfinishedRun,
} from "../../apps/server/src/modules/delivery/push-unfinished-run-branch.ts";
import type {
  EngineStepRequest,
  EngineStepResult,
} from "../../apps/server/src/modules/workflow-adapter/engine-steps.ts";

const HEAD = "a".repeat(40);

const limitReached: UnfinishedRun = {
  organizationId: "organization",
  runId: "run-1",
  taskId: "task",
  repositoryId: "repository",
  requestedBy: "person",
  status: "failed",
  headSha: HEAD,
  pushedHeadSha: null,
};

async function ended(
  run: UnfinishedRun,
  answers: readonly EngineStepResult[] = [{ kind: "completed", output: {} }],
) {
  const pushes: EngineStepRequest[] = [];
  const records: UnfinishedPushOutcome[] = [];
  const followUp = createUnfinishedRunBranchFollowUp({
    store: {
      read: () => Promise.resolve(run),
      record: (_, outcome) => {
        records.push(outcome);
        return Promise.resolve();
      },
      awaiting: () => Promise.resolve([]),
    },
    push: (request) => {
      pushes.push(request);
      return Promise.resolve(
        answers[Math.min(pushes.length, answers.length) - 1]!,
      );
    },
    branchName: (runId) => `bakery/run-${runId}`,
    retry: { attempts: 3, delayMs: 0 },
  });
  await followUp.afterRunEnded(run.runId);
  return { pushes, records };
}

const pushed = { kind: "pushed", branch: "bakery/run-run-1", headSha: HEAD };

test("a run that ends limit_reached after changing files has its branch pushed and recorded (#2383)", async () => {
  const { pushes, records } = await ended(limitReached);
  assertEquals(pushes.map((request) => request.input), [
    { branch: "bakery/run-run-1", headSha: HEAD },
  ]);
  assertEquals(records, [pushed as UnfinishedPushOutcome]);
});

test("a canceled run, such as one a dependency stopped, is pushed too", async () => {
  const { records } = await ended({ ...limitReached, status: "canceled" });
  assertEquals(records, [pushed as UnfinishedPushOutcome]);
});

test("a run with no changes, a completed run or an already pushed head is left alone", async () => {
  for (
    const run of [
      { ...limitReached, headSha: null },
      { ...limitReached, status: "completed" },
      { ...limitReached, status: "running" },
      { ...limitReached, pushedHeadSha: HEAD },
    ]
  ) {
    const { pushes, records } = await ended(run);
    assertEquals([pushes.length, records.length], [0, 0]);
  }
});

test("a refused push is recorded as failed", async () => {
  const { records } = await ended(limitReached, [{
    kind: "failed",
    code: "RUN_BRANCH_PUSH_FAILED",
    message: "git push exited 1",
  }]);
  assertEquals(records, [{
    kind: "failed",
    branch: "bakery/run-run-1",
    headSha: HEAD,
    code: "RUN_BRANCH_PUSH_FAILED",
    reason: "git push exited 1",
  }]);
});

test("a push that stays unavailable is retried a bounded number of times, then recorded", async () => {
  const { pushes, records } = await ended(limitReached, [
    { kind: "pending", reason: "git_launcher_timeout" },
  ]);
  assertEquals(pushes.length, 3);
  assertEquals(records, [{
    kind: "failed",
    branch: "bakery/run-run-1",
    headSha: HEAD,
    code: "RUN_BRANCH_PUSH_UNAVAILABLE",
    reason: "git_launcher_timeout",
  }]);
});
