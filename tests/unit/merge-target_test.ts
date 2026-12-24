import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import {
  listedConflicts,
  MERGE_TARGET_ACTION,
  MERGE_TARGET_MESSAGE,
  mergeTarget,
} from "../../apps/worker/src/merge-target.ts";
import type { PublishArtifact } from "../../apps/worker/src/task-brief.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
import { workerActionOutputSchema } from "../../packages/contracts/src/contracts.ts";
import { assert, assertEquals } from "../helpers/assert.ts";
import { gitText, prepareScratchRepository } from "../helpers/harness.ts";
import { reviewProfile } from "../helpers/review-repair/worker-fixtures.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";

type Published = Parameters<PublishArtifact>[0];
type Merged = {
  repositoryId: string;
  headSha: string;
  previousHeadSha: string;
  targetSha: string;
  changed: boolean;
  conflictingFiles: string[];
  omittedConflictingFiles: number;
};

async function commitFile(
  cwd: string,
  file: string,
  content: string,
): Promise<string> {
  await writeFile(join(cwd, file), content);
  await gitText(cwd, ["add", file]);
  await gitText(cwd, ["commit", "-q", "-m", `test: write ${file}`]);
  return await gitText(cwd, ["rev-parse", "HEAD"]);
}

async function movedTarget(
  runFile: string,
  targetFile: string,
) {
  const { dir } = await prepareScratchRepository("bakery-merge-target-");
  const base = await commitFile(dir, "shared.txt", "base\n");
  await gitText(dir, ["checkout", "-q", "-b", "run"]);
  const head = await commitFile(dir, runFile, "run\n");
  await gitText(dir, ["checkout", "-q", "main"]);
  const target = await commitFile(dir, targetFile, "target\n");
  return { dir, base, head, target };
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    bytes as unknown as BufferSource,
  );
  return Buffer.from(digest).toString("hex");
}

async function runMerge(
  repository: string,
  commits: { base: string; head: string; target: string },
  serverMergeBase?: string,
) {
  const published: Published[] = [];
  const profile = await reviewProfile({ baseSha: commits.base });
  const assignment = {
    ...localAssignment(),
    action: MERGE_TARGET_ACTION,
    input: {
      repositoryId: profile.context.repositoryId,
      headSha: commits.head,
      repositoryProfile: profile.context,
    },
  } as JobAssignment;
  const outcome = await mergeTarget(
    {
      repository,
      readTargetHead: () => Promise.resolve(commits.target),
      ...(serverMergeBase === undefined
        ? {}
        : { readMergeBase: () => Promise.resolve(serverMergeBase) }),
      publishFor: () => async (request) => {
        published.push(request);
        return { sha256: await sha256Hex(request.bytes) } as Awaited<
          ReturnType<PublishArtifact>
        >;
      },
    },
    assignment,
    new AbortController().signal,
  );
  return { outcome, published };
}

function completed(
  outcome: Awaited<ReturnType<typeof mergeTarget>>,
): Merged {
  assert(outcome.status === "completed", JSON.stringify(outcome));
  return workerActionOutputSchema(MERGE_TARGET_ACTION).parse(
    outcome.result,
  ) as Merged;
}

test("the conflicting file list is bounded and counts what it leaves out", () => {
  const many = Array.from({ length: 23 }, (_, index) => `file-${index}.txt`);
  assertEquals(listedConflicts(many), {
    conflictingFiles: many.slice(0, 20),
    omittedConflictingFiles: 3,
  });
  const long = Array.from(
    { length: 5 },
    (_, index) => `${index}${"a".repeat(800)}`,
  );
  const bounded = listedConflicts(long);
  assertEquals(bounded.conflictingFiles.map((path) => path.length), [
    500,
    500,
    500,
  ]);
  assert(bounded.conflictingFiles[0]!.endsWith("…"));
  assertEquals(bounded.omittedConflictingFiles, 2);
  assertEquals(listedConflicts([]), {
    conflictingFiles: [],
    omittedConflictingFiles: 0,
  });
});

test("a target that moved without overlap is merged into the run's head", async () => {
  const commits = await movedTarget("run.txt", "target.txt");
  const { outcome, published } = await runMerge(commits.dir, commits);
  const result = completed(outcome);
  assert(result.changed);
  assertEquals(
    [result.conflictingFiles, result.omittedConflictingFiles],
    [[], 0],
  );
  assertEquals(
    await gitText(commits.dir, ["log", "-1", "--format=%P", result.headSha]),
    `${commits.head} ${commits.target}`,
  );
  assertEquals(
    await gitText(commits.dir, ["log", "-1", "--format=%s", result.headSha]),
    MERGE_TARGET_MESSAGE,
  );
  assertEquals(published.length, 1);
  assertEquals(published[0]!.subjectHeadSha, result.headSha);
  assertEquals(published[0]!.subjectBaseSha, commits.head);
});

test("a target the run's head already contains leaves the head unchanged", async () => {
  const commits = await movedTarget("run.txt", "target.txt");
  const { outcome, published } = await runMerge(commits.dir, {
    ...commits,
    target: commits.base,
  });
  const result = completed(outcome);
  assertEquals(result.changed, false);
  assertEquals(result.headSha, commits.head);
  assertEquals(published.length, 0);
});

test("an overlapping edit completes on the unmerged head, names the files and writes nothing", async () => {
  const commits = await movedTarget("shared.txt", "shared.txt");
  const { outcome, published } = await runMerge(commits.dir, commits);
  const { repositoryId: _repositoryId, ...result } = completed(outcome);
  assertEquals(result, {
    headSha: commits.head,
    previousHeadSha: commits.head,
    targetSha: commits.target,
    changed: false,
    conflictingFiles: ["shared.txt"],
    omittedConflictingFiles: 0,
  });
  assertEquals(published.length, 0);
  assertEquals(
    await gitText(commits.dir, ["for-each-ref", "refs/bakery/"]),
    "",
  );
  assertEquals(await gitText(commits.dir, ["status", "--porcelain"]), "");
});

test("a continued run that lacks the pinned base merges from the server's merge base", async () => {
  const origin = await movedTarget("run.txt", "pinned.txt");
  const pinned = origin.target;
  const target = await commitFile(origin.dir, "target.txt", "target\n");
  const { dir } = await prepareScratchRepository("bakery-merge-continued-");
  const url = pathToFileURL(origin.dir).href;
  await gitText(dir, ["fetch", "-q", "--depth=2", url, "run"]);
  await gitText(dir, ["fetch", "-q", "--depth=1", url, "main"]);
  const commits = { base: pinned, head: origin.head, target };

  const unsupplied = await runMerge(dir, commits);
  assert(unsupplied.outcome.status === "failed");
  assertEquals(unsupplied.outcome.fault.code, "MERGE_TARGET_BASE_UNKNOWN");

  const { outcome } = await runMerge(dir, commits, origin.base);
  const result = completed(outcome);
  assert(result.changed);
  for (const [file, content] of [["run", "run"], ["target", "target"]]) {
    assertEquals(
      await gitText(dir, ["show", `${result.headSha}:${file}.txt`]),
      content,
    );
  }
});

test("a shallow copy with no shared history merges from the pinned base", async () => {
  const origin = await movedTarget("run.txt", "target.txt");
  const { dir } = await prepareScratchRepository("bakery-merge-shallow-");
  const url = pathToFileURL(origin.dir).href;
  await gitText(dir, ["fetch", "-q", "--depth=2", url, "run"]);
  await gitText(dir, ["fetch", "-q", "--depth=1", url, "main"]);
  const { outcome } = await runMerge(dir, origin);
  const result = completed(outcome);
  assert(result.changed);
  assertEquals(
    await gitText(dir, ["show", `${result.headSha}:target.txt`]),
    "target",
  );
  assertEquals(
    await gitText(dir, ["show", `${result.headSha}:run.txt`]),
    "run",
  );
});
