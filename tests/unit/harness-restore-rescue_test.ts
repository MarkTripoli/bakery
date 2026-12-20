import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  adoptRescuedWork,
  harnessStepScope,
  harnessFault,
  harnessRestoreMarkerPath,
  recordHarnessRestoreTarget,
  recoverHarnessWorktree,
  publishHarnessPatch,
  restoreHarnessWorktree,
  withHarnessRestore,
} from "../../apps/worker/src/harness-common.ts";
import { hooksOffGitArguments } from "../../apps/worker/src/git-process.ts";
import { GIT_EXECUTABLE } from "../../apps/worker/src/git-executable.ts";
import { gitText, prepareScratchRepository } from "../helpers/harness.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";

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
        target.secrets = [];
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

test("crash recovery saves interrupted work without persisting secrets", async () => {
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
    assertEquals(Object.hasOwn(marker, "secrets"), false);

    await writeFile(repo.notesPath, "changed before worker crash\n");
    await writeFile(`${repo.dir}/crashed-work.txt`, "untracked before crash\n");

    assertEquals(
      await recoverHarnessWorktree({ repository: repo.dir, stateDir }),
      "restored",
    );
    assertEquals(
      await gitText(repo.dir, ["show", `${rescuedRef}:crashed-work.txt`]),
      "untracked before crash",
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

test("rejected secret patches never get rescued when reset fails, and rescue scans secrets", async () => {
  const repo = await prepareScratchRepository("harness-rescue-secret-");
  const jobId = "job-secret-rescue";
  const fence = "fence-secret-rescue";
  const rescuedRef = `refs/bakery/rescued/${jobId}-${fence}`;
  const secret = "top-secret-value-12345";
  const stateDir = `${repo.dir}/state`;
  try {
    await mkdir(stateDir, { recursive: true });
    const target = { jobId, fence, secrets: [secret] };
    await recordHarnessRestoreTarget(target, repo.dir, repo.baseSha, stateDir);
    await writeFile(repo.notesPath, `contains ${secret}\n`);
    const publication = await publishHarnessPatch({
      assignment: localAssignment(),
      repository: repo.dir,
      baseSha: repo.baseSha,
      signal: new AbortController().signal,
      publish: () => Promise.reject(new Error("secret patch must not publish")),
      commitMessage: "secret change",
      commitUserEmail: "writer@bakery.local",
      commitUserName: "Writer",
      artifactName: "writer.patch",
      source: "test",
      commitFailureCode: "TEST_COMMIT_FAILED",
      digestMismatchCode: "TEST_DIGEST_MISMATCH",
      secrets: [secret],
      restoreTarget: target,
      restoreStateDir: stateDir,
      restoreStep: () => Promise.resolve(),
    });
    assertEquals("status" in publication, true);
    assertEquals(target.rescueDisabled, true);
    const marker = JSON.parse(
      await readFile(harnessRestoreMarkerPath(stateDir, repo.dir), "utf8"),
    );
    assertEquals(marker.rescueDisabled, true);
    assertEquals(Object.hasOwn(marker, "secrets"), false);
    assertEquals(
      await restoreHarnessWorktree(target, {
        restoreStep: () => Promise.resolve(),
      }),
      null,
    );
    assertEquals(await gitText(repo.dir, ["for-each-ref", rescuedRef]), "");

    const scanTarget = {
      jobId: `${jobId}-scan`,
      fence,
      worktree: repo.dir,
      baseSha: repo.baseSha,
      secrets: [secret],
    };
    assertEquals(
      await restoreHarnessWorktree(scanTarget, {
        restoreStep: () => Promise.resolve(),
      }),
      null,
    );
    assertEquals(
      await gitText(repo.dir, [
        "for-each-ref",
        `refs/bakery/rescued/${jobId}-scan-${fence}`,
      ]),
      "",
    );
  } finally {
    await rm(repo.dir, { recursive: true, force: true });
  }
});

test("a change too large for one bundle keeps its work in the rescue ref", async () => {
  const repo = await prepareScratchRepository("harness-rescue-large-");
  const jobId = "job-large-rescue";
  const fence = "fence-large-rescue";
  const rescuedRef = `refs/bakery/rescued/${jobId}-${fence}`;
  const largePath = `${repo.dir}/large-output.bin`;
  try {
    const large = new Uint8Array(10 * 1024 * 1024 + 1);
    for (let offset = 0; offset < large.length; offset += 65_536) {
      crypto.getRandomValues(large.subarray(offset, offset + 65_536));
    }
    await writeFile(largePath, large);
    const publication = await withHarnessRestore(
      (target) => {
        target.worktree = repo.dir;
        target.baseSha = repo.baseSha;
        target.secrets = ["absent-secret-value"];
        return publishHarnessPatch({
          assignment: localAssignment(),
          repository: repo.dir,
          baseSha: repo.baseSha,
          signal: new AbortController().signal,
          publish: () =>
            Promise.reject(new Error("oversized patch must not publish")),
          commitMessage: "oversized change",
          commitUserEmail: "writer@bakery.local",
          commitUserName: "Writer",
          artifactName: "writer.patch",
          source: "test",
          commitFailureCode: "TEST_COMMIT_FAILED",
          digestMismatchCode: "TEST_DIGEST_MISMATCH",
          secrets: ["absent-secret-value"],
        });
      },
      undefined,
      { jobId, fence },
    );

    assertEquals(publication.status, "failed");
    if (publication.status !== "failed") {
      throw new Error("Expected failed outcome");
    }
    assertEquals(
      publication.fault.detail.includes(
        `large-output.bin is larger than the 10 MiB artifact limit and the change does not fit one bundle, so nothing was published.`,
      ),
      true,
    );
    assertEquals(publication.fault.detail.includes(rescuedRef), true);
    assertEquals(
      await gitText(repo.dir, [
        "cat-file",
        "-s",
        `${rescuedRef}:large-output.bin`,
      ]),
      String(10 * 1024 * 1024 + 1),
    );
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), repo.baseSha);
  } finally {
    await rm(repo.dir, { recursive: true, force: true });
  }
});

test("restore does not create a rescue ref when the saved tree equals the base", async () => {
  const repo = await prepareScratchRepository("harness-rescue-empty-tree-");
  const jobId = "job-empty-tree";
  const fence = "fence-empty-tree";
  const rescuedRef = `refs/bakery/rescued/${jobId}-${fence}`;
  try {
    await gitText(repo.dir, ["commit", "--allow-empty", "-m", "empty advance"]);
    const target = {
      worktree: repo.dir,
      baseSha: repo.baseSha,
      jobId,
      fence,
      secrets: [],
    };

    assertEquals(await restoreHarnessWorktree(target), null);
    assertEquals(await gitText(repo.dir, ["for-each-ref", rescuedRef]), "");
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), repo.baseSha);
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
        target.secrets = [];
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

test("a thrown run names where its work was saved", async () => {
  const repo = await prepareScratchRepository("harness-rescue-");
  try {
    await writeFile(repo.notesPath, "changed before a throw\n");
    const failure = await withHarnessRestore(
      (target) => {
        target.worktree = repo.dir;
        target.baseSha = repo.baseSha;
        return Promise.reject(new Error("boom"));
      },
      undefined,
      { jobId: "job-throw", fence: "1" },
    ).catch((error: Error) => error.message);
    assertEquals(
      failure,
      "boom Recover work from refs/bakery/rescued/job-throw-1.",
    );
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a retry of the same job starts from the work its failed attempt rescued", async () => {
  const repo = await prepareScratchRepository("harness-rescue-retry-");
  const jobId = "6f1c2d3e-0000-4000-8000-000000000001";
  try {
    await writeFile(repo.notesPath, "regenerated before the failed publish\n");
    await withHarnessRestore(
      (target) => {
        target.worktree = repo.dir;
        target.baseSha = repo.baseSha;
        target.secrets = [];
        return Promise.resolve(
          harnessFault("TEST_FAILED", "failed", 500, false),
        );
      },
      undefined,
      { jobId, fence: "1" },
    );
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), repo.baseSha);

    const retry = {
      jobId,
      fence: "2",
      worktree: repo.dir,
      baseSha: repo.baseSha,
    };
    const adopted = await adoptRescuedWork(retry);
    assertEquals(adopted, `refs/bakery/rescued/${jobId}-1`);
    assertEquals(
      await readFile(repo.notesPath, "utf8"),
      "regenerated before the failed publish\n",
    );
    assertEquals(
      await gitText(repo.dir, ["rev-parse", "HEAD^"]),
      repo.baseSha,
    );
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a retry ignores a rescued ref of another job, of another base, or holding a secret", async () => {
  const repo = await prepareScratchRepository("harness-rescue-ignore-");
  const jobId = "6f1c2d3e-0000-4000-8000-000000000002";
  const secret = "top-secret-value-67890";
  try {
    await writeFile(repo.notesPath, "someone else's work\n");
    await withHarnessRestore(
      (target) => {
        target.worktree = repo.dir;
        target.baseSha = repo.baseSha;
        target.secrets = [];
        return Promise.resolve(
          harnessFault("TEST_FAILED", "failed", 500, false),
        );
      },
      undefined,
      { jobId: "6f1c2d3e-0000-4000-8000-0000000000ff", fence: "1" },
    );
    assertEquals(
      await adoptRescuedWork({
        jobId,
        fence: "2",
        worktree: repo.dir,
        baseSha: repo.baseSha,
      }),
      null,
    );

    await writeFile(repo.notesPath, `leaked ${secret}\n`);
    await withHarnessRestore(
      (target) => {
        target.worktree = repo.dir;
        target.baseSha = repo.baseSha;
        target.secrets = [];
        return Promise.resolve(
          harnessFault("TEST_FAILED", "failed", 500, false),
        );
      },
      undefined,
      { jobId, fence: "1" },
    );
    assertEquals(
      await adoptRescuedWork({
        jobId,
        fence: "2",
        worktree: repo.dir,
        baseSha: repo.baseSha,
        secrets: [secret],
      }),
      null,
    );
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), repo.baseSha);

    await writeFile(`${repo.dir}/moved.txt`, "a newer base\n");
    await gitText(repo.dir, ["add", "-A"]);
    await gitText(repo.dir, [
      "-c",
      "user.email=a@bakery.local",
      "-c",
      "user.name=A",
      "commit",
      "-q",
      "-m",
      "newer base",
    ]);
    const newerBase = await gitText(repo.dir, ["rev-parse", "HEAD"]);
    assertEquals(
      await adoptRescuedWork({
        jobId,
        fence: "2",
        worktree: repo.dir,
        baseSha: newerBase,
      }),
      null,
    );
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a new job for the same step adopts the work the job it replaced rescued", async () => {
  const repo = await prepareScratchRepository("harness-rescue-step-");
  const stepScope = harnessStepScope({
    action: "harness.fix",
    input: { bakeryRunId: "6f1c2d3e-0000-4000-8000-0000000000aa" },
  });
  try {
    await writeFile(repo.notesPath, "regenerated contract\n");
    await withHarnessRestore(
      (target) => {
        target.worktree = repo.dir;
        target.baseSha = repo.baseSha;
        target.secrets = [];
        return Promise.resolve(
          harnessFault("TEST_PATCH_TOO_LARGE", "too large", 422, false),
        );
      },
      undefined,
      { jobId: "6f1c2d3e-0000-4000-8000-000000000010", fence: "1", stepScope },
    );
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), repo.baseSha);

    const otherAction = harnessStepScope({
      action: "harness.implement",
      input: { bakeryRunId: "6f1c2d3e-0000-4000-8000-0000000000aa" },
    });
    assertEquals(
      await adoptRescuedWork({
        jobId: "6f1c2d3e-0000-4000-8000-000000000011",
        fence: "1",
        stepScope: otherAction,
        worktree: repo.dir,
        baseSha: repo.baseSha,
      }),
      null,
    );
    assertEquals(await gitText(repo.dir, ["rev-parse", "HEAD"]), repo.baseSha);

    const adopted = await adoptRescuedWork({
      jobId: "6f1c2d3e-0000-4000-8000-000000000012",
      fence: "1",
      stepScope,
      worktree: repo.dir,
      baseSha: repo.baseSha,
    });
    assert(adopted?.startsWith("refs/bakery/rescued-step/"));
    assertEquals(
      await readFile(repo.notesPath, "utf8"),
      "regenerated contract\n",
    );
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a step scope needs the run and names the action and phase", () => {
  assertEquals(
    harnessStepScope({ action: "harness.fix", input: {} }),
    undefined,
  );
  const run = "6f1c2d3e-0000-4000-8000-0000000000aa";
  const first = harnessStepScope({
    action: "harness.implement",
    input: { bakeryRunId: run, phase: { number: 1 } },
  });
  const second = harnessStepScope({
    action: "harness.implement",
    input: { bakeryRunId: run, phase: { number: 2 } },
  });
  assert(first !== undefined && first !== second);
});

async function publishedPatches(repo: {
  readonly dir: string;
  readonly baseSha: string;
}): Promise<string[]> {
  const patches: string[] = [];
  const publication = await publishHarnessPatch({
    assignment: localAssignment(),
    repository: repo.dir,
    baseSha: repo.baseSha,
    signal: new AbortController().signal,
    publish: async (artifact) => {
      if (artifact.artifactType === "patch") {
        patches.push(new TextDecoder().decode(artifact.bytes));
      }
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new Uint8Array(artifact.bytes),
      );
      const sha256 = Array.from(
        new Uint8Array(digest),
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join("");
      return { artifactId: crypto.randomUUID(), sha256 } as never;
    },
    commitMessage: "prefix change",
    commitUserEmail: "writer@bakery.local",
    commitUserName: "Writer",
    artifactName: "writer.patch",
    source: "test",
    commitFailureCode: "TEST_COMMIT_FAILED",
    digestMismatchCode: "TEST_DIGEST_MISMATCH",
  });
  assertEquals("headSha" in publication, true);
  assertEquals(patches.length > 0, true);
  return patches;
}

test("a repository commit hook that rejects the change does not stop the harness commit", async () => {
  const repo = await prepareScratchRepository("harness-commit-hook-");
  try {
    const hooks = join(repo.dir, ".githooks");
    await mkdir(hooks, { recursive: true });
    for (const name of ["pre-commit", "commit-msg"]) {
      await writeFile(join(hooks, name), "#!/bin/sh\nexit 1\n", {
        mode: 0o755,
      });
    }
    await gitText(repo.dir, ["config", "core.hooksPath", ".githooks"]);
    await writeFile(repo.notesPath, "changed while a hook rejects commits\n");
    const patches = await publishedPatches(repo);
    assertEquals(patches.some((patch) => patch.includes("a/notes.txt")), true);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("hooks are turned off on the command line for the real git only", () => {
  assertEquals(hooksOffGitArguments(GIT_EXECUTABLE, ["status"]), [
    "-c",
    "core.hooksPath=/dev/null",
    "status",
  ]);
  assertEquals(hooksOffGitArguments("/usr/bin/node", ["-e", "1"]), [
    "-e",
    "1",
  ]);
});

test("a published patch names its files with a/ and b/ whatever the repository config says", async () => {
  const repo = await prepareScratchRepository("harness-patch-prefix-");
  try {
    await gitText(repo.dir, ["config", "diff.noprefix", "true"]);
    await writeFile(repo.notesPath, "changed with no prefix configured\n");
    for (const patch of await publishedPatches(repo)) {
      assertEquals(
        patch.startsWith("diff --git a/notes.txt b/notes.txt\n"),
        true,
      );
    }
  } finally {
    await rm(repo.dir, { recursive: true, force: true });
  }
});

test("a published patch is plain text whatever colour, external diff or textconv the repository sets", async () => {
  const repo = await prepareScratchRepository("harness-patch-plain-");
  try {
    await gitText(repo.dir, ["config", "color.ui", "always"]);
    await gitText(repo.dir, ["config", "color.diff", "always"]);
    await gitText(repo.dir, ["config", "diff.external", "false"]);
    await gitText(repo.dir, ["config", "diff.shout.textconv", "false"]);
    await writeFile(join(repo.dir, ".gitattributes"), "*.txt diff=shout\n");
    await writeFile(repo.notesPath, "changed under hostile diff config\n");
    for (const patch of await publishedPatches(repo)) {
      assertEquals(patch.includes("\u001b["), false);
      assertEquals(
        patch.includes("diff --git a/notes.txt b/notes.txt\n"),
        true,
      );
      assertEquals(
        patch.includes("+changed under hostile diff config\n"),
        true,
      );
    }
  } finally {
    await rm(repo.dir, { recursive: true, force: true });
  }
});
