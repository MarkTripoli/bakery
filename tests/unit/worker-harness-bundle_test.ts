import { assert, assertEquals, assertFalse } from "../helpers/assert.ts";
import {
  CONTINUED_MERGE_REF,
  HARNESS_BUNDLE_MEDIA_TYPE,
  harnessBundleFits,
  publishHarnessPatch,
} from "../../apps/worker/src/harness-common.ts";
import { MAX_ARTIFACT_BYTES } from "../../packages/contracts/src/catalog-literals.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";
import { gitText, prepareScratchRepository } from "../helpers/harness.ts";
import { readFile, rm, writeFile } from "node:fs/promises";
import { makeTempDir } from "../helpers/temp.ts";
import { test } from "node:test";

type Published = {
  mediaType: string;
  artifactType: string;
  name: string;
  bytes: Uint8Array;
  subjectHeadSha?: string;
  subjectBaseSha?: string;
};

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function publishFrom(
  repository: string,
  baseSha: string,
  requireChanges = false,
  secrets: readonly string[] = [],
) {
  const published: Published[] = [];
  const result = await publishHarnessPatch({
    assignment: localAssignment(),
    repository,
    baseSha,
    signal: new AbortController().signal,
    publish: async (artifact) => {
      published.push(artifact);
      return {
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: await sha256(artifact.bytes),
      };
    },
    commitMessage: "bundle change",
    commitUserEmail: "writer@bakery.local",
    commitUserName: "Writer",
    artifactName: "writer.patch",
    source: "test",
    commitFailureCode: "TEST_COMMIT_FAILED",
    digestMismatchCode: "TEST_DIGEST_MISMATCH",
    requireChanges,
    secrets,
  });
  return { result, published };
}

test("a published run carries a git bundle whose only tip is the head and that unbundles onto the base", async () => {
  const repo = await prepareScratchRepository("harness-bundle-");
  const clone = await makeTempDir({ prefix: "harness-bundle-clone-" });
  try {
    await writeFile(`${repo.dir}/feature.txt`, "new work");
    const { result, published } = await publishFrom(repo.dir, repo.baseSha);
    assert("headSha" in result);
    assertEquals(result.artifacts.length, 2);
    const bundle = published.find((item) =>
      item.mediaType === HARNESS_BUNDLE_MEDIA_TYPE
    );
    assert(bundle !== undefined);
    assertEquals(bundle.artifactType, "other");
    assertEquals(bundle.name, "writer.patch.bundle");
    assertEquals(bundle.subjectHeadSha, result.headSha);
    assertEquals(bundle.subjectBaseSha, repo.baseSha);
    assertEquals(
      await gitText(repo.dir, ["for-each-ref", "refs/bakery"]),
      "",
    );

    const file = `${clone}/run.bundle`;
    await writeFile(file, bundle.bytes);
    await gitText(clone, ["init", "-b", "main", "repo"]);
    const target = `${clone}/repo`;
    const heads = (await gitText(target, ["bundle", "list-heads", file]))
      .split("\n").filter(Boolean);
    assertEquals(heads.length, 1);
    assertEquals(heads[0]!.split(" ")[0], result.headSha);
    await gitText(target, ["fetch", repo.dir, repo.baseSha]);
    await gitText(target, [
      "fetch",
      file,
      "refs/bakery/candidate:refs/heads/run",
    ]);
    assertEquals(
      await gitText(target, ["rev-parse", "refs/heads/run"]),
      result.headSha,
    );
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(clone, { recursive: true });
  }
});

test("a secret held only by an earlier commit of the run stops the publication", async () => {
  const secret = "ghs_secretThatMustNeverBePublished0123456789";
  for (const place of ["file", "message", "author", "name", "root"]) {
    const repo = await prepareScratchRepository("harness-bundle-");
    try {
      const leak = place === "name" ? secret : "leak.txt";
      if (place === "root") {
        await gitText(repo.dir, ["checkout", "-q", "--orphan", "other"]);
      }
      await writeFile(
        `${repo.dir}/${leak}`,
        place === "file" || place === "root" ? secret : "nothing here",
      );
      await gitText(repo.dir, ["add", "-A"]);
      await gitText(repo.dir, [
        "-c",
        "user.email=agent@bakery.local",
        "-c",
        `user.name=${place === "author" ? secret : "Agent"}`,
        "commit",
        "-q",
        "-m",
        place === "message" ? secret : "add a file",
      ]);
      await rm(`${repo.dir}/${leak}`);
      if (place === "root") {
        await gitText(repo.dir, [
          "-c",
          "user.email=agent@bakery.local",
          "-c",
          "user.name=Agent",
          "commit",
          "-q",
          "-a",
          "-m",
          "drop the file",
        ]);
        await gitText(repo.dir, ["checkout", "-q", "main"]);
        await gitText(repo.dir, [
          "-c",
          "user.email=agent@bakery.local",
          "-c",
          "user.name=Agent",
          "merge",
          "-q",
          "--allow-unrelated-histories",
          "-X",
          "ours",
          "-m",
          "merge",
          "other",
        ]);
      }
      await writeFile(`${repo.dir}/feature.txt`, "new work");
      const { result, published } = await publishFrom(
        repo.dir,
        repo.baseSha,
        false,
        [secret],
      );
      assert("status" in result, place);
      assertEquals(published.length, 0, place);
    } finally {
      await rm(repo.dir, { recursive: true });
    }
  }
});

function repeatedJson(bytes: number): string {
  const row = `{"name":"Contract","fields":["id","title","status"]},\n`;
  return `[${row.repeat(Math.ceil(bytes / row.length))}{}]\n`;
}

function randomBytes(bytes: number): Uint8Array {
  const buffer = new Uint8Array(bytes);
  for (let offset = 0; offset < bytes; offset += 65_536) {
    crypto.getRandomValues(buffer.subarray(offset, offset + 65_536));
  }
  return buffer;
}

for (const secrets of [[], ["unrelated-secret-value-0001"]]) {
  test(`a regenerated file over the artifact limit lands through the bundle (${secrets.length} secrets)`, async () => {
    const repo = await prepareScratchRepository("harness-bundle-large-");
    const clone = await makeTempDir({ prefix: "harness-bundle-clone-" });
    try {
      const contents = repeatedJson(MAX_ARTIFACT_BYTES + 1_024);
      await writeFile(`${repo.dir}/contracts.json`, contents);
      await writeFile(`${repo.dir}/small.txt`, "small change");
      const { result, published } = await publishFrom(
        repo.dir,
        repo.baseSha,
        false,
        secrets,
      );
      assert("headSha" in result);
      const patch = published.find((item) => item.artifactType === "patch");
      assert(patch !== undefined);
      assert(patch.bytes.byteLength <= MAX_ARTIFACT_BYTES);
      assertEquals(patch.metadata?.omittedPaths, ["contracts.json"]);
      assertEquals(patch.metadata?.omittedPathCount, 1);
      assert(new TextDecoder().decode(patch.bytes).includes("b/small.txt"));
      const bundle = published.find((item) =>
        item.mediaType === HARNESS_BUNDLE_MEDIA_TYPE
      );
      assert(bundle !== undefined);
      assert(bundle.bytes.byteLength <= MAX_ARTIFACT_BYTES);

      const file = `${clone}/run.bundle`;
      await writeFile(file, bundle.bytes);
      await gitText(clone, ["init", "-q", "-b", "main", "repo"]);
      const target = `${clone}/repo`;
      await gitText(target, ["fetch", "-q", repo.dir, repo.baseSha]);
      await gitText(target, [
        "fetch",
        "-q",
        file,
        "refs/bakery/candidate:refs/heads/run",
      ]);
      await gitText(target, ["checkout", "-q", "run"]);
      assertEquals(
        await readFile(`${target}/contracts.json`, "utf8"),
        contents,
      );
      assertEquals(
        await readFile(`${target}/small.txt`, "utf8"),
        "small change",
      );
    } finally {
      await rm(repo.dir, { recursive: true });
      await rm(clone, { recursive: true });
    }
  });
}

test("files each under the limit whose patch exceeds it publish through the bundle", async () => {
  const repo = await prepareScratchRepository("harness-bundle-medium-");
  try {
    const share = Math.ceil(MAX_ARTIFACT_BYTES / 3);
    for (const name of ["a.json", "b.json", "c.json", "d.json"]) {
      await writeFile(`${repo.dir}/${name}`, repeatedJson(share));
    }
    await writeFile(`${repo.dir}/small.txt`, "small change");
    const { result, published } = await publishFrom(repo.dir, repo.baseSha);
    assert("headSha" in result);
    const patch = published.find((item) => item.artifactType === "patch");
    assert(patch !== undefined);
    assert(patch.bytes.byteLength <= MAX_ARTIFACT_BYTES);
    const omitted = patch.metadata?.omittedPaths;
    assert(Array.isArray(omitted) && omitted.length > 0);
    assert(!omitted.includes("small.txt"));
    assert(
      published.some((item) => item.mediaType === HARNESS_BUNDLE_MEDIA_TYPE),
    );
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("an oversized file whose bundle also exceeds the limit fails without a retry", async () => {
  const repo = await prepareScratchRepository("harness-bundle-huge-");
  try {
    await writeFile(
      `${repo.dir}/contracts.json`,
      randomBytes(MAX_ARTIFACT_BYTES + 1_024),
    );
    const { result, published } = await publishFrom(repo.dir, repo.baseSha);
    assert("status" in result);
    assert(result.status === "failed");
    assertEquals(result.fault.code, "HARNESS_BUNDLE_TOO_LARGE");
    assertEquals(result.fault.retryable, false);
    assert(result.fault.detail.includes("contracts.json"));
    assertEquals(published.length, 0);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a secret inside an oversized file still stops the publication", async () => {
  const secret = "ghs_secretInsideTheLargeFile0123456789";
  const repo = await prepareScratchRepository("harness-bundle-large-secret-");
  try {
    await writeFile(
      `${repo.dir}/contracts.json`,
      `${repeatedJson(MAX_ARTIFACT_BYTES + 1_024)}${secret}\n`,
    );
    const { result, published } = await publishFrom(
      repo.dir,
      repo.baseSha,
      false,
      [secret],
    );
    assert("status" in result);
    assert(result.status === "failed");
    assertEquals(result.fault.code, "HARNESS_PATCH_SECRET_DETECTED");
    assertEquals(published.length, 0);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a run that changed nothing publishes no bundle", async () => {
  const repo = await prepareScratchRepository("harness-bundle-");
  try {
    const { result, published } = await publishFrom(
      repo.dir,
      repo.baseSha,
    );
    assert("headSha" in result);
    assertEquals(result.headSha, repo.baseSha);
    assertEquals(published.length, 0);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a step that must change something fails when the agent changed nothing", async () => {
  const repo = await prepareScratchRepository("harness-bundle-");
  try {
    const { result, published } = await publishFrom(
      repo.dir,
      repo.baseSha,
      true,
    );
    assert("status" in result);
    assert(result.status === "failed");
    assertEquals(result.fault.code, "HARNESS_NO_CHANGES");
    assert(
      result.fault.detail.includes("finished without changing any file"),
    );
    assert(result.fault.detail.includes("Read its transcript"));
    assertEquals(published.length, 0);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a bundle over the artifact cap is skipped, not failed", () => {
  assert(harnessBundleFits(MAX_ARTIFACT_BYTES));
  assertFalse(harnessBundleFits(MAX_ARTIFACT_BYTES + 1));
  assertFalse(harnessBundleFits(11, 10));
  assert(harnessBundleFits(10, 10));
});

test("an empty commit does not count as a change", async () => {
  const repo = await prepareScratchRepository("harness-bundle-");
  try {
    await gitText(repo.dir, ["commit", "--allow-empty", "-m", "nothing"]);
    const { result, published } = await publishFrom(
      repo.dir,
      repo.baseSha,
      true,
    );
    assert("status" in result);
    assert(result.status === "failed");
    assertEquals(result.fault.code, "HARNESS_NO_CHANGES");
    assertEquals(published.length, 0);
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});

test("a continued run's bundle carries the worker's merge and needs only the PR head and the base, so a shallow copy takes it", async () => {
  const repo = await prepareScratchRepository("harness-bundle-");
  const clone = await makeTempDir({ prefix: "harness-bundle-clone-" });
  const agent = ["-c", "user.email=agent@bakery.local", "-c", "user.name=A"];
  try {
    await gitText(repo.dir, ["checkout", "-q", "-b", "pr"]);
    await writeFile(`${repo.dir}/pr.txt`, "pull request work");
    await gitText(repo.dir, ["add", "-A"]);
    await gitText(repo.dir, [...agent, "commit", "-q", "-m", "pr work"]);
    const prHead = await gitText(repo.dir, ["rev-parse", "HEAD"]);
    await gitText(repo.dir, ["checkout", "-q", "main"]);
    await writeFile(`${repo.dir}/main.txt`, "newer main work");
    await gitText(repo.dir, ["add", "-A"]);
    await gitText(repo.dir, [...agent, "commit", "-q", "-m", "main work"]);
    const pinned = await gitText(repo.dir, ["rev-parse", "HEAD"]);
    await gitText(repo.dir, ["checkout", "-q", "--detach", prHead]);
    await gitText(repo.dir, [
      "-c",
      "user.name=Bakery",
      "-c",
      "user.email=bakery@localhost",
      "merge",
      "-q",
      "--no-ff",
      "-m",
      "Merge the base branch into the pull request",
      pinned,
    ]);
    const merge = await gitText(repo.dir, ["rev-parse", "HEAD"]);
    await gitText(repo.dir, ["update-ref", CONTINUED_MERGE_REF, merge]);
    await writeFile(`${repo.dir}/fix.txt`, "the run's fix");
    const { result, published } = await publishFrom(repo.dir, merge);
    assert("headSha" in result);
    const bundle = published.find((item) =>
      item.mediaType === HARNESS_BUNDLE_MEDIA_TYPE
    );
    assert(bundle !== undefined);

    const file = `${clone}/run.bundle`;
    await writeFile(file, bundle.bytes);
    await gitText(clone, ["init", "-q", "-b", "main", "repo"]);
    const target = `${clone}/repo`;
    await gitText(target, [
      "fetch",
      "-q",
      "--depth=1",
      `file://${repo.dir}`,
      "refs/heads/pr:refs/remotes/origin/pr",
      "refs/heads/main:refs/remotes/origin/main",
    ]);
    await gitText(target, [
      "fetch",
      "-q",
      file,
      "refs/bakery/candidate:refs/heads/run",
    ]);
    assertEquals(
      await gitText(target, ["rev-parse", "refs/heads/run"]),
      result.headSha,
    );
    assertEquals(
      await gitText(target, ["rev-parse", "refs/heads/run^"]),
      merge,
    );
    assertEquals(
      await gitText(target, ["rev-list", "--parents", "-n", "1", merge]),
      `${merge} ${prHead} ${pinned}`,
    );
    assertEquals(
      await gitText(target, ["show", "refs/heads/run:fix.txt"]),
      "the run's fix",
    );
    assertEquals(
      await gitText(target, ["show", "refs/heads/run:main.txt"]),
      "newer main work",
    );
  } finally {
    await rm(repo.dir, { recursive: true });
    await rm(clone, { recursive: true });
  }
});

test("a merge the worker did not record still bundles from the base alone", async () => {
  const repo = await prepareScratchRepository("harness-bundle-");
  const agent = ["-c", "user.email=agent@bakery.local", "-c", "user.name=A"];
  try {
    await gitText(repo.dir, ["checkout", "-q", "-b", "side"]);
    await writeFile(`${repo.dir}/side.txt`, "side work");
    await gitText(repo.dir, ["add", "-A"]);
    await gitText(repo.dir, [...agent, "commit", "-q", "-m", "side work"]);
    await gitText(repo.dir, ["checkout", "-q", "main"]);
    await writeFile(`${repo.dir}/main.txt`, "main work");
    await gitText(repo.dir, ["add", "-A"]);
    await gitText(repo.dir, [...agent, "commit", "-q", "-m", "main work"]);
    await gitText(repo.dir, [
      "-c",
      "user.name=Bakery",
      "-c",
      "user.email=bakery@localhost",
      "merge",
      "-q",
      "--no-ff",
      "-m",
      "Merge the base branch into the pull request",
      "side",
    ]);
    const merge = await gitText(repo.dir, ["rev-parse", "HEAD"]);
    await writeFile(`${repo.dir}/fix.txt`, "the run's fix");
    const { result, published } = await publishFrom(repo.dir, merge);
    assert("headSha" in result);
    const bundle = published.find((item) =>
      item.mediaType === HARNESS_BUNDLE_MEDIA_TYPE
    );
    assert(bundle !== undefined);
    const file = `${repo.dir}/../run-${crypto.randomUUID()}.bundle`;
    await writeFile(file, bundle.bytes);
    try {
      const listed = await gitText(repo.dir, ["bundle", "verify", file]);
      assert(listed.includes(merge));
      assertEquals(
        listed.split("\n").filter((line) => /^[0-9a-f]{40}/.test(line))
          .filter((line) => !line.includes("refs/")).map((line) =>
            line.slice(0, 40)
          ),
        [merge],
      );
    } finally {
      await rm(file, { force: true });
    }
  } finally {
    await rm(repo.dir, { recursive: true });
  }
});
