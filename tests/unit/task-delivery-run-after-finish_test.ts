import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  finishedWithoutPullRequest,
  preferredDeliverPreset,
  runDelivers,
} from "../../apps/web/src/pages/task-delivery/run-after-finish.ts";
import type { DeliveryPullRequest } from "../../apps/web/src/pages/task-delivery/model.ts";

const pullRequest: DeliveryPullRequest = {
  id: "pr-1",
  runId: "run-1",
  providerNumber: 7,
  url: "https://example.test/pull/7",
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

test("a completed run that opened no pull request offers a new run", () => {
  assertEquals(finishedWithoutPullRequest("completed", [], "run-1"), true);
});

test("a completed run with a pull request offers no new run", () => {
  assertEquals(
    finishedWithoutPullRequest("completed", [pullRequest], "run-1"),
    false,
  );
});

test("an unread pull request list or an unfinished run offers no new run", () => {
  assertEquals(
    finishedWithoutPullRequest("completed", undefined, "run-1"),
    false,
  );
  for (const status of ["running", "failed", "canceled", "paused"]) {
    assertEquals(finishedWithoutPullRequest(status, [], "run-1"), false);
  }
});

test("the new run preselects the small Deliver workflow first", () => {
  assertEquals(
    preferredDeliverPreset(["fixed-coding", "deliver-full", "deliver-oneshot"]),
    "deliver-oneshot",
  );
  assertEquals(
    preferredDeliverPreset(["fixed-coding", "deliver-full"]),
    "deliver-full",
  );
  assertEquals(preferredDeliverPreset(["fixed-coding"]), undefined);
});

test("a run started from a Deliver preset delivers and any other run does not", () => {
  for (
    const id of [
      "deliver-oneshot",
      "deliver-lean",
      "deliver-full",
      "deliver-prd",
    ]
  ) {
    assertEquals(runDelivers(id), true);
  }
  for (const id of ["fixed-coding", "fixed-coding-reviewed", null, undefined]) {
    assertEquals(runDelivers(id), false);
  }
});
