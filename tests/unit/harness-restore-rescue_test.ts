import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import {
  harnessFault,
  harnessRestoreMarkerPath,
  recordHarnessRestoreTarget,
  recoverHarnessWorktree,
  restoreHarnessWorktree,
  withHarnessRestore,
} from "../../apps/worker/src/harness-common.ts";
import { gitText, prepareScratchRepository } from "../helpers/harness.ts";

test("failed harness work is recoverable from its rescue ref before restore", async () => {
  const repo = await prepareScratchRepository("harness-rescue-");
  const jobId = "job-rescue-test";
  const fence = "fence-rescue-test";
  const rescuedRef = `refs/bakery/rescued/${jobId}-${fence}`;
  try {
    await writeFile(repo.notesPath, "changed before failure\n");
    await writeFile(`${repo.dir}/new-work.txt`, "untracked before failure\n");

    const outcome = await withHarnessRestore(
      (target) => {
        target.worktree = repo.dir;
        target.baseSha = repo.baseSha;
        return Promise.resolve(
          harnessFault("TEST_FAILED", "failed", 500, false),
        );
      },
      undefined,
      { jobId, fence },
    );

    assertEquals(outcome.status, "failed");
    assertEquals(
      await gitText(repo.dir, ["show", `${rescuedRef}:notes.txt`]),
      "changed before failure",
    );
    assertEquals(
      await gitText(repo.dir, ["show", `${rescuedRef}:new-work.txt`]),
      "untracked before failure",
    );
    assertEquals(await gitText(repo.dir, ["status", "--porcelain"]), "");
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), repo.baseSha);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("restore resets and cleans when rescuing work throws", async () => {
  const steps: string[][] = [];
  const rescuedRef = await restoreHarnessWorktree({
    worktree: "/repository",
    baseSha: "base",
  }, {
    rescue: () => Promise.reject(new Error("rescue failed")),
    restoreStep: (_worktree, args) => {
      steps.push([...args]);
      return Promise.resolve();
    },
  });

  assertEquals(rescuedRef, null);
  assertEquals(steps, [["reset", "--hard", "base"], ["clean", "-fd"]]);
});

test("crash recovery rescues work using identity persisted in its marker", async () => {
  const repo = await prepareScratchRepository("harness-marker-rescue-");
  const stateDir = `${repo.dir}/state`;
  const jobId = "job-crash-rescue";
  const fence = "fence-crash-rescue";
  const rescuedRef = `refs/bakery/rescued/${jobId}-${fence}`;
  try {
    await mkdir(stateDir, { recursive: true });
    const target = { jobId, fence };
    await recordHarnessRestoreTarget(target, repo.dir, repo.baseSha, stateDir);
    const marker = JSON.parse(
      await readFile(harnessRestoreMarkerPath(stateDir, repo.dir), "utf8"),
    );
    assertEquals(marker.jobId, jobId);
    assertEquals(marker.fence, fence);

    await writeFile(repo.notesPath, "changed before worker crash\n");
    await writeFile(`${repo.dir}/crashed-work.txt`, "untracked before crash\n");

    assertEquals(
      await recoverHarnessWorktree({ repository: repo.dir, stateDir }),
      "restored",
    );
    assertEquals(
      await gitText(repo.dir, ["show", `${rescuedRef}:notes.txt`]),
      "changed before worker crash",
    );
    assertEquals(await gitText(repo.dir, ["status", "--porcelain"]), "");
  } finally {
    await rm(repo.dir, { recursive: true, force: true });
  }
});

test("crash recovery restores legacy markers without identity", async () => {
  const repo = await prepareScratchRepository("harness-legacy-marker-");
  const stateDir = `${repo.dir}/state`;
  try {
    await mkdir(stateDir, { recursive: true });
    await writeFile(
      harnessRestoreMarkerPath(stateDir, repo.dir),
      JSON.stringify({ worktree: repo.dir, baseSha: repo.baseSha }),
    );
    await writeFile(repo.notesPath, "legacy marker changed work\n");

    assertEquals(
      await recoverHarnessWorktree({ repository: repo.dir, stateDir }),
      "restored",
    );
    assertEquals(
      await gitText(repo.dir, ["show", "HEAD:notes.txt"]),
      "scratch repository baseline",
    );
    assertEquals(await gitText(repo.dir, ["status", "--porcelain"]), "");
  } finally {
    await rm(repo.dir, { recursive: true, force: true });
  }
});

test("rescue reference survives the fault detail limit", async () => {
  const repo = await prepareScratchRepository("harness-rescue-detail-");
  const jobId = "job-detail-test";
  const fence = "fence-detail-test";
  const rescuedRef = `refs/bakery/rescued/${jobId}-${fence}`;
  try {
    await writeFile(repo.notesPath, "changed before failure\n");
    const outcome = await withHarnessRestore(
      (target) => {
        target.worktree = repo.dir;
        target.baseSha = repo.baseSha;
        return Promise.resolve(
          harnessFault("TEST_FAILED", "x".repeat(2_500), 500, false),
        );
      },
      undefined,
      { jobId, fence },
    );

    assertEquals(outcome.status, "failed");
    if (outcome.status !== "failed") throw new Error("Expected failed outcome");
    assertEquals(outcome.fault.detail.length, 2_000);
    assertEquals(
      outcome.fault.detail.endsWith(`Recover work from ${rescuedRef}.`),
      true,
    );
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});
