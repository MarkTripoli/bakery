import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { writeFile, rm } from "node:fs/promises";
import {
  harnessFault,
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
