import { test } from "node:test";
import { writeFile, rm } from "node:fs/promises";
import { assertEquals } from "../helpers/assert.ts";
import { gitText } from "../helpers/harness.ts";
import { makeTempDir } from "../helpers/temp.ts";
import { startFreshFromPinnedBase } from "../../apps/worker/src/harness-common.ts";
import {
  resolveReviewDiffRange,
  reviewDiffRange,
} from "../../apps/worker/src/reviewer.ts";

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
  return { dir, main, head };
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
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      continuing(repo.main, repo.head),
      "attempt-merge",
      "TEST_HARNESS",
    );
    assertEquals(outcome, null);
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
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      continuing(repo.main, repo.head),
      "attempt-conflict",
      "TEST_HARNESS",
    );
    assertEquals(outcome, null);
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
