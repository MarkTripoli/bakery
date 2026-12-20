import { test } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertEquals } from "../helpers/assert.ts";
import { gitText, prepareScratchRepository } from "../helpers/harness.ts";
import { withFreeformWorkspace } from "../../apps/worker/src/freeform-checkout.ts";
import type { ExecutionOutcome } from "../../apps/worker/src/executor.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";

const READING_STEPS = ["plan", "research", "outline"];

function assignment(step: string, revision: string): JobAssignment {
  return {
    attemptId: `attempt-readable-${step}`,
    input: { repositoryId: "repository-1", revision },
  } as unknown as JobAssignment;
}

test("plan, research and outline steps read a known file at the base commit", async () => {
  const repo = await prepareScratchRepository("freeform-readable-r-");
  const state = await mkdtemp(join(tmpdir(), "freeform-readable-s-"));
  try {
    await writeFile(join(repo.dir, "known.txt"), "known contents\n");
    await gitText(repo.dir, ["add", "known.txt"]);
    await gitText(repo.dir, ["commit", "--quiet", "-m", "known"]);
    const base = await gitText(repo.dir, ["rev-parse", "HEAD"]);
    for (const step of READING_STEPS) {
      const finished = { status: "succeeded" } as unknown as ExecutionOutcome;
      let read = "";
      const outcome = await withFreeformWorkspace(
        assignment(step, base),
        { repository: () => Promise.resolve(repo.dir), stateDir: state },
        AbortSignal.timeout(60_000),
        async (workspace) => {
          read = await readFile(join(workspace!, "known.txt"), "utf8");
          return finished;
        },
      );
      assertEquals(outcome, finished, step);
      assertEquals(read, "known contents\n", step);
    }
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(state, { recursive: true });
  }
});

test("a checkout with nothing readable fails with the unreadable fault before any model starts", async () => {
  const repo = await prepareScratchRepository("freeform-unreadable-r-");
  const state = await mkdtemp(join(tmpdir(), "freeform-unreadable-s-"));
  try {
    await gitText(repo.dir, [
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "empty",
    ]);
    const base = await gitText(repo.dir, ["rev-parse", "HEAD"]);
    for (const step of READING_STEPS) {
      let started = false;
      const outcome = await withFreeformWorkspace(
        assignment(step, base),
        { repository: () => Promise.resolve(repo.dir), stateDir: state },
        AbortSignal.timeout(60_000),
        () => {
          started = true;
          return Promise.reject(new Error("no model should start"));
        },
      );
      const reported = JSON.stringify(outcome);
      assertEquals(outcome.status, "failed", step);
      assertEquals(started, false, step);
      assertEquals(
        reported.includes("FREEFORM_CHECKOUT_UNREADABLE"),
        true,
        `${step} code`,
      );
      assertEquals(
        reported.includes(`No readable task repository at base commit ${base}`),
        true,
        `${step} message`,
      );
    }
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(state, { recursive: true });
  }
});
