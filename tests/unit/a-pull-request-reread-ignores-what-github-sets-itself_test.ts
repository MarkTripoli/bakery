import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  classifyReread,
  describeChanges,
} from "../../apps/server/src/modules/delivery/pull-request-reread.ts";
import type { GitHubPullRequest } from "../../apps/server/src/modules/integrations/github-app.ts";

const oldHead = "dd8b91090f3738591f70b8d31bd1623e1f4948fa";
const pushedHead = "249d1c62037407f34a09dd67b9b59df2caf76be2";
const oldBase = "21bf3694cf0c05b81ae36f4934b360f6e5b32eca";
const syncedBase = "c42a1677ee730f66bdcf02add0cb7dec7545fc1f";

const beforePush: GitHubPullRequest = {
  number: 2061,
  state: "open",
  merged: false,
  headSha: pushedHead,
  baseSha: oldBase,
  baseRef: "main",
  mergedSha: null,
  updatedAt: "2026-12-19T19:18:17Z",
  url: "https://github.com/MarkTripoli/bakery/pull/2061",
  openedAt: "2026-12-19T09:22:00Z",
  closedAt: null,
  mergedAt: null,
  additions: 81,
  deletions: 1,
  changedFiles: 2,
};

const synced: GitHubPullRequest = {
  ...beforePush,
  baseSha: syncedBase,
  updatedAt: "2026-12-19T19:18:18Z",
};

test("GitHub moving base.sha after our push does not fail the reread", () => {
  assertEquals(classifyReread(beforePush, synced, pushedHead), {
    kind: "same",
  });
});

test("a check run or bot bumping updated_at alone does not fail the reread", () => {
  assertEquals(
    classifyReread(beforePush, {
      ...beforePush,
      updatedAt: "2026-12-19T19:19:55Z",
    }, null),
    { kind: "same" },
  );
});

test("the old head turning into our pushed head with a new base settles", () => {
  const stale = {
    ...beforePush,
    headSha: oldHead,
    additions: 59,
    updatedAt: "2026-12-19T09:21:30Z",
  };
  assertEquals(classifyReread(stale, synced, pushedHead), {
    kind: "settling",
    towardPushedHead: true,
  });
});

test("diff totals GitHub is still counting at the same head settle", () => {
  assertEquals(
    classifyReread({ ...synced, additions: 59 }, synced, null),
    { kind: "settling", towardPushedHead: false },
  );
});

test("a head nobody in the run pushed fails at once and names the fields", () => {
  const outside = {
    ...synced,
    headSha: "e".repeat(40),
    updatedAt: "2026-12-19T19:18:30Z",
  };
  const reread = classifyReread(synced, outside, pushedHead);
  assertEquals(reread.kind, "changed");
  if (reread.kind !== "changed") return;
  assertEquals(
    describeChanges(reread.changes),
    `headSha ${pushedHead} -> ${"e".repeat(40)}, ` +
      "updatedAt 2026-12-19T19:18:18Z -> 2026-12-19T19:18:30Z",
  );
});

test("a pull request closed or merged by someone else fails at once", () => {
  const closed = { ...synced, state: "closed" as const, closedAt: "x" };
  assertEquals(classifyReread(synced, closed, pushedHead).kind, "changed");
  const merged = {
    ...synced,
    state: "closed" as const,
    merged: true,
    mergedSha: "c".repeat(40),
  };
  const reread = classifyReread(synced, merged, pushedHead);
  assertEquals(reread.kind, "changed");
  if (reread.kind !== "changed") return;
  assertEquals(reread.changes.map((change) => change.field), [
    "state",
    "merged",
    "mergedSha",
  ]);
});

test("a pull request retargeted to another base branch at the same head fails at once", () => {
  const retargeted = {
    ...synced,
    baseRef: "release",
    updatedAt: "2026-12-19T19:18:30Z",
  };
  const reread = classifyReread(synced, retargeted, pushedHead);
  assertEquals(reread.kind, "changed");
  if (reread.kind !== "changed") return;
  assertEquals(reread.changes.map((change) => change.field), [
    "baseRef",
    "updatedAt",
  ]);
});
