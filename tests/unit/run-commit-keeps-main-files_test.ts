import { assert, assertEquals } from "../helpers/assert.ts";
import { publishHarnessPatch } from "../../apps/worker/src/harness-common.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";
import { gitText, prepareScratchRepository } from "../helpers/harness.ts";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { test } from "node:test";

const AGENT = ["-c", "user.email=agent@bakery.local", "-c", "user.name=A"];

const MAIN_GAINED = [
  "gained/one.txt",
  "gained/two.txt",
  "gained/three.txt",
  "gained/four.txt",
  "gained/five.txt",
];

const MANY_MAIN_GAINED = Array.from(
  { length: 22 },
  (_, index) => `gained/file-${String(index).padStart(2, "0")}.txt`,
);

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function publishFrom(repository: string, baseSha: string) {
  const published: Uint8Array[] = [];
  const result = await publishHarnessPatch({
    assignment: localAssignment(),
    repository,
    baseSha,
    signal: new AbortController().signal,
    publish: async (artifact) => {
      published.push(artifact.bytes);
      return {
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: await sha256(artifact.bytes),
      };
    },
    commitMessage: "run change",
    commitUserEmail: "writer@bakery.local",
    commitUserName: "Writer",
    artifactName: "writer.patch",
    source: "test",
    commitFailureCode: "TEST_COMMIT_FAILED",
    digestMismatchCode: "TEST_DIGEST_MISMATCH",
  });
  return { result, published };
}

async function mainGainsFilesUnderTheRun(
  repository: string,
  gainedPaths: readonly string[] = MAIN_GAINED,
): Promise<string> {
  await gitText(repository, ["worktree", "add", "-q", "--detach", "other"]);
  const other = `${repository}/other`;
  try {
    await mkdir(`${other}/gained`, { recursive: true });
    for (const path of gainedPaths) {
      await writeFile(`${other}/${path}`, `main's ${path}`);
    }
    await gitText(other, ["add", "-A"]);
    await gitText(other, [...AGENT, "commit", "-q", "-m", "main gains files"]);
    const mainHead = await gitText(other, ["rev-parse", "HEAD"]);
    await gitText(repository, ["update-ref", "refs/heads/main", mainHead]);
    return mainHead;
  } finally {
    await gitText(repository, ["worktree", "remove", "--force", other]);
  }
}

async function loseMainBlob(
  repository: string,
  mainHead: string,
  path: string,
): Promise<void> {
  const blob = await gitText(repository, ["rev-parse", `${mainHead}:${path}`]);
  const looseObject = `${blob.slice(0, 2)}/${blob.slice(2)}`;
  await rm(`${repository}/.git/objects/${looseObject}`);
}

test("a run commit keeps every file main gained while the run worked", async () => {
  const repo = await prepareScratchRepository("run-keeps-main-files-");
  try {
    await writeFile(`${repo.dir}/feature.txt`, "the run's work");
    const mainHead = await mainGainsFilesUnderTheRun(repo.dir);
    const { result } = await publishFrom(repo.dir, repo.baseSha);
    assert("headSha" in result);
    for (const path of MAIN_GAINED) {
      assertEquals(
        await gitText(repo.dir, ["show", `${result.headSha}:${path}`]),
        `main's ${path}`,
      );
    }
    assertEquals(
      await gitText(repo.dir, ["show", `${result.headSha}:feature.txt`]),
      "the run's work",
    );
    assertEquals(
      await gitText(repo.dir, [
        "diff",
        "--name-only",
        "--diff-filter=D",
        mainHead,
        result.headSha,
      ]),
      "",
    );
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a run that wrote its own version of a file main gained names it and publishes nothing", async () => {
  const repo = await prepareScratchRepository("run-keeps-main-files-");
  try {
    await mkdir(`${repo.dir}/gained`, { recursive: true });
    await writeFile(`${repo.dir}/gained/one.txt`, "the run's version");
    await mainGainsFilesUnderTheRun(repo.dir);
    const { result, published } = await publishFrom(repo.dir, repo.baseSha);
    assert("status" in result);
    assert(result.status === "failed");
    assertEquals(result.fault.code, "HARNESS_MAIN_FILES_CONFLICT");
    assertEquals(result.fault.retryable, false);
    assert(result.fault.detail.includes("gained/one.txt"));
    assert(result.fault.detail.includes("Choose which version to keep"));
    assertEquals(published.length, 0);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a run that cannot restore a file main gained names it and publishes nothing", async () => {
  const repo = await prepareScratchRepository("run-keeps-main-files-");
  try {
    await writeFile(`${repo.dir}/feature.txt`, "the run's work");
    const mainHead = await mainGainsFilesUnderTheRun(repo.dir);
    await loseMainBlob(repo.dir, mainHead, "gained/one.txt");
    const { result, published } = await publishFrom(repo.dir, repo.baseSha);
    assert("status" in result);
    assert(result.status === "failed");
    assertEquals(result.fault.code, "HARNESS_MAIN_FILES_NOT_KEPT");
    assertEquals(result.fault.retryable, false);
    for (const path of MAIN_GAINED) {
      assert(result.fault.detail.includes(path));
    }
    assert(result.fault.detail.includes("could not keep them"));
    assertEquals(published.length, 0);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a fault over more than twenty files main gained lists twenty and counts the rest", async () => {
  const repo = await prepareScratchRepository("run-keeps-main-files-");
  try {
    await mkdir(`${repo.dir}/gained`, { recursive: true });
    for (const path of MANY_MAIN_GAINED) {
      await writeFile(`${repo.dir}/${path}`, `the run's ${path}`);
    }
    await mainGainsFilesUnderTheRun(repo.dir, MANY_MAIN_GAINED);
    const { result, published } = await publishFrom(repo.dir, repo.baseSha);
    assert("status" in result);
    assert(result.status === "failed");
    assertEquals(result.fault.code, "HARNESS_MAIN_FILES_CONFLICT");
    for (const path of MANY_MAIN_GAINED.slice(0, 20)) {
      assert(result.fault.detail.includes(path));
    }
    for (const path of MANY_MAIN_GAINED.slice(20)) {
      assert(!result.fault.detail.includes(path));
    }
    assert(result.fault.detail.includes("and 2 more"));
    assertEquals(published.length, 0);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a file the run committed and then removed stays removed", async () => {
  const repo = await prepareScratchRepository("run-keeps-main-files-");
  try {
    await writeFile(`${repo.dir}/scratch.txt`, "a scratch file");
    await gitText(repo.dir, ["add", "-A"]);
    await gitText(repo.dir, [...AGENT, "commit", "-q", "-m", "scratch"]);
    await rm(`${repo.dir}/scratch.txt`);
    await writeFile(`${repo.dir}/feature.txt`, "the run's work");
    const { result } = await publishFrom(repo.dir, repo.baseSha);
    assert("headSha" in result);
    assertEquals(
      await gitText(repo.dir, [
        "ls-tree",
        "--name-only",
        result.headSha,
        "scratch.txt",
      ]),
      "",
    );
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});
