import { test } from "node:test";
import { writeFile, rm } from "node:fs/promises";
import { assertEquals } from "../helpers/assert.ts";
import { gitText } from "../helpers/harness.ts";
import { makeTempDir } from "../helpers/temp.ts";
import type {
  BaseNotMerged,
  MergeBaseSupplier,
  PinnedBaseSupplier,
} from "../../apps/worker/src/harness-common.ts";
import {
  baseNotMergedEvents,
  mergeTreeTakesMergeBase,
  startFreshFromPinnedBase,
  withBaseNotMergedNote,
} from "../../apps/worker/src/harness-common.ts";
import {
  resolveReviewDiffRange,
  reviewDiffRange,
} from "../../apps/worker/src/reviewer.ts";
import { changedPaths } from "../../apps/worker/src/check-changed-tests.ts";

async function commitFile(dir: string, name: string, text = name) {
  await writeFile(`${dir}/${name}`, text);
  await gitText(dir, ["add", "-A"]);
  await gitText(dir, ["commit", "-q", "-m", name]);
  return await gitText(dir, ["rev-parse", "HEAD"]);
}

async function branchBehindMain(prefix: string, mainFile: string) {
  const dir = await makeTempDir({ prefix });
  await gitText(dir, ["init", "-q", "-b", "main"]);
  await gitText(dir, ["config", "user.email", "test@bakery.local"]);
  await gitText(dir, ["config", "user.name", "Test"]);
  const fork = await commitFile(dir, "shared.txt", "shared\n");
  await gitText(dir, ["checkout", "-q", "-b", "pr"]);
  const head = await commitFile(dir, "pr.txt");
  await gitText(dir, ["checkout", "-q", "main"]);
  const main = await commitFile(dir, mainFile, "main moved on\n");
  await gitText(dir, ["checkout", "-q", "--detach", fork]);
  return { dir, main, head, fork };
}

const continuing = (main: string, head: string) => ({
  startFresh: true,
  continueFrom: head,
  repositoryProfile: { baseSha: main },
});

async function changedFiles(dir: string, base: string, revision: string) {
  return (await gitText(dir, [
    "diff",
    "--name-only",
    reviewDiffRange(base, revision, true),
  ])).split("\n").filter(Boolean);
}

test("a branch behind main is reviewed for its own change only", async () => {
  const repo = await branchBehindMain("continued-review-", "newer.txt");
  try {
    assertEquals(await changedFiles(repo.dir, repo.main, repo.head), [
      "pr.txt",
    ]);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a continued run merges main into the pull request before it builds", async () => {
  const repo = await branchBehindMain("continued-merge-", "newer.txt");
  try {
    const skipped: BaseNotMerged[] = [];
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      continuing(repo.main, repo.head),
      "attempt-merge",
      "TEST_HARNESS",
      undefined,
      { onBaseNotMerged: (note) => skipped.push(note) },
    );
    assertEquals(outcome, null);
    assertEquals(skipped, []);
    const head = await gitText(repo.dir, ["rev-parse", "HEAD"]);
    assertEquals(
      await gitText(repo.dir, ["rev-list", "--parents", "-n", "1", head]),
      `${head} ${repo.head} ${repo.main}`,
    );
    assertEquals(await gitText(repo.dir, ["status", "--porcelain"]), "");
    assertEquals(await changedFiles(repo.dir, repo.main, head), ["pr.txt"]);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a continued run whose merge with main conflicts builds on the pull request head", async () => {
  const repo = await branchBehindMain("continued-conflict-", "pr.txt");
  try {
    const skipped: BaseNotMerged[] = [];
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      continuing(repo.main, repo.head),
      "attempt-conflict",
      "TEST_HARNESS",
      undefined,
      { onBaseNotMerged: (note) => skipped.push(note) },
    );
    assertEquals(outcome, null);
    assertEquals(skipped.map((note) => [note.reason, note.baseSha]), [[
      "conflict",
      repo.main,
    ]]);
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), repo.head);
    assertEquals(await gitText(repo.dir, ["status", "--porcelain"]), "");
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a review copy without the merge base falls back to the two-dot range", async () => {
  const repo = await branchBehindMain("continued-shallow-src-", "newer.txt");
  const shallow = await makeTempDir({ prefix: "continued-shallow-" });
  try {
    await gitText(shallow, ["init", "-q"]);
    await gitText(shallow, [
      "fetch",
      "-q",
      "--depth",
      "1",
      `file://${repo.dir}`,
      repo.main,
      repo.head,
    ]);
    const range = await resolveReviewDiffRange(
      shallow,
      repo.main,
      repo.head,
      10_000,
      new AbortController().signal,
    );
    assertEquals(range, `${repo.main}..${repo.head}`);
    const full = await resolveReviewDiffRange(
      repo.dir,
      repo.main,
      repo.head,
      10_000,
      new AbortController().signal,
    );
    assertEquals(full, `${repo.main}...${repo.head}`);
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(shallow, { recursive: true });
  }
});

test("a continued run's merge ignores the machine's hooks and signing config", async () => {
  const repo = await branchBehindMain("continued-config-", "newer.txt");
  const hooks = await makeTempDir({ prefix: "continued-hooks-" });
  try {
    await writeFile(`${hooks}/pre-merge-commit`, "#!/bin/sh\nexit 1\n", {
      mode: 0o755,
    });
    await writeFile(`${hooks}/commit-msg`, "#!/bin/sh\nexit 1\n", {
      mode: 0o755,
    });
    await gitText(repo.dir, ["config", "core.hooksPath", hooks]);
    await gitText(repo.dir, ["config", "commit.gpgsign", "true"]);
    await gitText(repo.dir, ["config", "gpg.program", "/bin/false"]);
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      continuing(repo.main, repo.head),
      "attempt-config",
      "TEST_HARNESS",
    );
    assertEquals(outcome, null);
    const head = await gitText(repo.dir, ["rev-parse", "HEAD"]);
    assertEquals(
      await gitText(repo.dir, ["rev-list", "--parents", "-n", "1", head]),
      `${head} ${repo.head} ${repo.main}`,
    );
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(hooks, { recursive: true });
  }
});

test("a continued run resuming parked work is not merged again", async () => {
  const repo = await branchBehindMain("continued-parked-", "newer.txt");
  try {
    await gitText(repo.dir, ["checkout", "-q", "--detach", repo.head]);
    const parked = await commitFile(repo.dir, "parked.txt");
    await gitText(repo.dir, ["update-ref", "refs/bakery/parked/run-1", parked]);
    await gitText(repo.dir, ["checkout", "-q", "--detach", repo.main]);
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      { ...continuing(repo.main, repo.head), bakeryRunId: "run-1" },
      "attempt-parked",
      "TEST_HARNESS",
    );
    assertEquals(outcome, null);
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), parked);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

async function shallowCopyOf(upstream: string, commit: string) {
  const copy = await makeTempDir({ prefix: "continued-copy-" });
  await gitText(copy, ["init", "-q"]);
  await gitText(copy, ["config", "user.email", "test@bakery.local"]);
  await gitText(copy, ["config", "user.name", "Test"]);
  await gitText(copy, [
    "fetch",
    "-q",
    "--depth=1",
    `file://${upstream}`,
    commit,
  ]);
  await gitText(copy, ["checkout", "-q", "--detach", commit]);
  return copy;
}

function serverSupplying(
  upstream: string,
  asked: string[],
): PinnedBaseSupplier {
  return async (sha, destination) => {
    asked.push(sha);
    const bare = await makeTempDir({ prefix: "continued-server-" });
    try {
      await gitText(bare, ["init", "-q", "--bare"]);
      await gitText(bare, [
        "fetch",
        "-q",
        "--no-tags",
        "--depth=1",
        `file://${upstream}`,
        sha,
      ]);
      await gitText(bare, [
        "bundle",
        "create",
        "-q",
        destination,
        "FETCH_HEAD",
      ]);
    } finally {
      await rm(bare, { recursive: true });
    }
    return true;
  };
}

function serverNaming(
  mergeBase: string | null,
  asked: string[],
): MergeBaseSupplier {
  return (continued) => {
    asked.push(continued);
    return Promise.resolve(mergeBase);
  };
}

test("a continued run on a shallow copy merges main with the server's merge base, so its diff is the pull request's own change", async () => {
  const repo = await branchBehindMain("continued-shallow-merge-", "newer.txt");
  const copy = await shallowCopyOf(repo.dir, repo.main);
  try {
    const bundles: string[] = [];
    const mergeBases: string[] = [];
    const skipped: BaseNotMerged[] = [];
    const outcome = await startFreshFromPinnedBase(
      copy,
      continuing(repo.main, repo.head),
      "attempt-shallow",
      "TEST_HARNESS",
      serverSupplying(repo.dir, bundles),
      {
        readMergeBase: serverNaming(repo.fork, mergeBases),
        onBaseNotMerged: (note) => skipped.push(note),
      },
    );
    assertEquals(outcome, null);
    assertEquals(bundles, [repo.head, repo.fork]);
    assertEquals(mergeBases, [repo.head]);
    assertEquals(skipped, []);
    const head = await gitText(copy, ["rev-parse", "HEAD"]);
    assertEquals(
      await gitText(copy, ["rev-list", "--parents", "-n", "1", head]),
      `${head} ${repo.head} ${repo.main}`,
    );
    assertEquals(await gitText(copy, ["status", "--porcelain"]), "");
    assertEquals(
      (await gitText(copy, ["ls-tree", "--name-only", "HEAD"])).split("\n"),
      ["newer.txt", "pr.txt", "shared.txt"],
    );
    const range = await resolveReviewDiffRange(
      copy,
      repo.main,
      head,
      10_000,
      new AbortController().signal,
    );
    assertEquals(range, `${repo.main}...${head}`);
    assertEquals(
      (await gitText(copy, ["diff", "--name-status", range])).split("\n"),
      ["A\tpr.txt"],
    );
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(copy, { recursive: true });
  }
});

test("a continued run on a shallow copy that already holds the pull request head asks only for the merge base, not the head again", async () => {
  const repo = await branchBehindMain("continued-shallow-held-", "newer.txt");
  const copy = await shallowCopyOf(repo.dir, repo.main);
  try {
    await gitText(copy, [
      "fetch",
      "-q",
      "--depth=1",
      `file://${repo.dir}`,
      repo.head,
    ]);
    const bundles: string[] = [];
    const mergeBases: string[] = [];
    const outcome = await startFreshFromPinnedBase(
      copy,
      continuing(repo.main, repo.head),
      "attempt-held",
      "TEST_HARNESS",
      serverSupplying(repo.dir, bundles),
      { readMergeBase: serverNaming(repo.fork, mergeBases) },
    );
    assertEquals(outcome, null);
    assertEquals(bundles, [repo.fork]);
    assertEquals(mergeBases, [repo.head]);
    assertEquals(
      await gitText(copy, ["diff", "--name-only", `${repo.main}...HEAD`]),
      "pr.txt",
    );
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(copy, { recursive: true });
  }
});

test("a continued run on a shallow copy whose server names no merge base builds on the pull request head and says main was not merged", async () => {
  const repo = await branchBehindMain(
    "continued-shallow-unknown-",
    "newer.txt",
  );
  const copy = await shallowCopyOf(repo.dir, repo.main);
  try {
    const skipped: BaseNotMerged[] = [];
    const outcome = await startFreshFromPinnedBase(
      copy,
      continuing(repo.main, repo.head),
      "attempt-unknown",
      "TEST_HARNESS",
      serverSupplying(repo.dir, []),
      {
        readMergeBase: serverNaming(null, []),
        onBaseNotMerged: (note) => skipped.push(note),
      },
    );
    assertEquals(outcome, null);
    assertEquals(await gitText(copy, ["rev-parse", "HEAD"]), repo.head);
    assertEquals(await gitText(copy, ["status", "--porcelain"]), "");
    assertEquals(skipped.map((note) => note.reason), ["merge_base_unknown"]);
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(copy, { recursive: true });
  }
});

test("a continued run on a shallow copy whose change conflicts with main builds on the pull request head and says main was not merged", async () => {
  const repo = await branchBehindMain("continued-shallow-conflict-", "pr.txt");
  const copy = await shallowCopyOf(repo.dir, repo.main);
  try {
    const skipped: BaseNotMerged[] = [];
    const outcome = await startFreshFromPinnedBase(
      copy,
      continuing(repo.main, repo.head),
      "attempt-shallow-conflict",
      "TEST_HARNESS",
      serverSupplying(repo.dir, []),
      {
        readMergeBase: serverNaming(repo.fork, []),
        onBaseNotMerged: (note) => skipped.push(note),
      },
    );
    assertEquals(outcome, null);
    assertEquals(await gitText(copy, ["rev-parse", "HEAD"]), repo.head);
    assertEquals(await gitText(copy, ["status", "--porcelain"]), "");
    assertEquals(skipped.map((note) => note.reason), ["conflict"]);
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(copy, { recursive: true });
  }
});

test("main not merged reaches the step's prompt and its result events", () => {
  const skipped: BaseNotMerged = {
    reason: "git_too_old",
    baseSha: "a".repeat(40),
    detail: "git version 2.39.2",
  };
  const prompt = withBaseNotMergedNote("Build it.", skipped);
  assertEquals(
    prompt.startsWith(
      "Build it.\n\nBakery did not merge the base branch (aaaaaaaaaaaa)",
    ),
    true,
  );
  assertEquals(prompt.includes("older than 2.40"), true);
  assertEquals(prompt.includes("pull request description"), true);
  assertEquals(withBaseNotMergedNote("Build it.", null), "Build it.");
  const [event] = baseNotMergedEvents(skipped);
  assertEquals(event?.type, "base_not_merged");
  assertEquals(event?.reason, "git_too_old");
  assertEquals(event?.detail, "git version 2.39.2");
  assertEquals(event?.note, prompt.slice("Build it.\n\n".length));
  assertEquals(baseNotMergedEvents(null), []);
});

test("git before 2.40 is known to lack merge-tree --merge-base", () => {
  assertEquals(mergeTreeTakesMergeBase("git version 2.39.2"), false);
  assertEquals(mergeTreeTakesMergeBase("git version 1.9.0"), false);
  assertEquals(mergeTreeTakesMergeBase("git version 2.40.0"), true);
  assertEquals(mergeTreeTakesMergeBase("git version 2.47.1.windows.1"), true);
  assertEquals(mergeTreeTakesMergeBase("git version 3.0.0"), true);
});

test("a shallow copy whose merge with main conflicts reviews and tests only the pull request's own change", async () => {
  const repo = await branchBehindMain("continued-review-fork-", "pr.txt");
  const copy = await shallowCopyOf(repo.dir, repo.main);
  try {
    const outcome = await startFreshFromPinnedBase(
      copy,
      continuing(repo.main, repo.head),
      "attempt-review-fork",
      "TEST_HARNESS",
      serverSupplying(repo.dir, []),
      { readMergeBase: serverNaming(repo.fork, []) },
    );
    assertEquals(outcome, null);
    assertEquals(await gitText(copy, ["rev-parse", "HEAD"]), repo.head);
    const fix = await commitFile(copy, "fix.txt");
    const signal = new AbortController().signal;
    const range = await resolveReviewDiffRange(
      copy,
      repo.main,
      fix,
      10_000,
      signal,
    );
    assertEquals(range, `${repo.fork}..${fix}`);
    assertEquals(
      (await gitText(copy, ["diff", "--name-status", range])).split("\n"),
      ["A\tfix.txt", "A\tpr.txt"],
    );
    assertEquals(await changedPaths(copy, repo.main, fix, 10_000, signal), [
      "fix.txt",
      "pr.txt",
    ]);
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(copy, { recursive: true });
  }
});
