import { test } from "node:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { mergeTarget } from "../../apps/worker/src/merge-target.ts";
import { assert, assertEquals } from "../helpers/assert.ts";
import { gitText } from "../helpers/harness.ts";
import { makeTempDir } from "../helpers/temp.ts";

async function commitFile(
  repository: string,
  path: string,
  content: string,
): Promise<string> {
  await writeFile(join(repository, path), content);
  await gitText(repository, ["add", "--", path]);
  await gitText(repository, ["commit", "-m", `change ${path}`]);
  return await gitText(repository, ["rev-parse", "HEAD"]);
}

async function repositoryWithRunBranch() {
  const repository = await makeTempDir({ prefix: "bakery-merge-target-" });
  await gitText(repository, ["init", "-b", "main", "."]);
  await gitText(repository, ["config", "user.email", "test@bakery.local"]);
  await gitText(repository, ["config", "user.name", "Bakery Test"]);
  await commitFile(repository, "other.txt", "start\n");
  const baseSha = await commitFile(repository, "shared.txt", "start\n");
  await gitText(repository, ["checkout", "-b", "run"]);
  const headSha = await commitFile(repository, "shared.txt", "run\n");
  await gitText(repository, ["checkout", "main"]);
  return { repository, baseSha, headSha };
}

async function shallowCopy(
  origin: string,
  commits: readonly string[],
): Promise<string> {
  const copy = await makeTempDir({ prefix: "bakery-merge-shallow-" });
  await gitText(copy, ["init", "."]);
  for (const sha of commits) {
    await gitText(copy, [
      "fetch",
      "--depth=1",
      pathToFileURL(origin).href,
      sha,
    ]);
  }
  return copy;
}

const parentsOf = (repository: string, sha: string) =>
  gitText(repository, ["show", "-s", "--format=%P", sha]);

const fileAt = (repository: string, sha: string, path: string) =>
  gitText(repository, ["show", `${sha}:${path}`]);

test("a target that moved without overlap merges with both changes", async () => {
  const { repository, headSha } = await repositoryWithRunBranch();
  const targetSha = await commitFile(repository, "other.txt", "main\n");

  const outcome = await mergeTarget({ repository, headSha, targetSha });

  assert(outcome.kind === "merged");
  assertEquals(
    await parentsOf(repository, outcome.headSha),
    `${headSha} ${targetSha}`,
  );
  assertEquals(await fileAt(repository, outcome.headSha, "shared.txt"), "run");
  assertEquals(await fileAt(repository, outcome.headSha, "other.txt"), "main");
});

test("an overlapping edit names the conflicting file and moves nothing", async () => {
  const { repository, headSha } = await repositoryWithRunBranch();
  const targetSha = await commitFile(repository, "shared.txt", "main\n");

  const outcome = await mergeTarget({ repository, headSha, targetSha });

  assertEquals(outcome, { kind: "conflict", files: ["shared.txt"] });
  assertEquals(await gitText(repository, ["rev-parse", "HEAD"]), targetSha);
  assertEquals(await gitText(repository, ["status", "--porcelain"]), "");
});

test("a target that did not move leaves the head unchanged", async () => {
  const { repository, baseSha, headSha } = await repositoryWithRunBranch();

  const outcome = await mergeTarget({
    repository,
    headSha,
    targetSha: baseSha,
  });

  assertEquals(outcome, { kind: "current", headSha });
});

test("a shallow copy merges through the supplied merge base", async () => {
  const { repository, baseSha, headSha } = await repositoryWithRunBranch();
  const targetSha = await commitFile(repository, "other.txt", "main\n");
  const copy = await shallowCopy(repository, [baseSha, headSha, targetSha]);

  const outcome = await mergeTarget({
    repository: copy,
    headSha,
    targetSha,
    suppliedMergeBase: baseSha,
  });

  assert(outcome.kind === "merged");
  assertEquals(await fileAt(copy, outcome.headSha, "shared.txt"), "run");
  assertEquals(await fileAt(copy, outcome.headSha, "other.txt"), "main");
});

test("a shallow copy names the conflicting file", async () => {
  const { repository, baseSha, headSha } = await repositoryWithRunBranch();
  const targetSha = await commitFile(repository, "shared.txt", "main\n");
  const copy = await shallowCopy(repository, [baseSha, headSha, targetSha]);

  const outcome = await mergeTarget({
    repository: copy,
    headSha,
    targetSha,
    suppliedMergeBase: baseSha,
  });

  assertEquals(outcome, { kind: "conflict", files: ["shared.txt"] });
});
