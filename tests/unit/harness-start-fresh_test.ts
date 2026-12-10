import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { rm, writeFile } from "node:fs/promises";
import { startFreshFromPinnedBase } from "../../apps/worker/src/harness-common.ts";
import { gitText, prepareScratchRepository } from "../helpers/harness.ts";

const PREFIX = "TEST_HARNESS";
const ATTEMPT = "attempt-start-fresh";

const inputWith = (baseSha: unknown, startFresh: unknown = true) => ({
  startFresh,
  repositoryProfile: { baseSha },
});

async function commitEarlierChange(dir: string, notesPath: string) {
  await writeFile(notesPath, "an earlier Bakery-built change\n");
  await writeFile(`${dir}/built.txt`, "built by an earlier run\n");
  await gitText(dir, ["add", "-A"]);
  await gitText(dir, ["commit", "-m", "earlier run"]);
  return await gitText(dir, ["rev-parse", "HEAD"]);
}

function faultCode(
  outcome: Awaited<ReturnType<typeof startFreshFromPinnedBase>>,
) {
  return outcome !== null && outcome.status === "failed"
    ? outcome.fault.code
    : undefined;
}

test("a run that does not ask to start fresh leaves the copy alone", async () => {
  const repo = await prepareScratchRepository("start-fresh-off-");
  try {
    const earlier = await commitEarlierChange(repo.dir, repo.notesPath);
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      inputWith(repo.baseSha, false),
      ATTEMPT,
      PREFIX,
    );
    assertEquals(outcome, null);
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), earlier);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("starting fresh resets the copy to the pinned commit and keeps the earlier head under a ref", async () => {
  const repo = await prepareScratchRepository("start-fresh-reset-");
  try {
    const earlier = await commitEarlierChange(repo.dir, repo.notesPath);
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      inputWith(repo.baseSha),
      ATTEMPT,
      PREFIX,
    );
    assertEquals(outcome, null);
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), repo.baseSha);
    assertEquals(await gitText(repo.dir, ["status", "--porcelain"]), "");
    assertEquals(
      await gitText(repo.dir, ["ls-files", "built.txt"]),
      "",
    );
    assertEquals(
      await gitText(repo.dir, [
        "rev-parse",
        `refs/bakery/replaced/${ATTEMPT}`,
      ]),
      earlier,
    );
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a pinned commit the copy does not have is refused and nothing changes", async () => {
  const repo = await prepareScratchRepository("start-fresh-missing-");
  try {
    const earlier = await commitEarlierChange(repo.dir, repo.notesPath);
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      inputWith("f".repeat(40)),
      ATTEMPT,
      PREFIX,
    );
    assertEquals(faultCode(outcome), "TEST_HARNESS_START_FRESH_BASE_MISSING");
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), earlier);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a run that pins no commit is refused and nothing changes", async () => {
  const repo = await prepareScratchRepository("start-fresh-unpinned-");
  try {
    const earlier = await commitEarlierChange(repo.dir, repo.notesPath);
    const outcome = await startFreshFromPinnedBase(
      repo.dir,
      inputWith(null),
      ATTEMPT,
      PREFIX,
    );
    assertEquals(faultCode(outcome), "TEST_HARNESS_START_FRESH_NO_BASE");
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), earlier);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});
