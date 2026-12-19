import { test } from "node:test";
import { writeFile, rm } from "node:fs/promises";
import { assertEquals } from "../helpers/assert.ts";
import { gitText } from "../helpers/harness.ts";
import { makeTempDir } from "../helpers/temp.ts";
import { startFreshFromPinnedBase } from "../../apps/worker/src/harness-common.ts";
import { reviewDiffRange } from "../../apps/worker/src/reviewer.ts";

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
    reviewDiffRange(base, revision),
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
