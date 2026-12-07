/**
 * The wire between an assignment and the files a step reads.
 *
 * Every case below fails if the adapter invents a value the assignment already
 * stated, which is the whole risk in a mapping this thin: it is easy to write
 * one that recomputes a digest or renames a path and still looks correct.
 */

import { Buffer } from "node:buffer";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  filesWorkspaceRevision,
  WORKSPACE_REVISION_PREFIX,
} from "@bakery/contracts/workspace-contract";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
import { sha256Hex } from "../../apps/worker/src/harness-common.ts";
import { verifyContextTree } from "../../apps/worker/src/context-digest.ts";
import {
  type ContextDocumentFacts,
  describeSeedingFault,
  fetcherForAttempt,
  seedContext,
  servedBytes,
} from "../../apps/worker/src/context-seed.ts";
import type { WorkerContextInput } from "../../apps/worker/src/client.ts";
import { readFile, rm, stat } from "node:fs/promises";
import { readdirSync } from "node:fs";
import { isNotFound } from "@bakery/config/process";
import { makeTempDir } from "../helpers/temp.ts";
import { test } from "node:test";

const encoder = new TextEncoder();

type Pin = NonNullable<JobAssignment["contextInputs"]>[number];

async function pin(
  slot: string,
  path: string,
  text: string,
): Promise<Pin> {
  const bytes = encoder.encode(text);
  return {
    entryKind: "file",
    slot,
    path,
    digest: await sha256Hex(bytes),
    sizeBytes: bytes.length,
    mediaType: "text/plain",
  };
}

function facts(contextDir: string): ContextDocumentFacts {
  return {
    runId: "run-1",
    stepKey: "implement",
    goal: "Change the thing the brief describes.",
    outputs: ["patch"],
    contextDir,
    outputDir: "/tmp/out",
  };
}

async function scratch(): Promise<string> {
  return await makeTempDir({ prefix: "context-seed-" });
}

test("an assignment's pins become the files a step reads", async () => {
  const dir = await scratch();
  try {
    const brief = await pin("brief", "brief", "the brief");
    const notes = await pin("notes", "docs/notes.md", "some notes");
    const byPath = new Map([
      ["brief", encoder.encode("the brief")],
      ["docs/notes.md", encoder.encode("some notes")],
    ]);
    const result = await seedContext(
      facts(dir),
      [brief, notes],
      (input) => Promise.resolve(byPath.get(input.path) ?? new Uint8Array()),
    );
    assert(result.ok);
    assertEquals(
      await readFile(`${dir}/brief`, "utf8"),
      "the brief",
    );
    assertEquals(
      await readFile(`${dir}/docs/notes.md`, "utf8"),
      "some notes",
    );
    // The index carries the assignment's own slot names, not the fetch order.
    assertEquals(result.document.inputs.map((entry) => entry.slot), [
      "brief",
      "notes",
    ]);
    assert((await readFile(`${dir}/CONTEXT.md`, "utf8")).includes("brief"));
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("bytes that do not match the pin refuse the whole seeding", async () => {
  const dir = await scratch();
  try {
    const brief = await pin("brief", "brief", "the brief");
    const result = await seedContext(
      facts(dir),
      [brief],
      () => Promise.resolve(encoder.encode("not the brief")),
    );
    assertEquals(result.ok, false);
    if (result.ok) throw new Error("expected a refusal");
    assertEquals(result.faults.map((fault) => fault.reason), [
      "context_input_digest_mismatch",
    ]);
    // Nothing is on disk, because a step that starts with some of its inputs
    // cannot tell which ones are missing.
    assertEquals([...readdirSync(dir, { withFileTypes: true })], []);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("a step with no inputs still gets an index", async () => {
  const dir = await scratch();
  try {
    const result = await seedContext(facts(dir), undefined, () => {
      throw new Error("nothing should be fetched");
    });
    assert(result.ok);
    assertEquals(result.document.inputs, []);
    assert(
      (await readFile(`${dir}/CONTEXT.md`, "utf8")).includes("implement"),
    );
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("the index describes the same bytes that were written", async () => {
  // The point of holding the digest in the index is that a reader can check the
  // file it finds. So the entry's digest is the pin's, not a re-hash of what was
  // written - otherwise a corrupted write would be described as correct.
  const dir = await scratch();
  try {
    const brief = await pin("brief", "brief", "the brief");
    const result = await seedContext(
      facts(dir),
      [brief],
      () => Promise.resolve(encoder.encode("the brief")),
    );
    assert(result.ok);
    const entry = result.document.inputs[0];
    assertEquals(entry.digest, brief.digest);
    assertEquals(entry.sizeBytes, brief.sizeBytes);
    assertEquals(entry.mediaType, brief.mediaType);
    assertEquals(
      await sha256Hex(await readFile(`${dir}/brief`)),
      brief.digest,
    );
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("a markdown pin is indexed with its kind and headings", async () => {
  const dir = await scratch();
  try {
    const text = "# The brief\n\n## Acceptance\n";
    const brief: Pin = {
      ...await pin("brief", "brief.md", text),
      mediaType: "text/markdown",
      kind: "plan",
    };
    const result = await seedContext(
      facts(dir),
      [brief],
      () => Promise.resolve(encoder.encode(text)),
    );
    assert(result.ok);
    const index = await readFile(`${dir}/CONTEXT.md`, "utf8");
    assert(index.includes("| `brief.md` | `plan` |"));
    assert(
      index.includes(
        "- `brief.md`\n  - `# The brief`\n  - `## Acceptance`\n",
      ),
    );
    assertEquals(await verifyContextTree(dir, result.document), []);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("a fault says which input and what disagreed", () => {
  // An operator reading this needs to know whether the pin or the write is
  // wrong, so both digests appear rather than just the word mismatch.
  assertEquals(
    describeSeedingFault({
      reason: "context_input_digest_mismatch",
      slot: "brief",
      path: "brief",
      declared: "aaa",
      actual: "bbb",
    }).includes("brief"),
    true,
  );
  assertEquals(
    describeSeedingFault({
      reason: "context_input_path_unsafe",
      slot: "brief",
      path: "../escape",
    }).includes("leaves the context directory"),
    true,
  );
  assertEquals(
    describeSeedingFault({
      reason: "context_input_path_repeated",
      slot: "plan",
      path: "same",
    }).includes("same"),
    true,
  );
});

test("the served list is keyed by digest, the only value both sides share", async () => {
  // The served items carry an artifact version id and the assignment's pins do
  // not, so a version key would have nothing on the pin side to look up. Digest
  // is the shared value, and it is also the value that decides whether the bytes
  // are the ones the pin describes.
  const text = "the brief";
  const digest = await sha256Hex(encoder.encode(text));
  const served: WorkerContextInput[] = [{
    artifactVersionId: "11111111-1111-4111-8111-111111111111",
    artifactId: "22222222-2222-4222-8222-222222222222",
    digest,
    sizeBytes: text.length,
    mediaType: "text/plain",
    contentBase64: btoa(text),
  }];
  const fetch = await fetcherForAttempt(() =>
    Promise.resolve(servedBytes({ inputs: served, facts: null }))
  );
  const bytes = await fetch({
    entryKind: "file",
    slot: "brief",
    path: "brief",
    digest,
    sizeBytes: text.length,
    mediaType: "text/plain",
  });
  assertEquals(new TextDecoder().decode(bytes), text);
});

test("a pin the route did not serve is an error, not empty bytes", async () => {
  // Empty bytes would surface as a digest mismatch and blame the write, when
  // the actual disagreement is between the assignment and the server.
  const fetch = await fetcherForAttempt(() => Promise.resolve([]));
  let message = "";
  try {
    await fetch({
      entryKind: "file",
      slot: "brief",
      path: "brief",
      digest: await sha256Hex(encoder.encode("x")),
      sizeBytes: 1,
      mediaType: "text/plain",
    });
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  assert(message.includes("brief"));
});

test("a served input's bytes survive the round trip through base64", async () => {
  // Bytes that are not valid UTF-8 must come back unchanged; a text-oriented
  // decode would silently corrupt them.
  const binary = new Uint8Array([0, 255, 128, 7, 200]);
  const digest = await sha256Hex(binary);
  const served: WorkerContextInput = {
    artifactVersionId: "11111111-1111-4111-8111-111111111111",
    artifactId: "22222222-2222-4222-8222-222222222222",
    digest,
    sizeBytes: binary.length,
    mediaType: "application/octet-stream",
    contentBase64: btoa(String.fromCharCode(...binary)),
  };
  const fetch = await fetcherForAttempt(() =>
    Promise.resolve(servedBytes({ inputs: [served], facts: null }))
  );
  const bytes = await fetch({
    entryKind: "file",
    slot: "blob",
    path: "blob.bin",
    digest,
    sizeBytes: binary.length,
    mediaType: "application/octet-stream",
  });
  assertEquals([...bytes], [...binary]);
});

test("a lazy pin is listed in the context but its bytes are never fetched or written", async () => {
  const dir = await scratch();
  try {
    const brief = await pin("brief", "brief", "the brief");
    const big: Pin = {
      entryKind: "file",
      slot: "dataset",
      path: "dataset.bin",
      digest: "c".repeat(64),
      sizeBytes: 64 * 1024 * 1024,
      mediaType: "application/octet-stream",
      kind: "dataset",
      lazy: true,
      versionId: "33333333-3333-4333-8333-333333333333",
    };
    const fetched: string[] = [];
    const result = await seedContext(facts(dir), [brief, big], (input) => {
      fetched.push(input.slot);
      return Promise.resolve(encoder.encode("the brief"));
    }, { readsLargeInputsOnDemand: true });
    assert(result.ok);
    assertEquals(fetched, ["brief"]);
    let written = true;
    try {
      await stat(`${dir}/dataset.bin`);
    } catch (error) {
      if (!isNotFound(error)) throw error;
      written = false;
    }
    assertEquals(written, false);
    assertEquals(
      result.document.inputs.map((input) => input.slot),
      ["brief"],
    );
    assertEquals(
      result.document.lazyInputs?.map((input) => [
        input.slot,
        input.versionId,
      ]),
      [["dataset", "33333333-3333-4333-8333-333333333333"]],
    );
    const index = await readFile(`${dir}/CONTEXT.md`, "utf8");
    assert(index.includes("## Large inputs, read by range"));
    assert(
      index.includes(
        "| `dataset` | `33333333-3333-4333-8333-333333333333` | `dataset` | `" +
          "c".repeat(64) + "` | 67108864 bytes | `application/octet-stream` |",
      ),
    );
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("a large item served without bytes or a range reader is refused", async () => {
  const fetch = await fetcherForAttempt(() =>
    Promise.resolve(servedBytes({
      inputs: [{
        artifactVersionId: "33333333-3333-4333-8333-333333333333",
        artifactId: "44444444-4444-4444-8444-444444444444",
        digest: "c".repeat(64),
        sizeBytes: 64 * 1024 * 1024,
        mediaType: "application/octet-stream",
        lazy: true,
      }],
      facts: null,
    }))
  );
  await assertRejects(
    () =>
      fetch({
        entryKind: "file",
        slot: "dataset",
        path: "dataset.bin",
        digest: "c".repeat(64),
        sizeBytes: 64 * 1024 * 1024,
        mediaType: "application/octet-stream",
      }),
    Error,
    "without bytes or a range reader",
  );
});

test("a large item served without bytes is read whole by range", async () => {
  const whole = new Uint8Array(20 * 1024 * 1024 + 7).map((_, i) => i % 251);
  const digest = await sha256Hex(whole);
  const asked: [number, number][] = [];
  const versionId = "33333333-3333-4333-8333-333333333333";
  const fetch = await fetcherForAttempt(() =>
    Promise.resolve(servedBytes({
      inputs: [{
        artifactVersionId: versionId,
        artifactId: "44444444-4444-4444-8444-444444444444",
        digest,
        sizeBytes: whole.length,
        mediaType: "application/octet-stream",
        lazy: true,
      }],
      facts: null,
      readRange: (range) => {
        asked.push([range.offset, range.length]);
        return Promise.resolve({
          attemptId: versionId,
          runId: versionId,
          versionId: range.versionId,
          digest,
          sizeBytes: whole.length,
          offset: range.offset,
          length: range.length,
          contentBase64: Buffer.from(
            whole.subarray(range.offset, range.offset + range.length),
          ).toString("base64"),
        });
      },
    }))
  );
  const bytes = await fetch({
    entryKind: "file",
    slot: "dataset",
    path: "dataset.bin",
    digest,
    sizeBytes: whole.length,
    mediaType: "application/octet-stream",
  });
  assertEquals(await sha256Hex(bytes), digest);
  const step = 8 * 1024 * 1024;
  assertEquals(asked, [[0, step], [step, step], [
    2 * step,
    4 * 1024 * 1024 + 7,
  ]]);
});

test("a step that cannot read on demand gets a large pin written whole", async () => {
  const dir = await scratch();
  try {
    const big: Pin = {
      ...await pin("dataset", "dataset.bin", "pretend this is large"),
      lazy: true,
      versionId: "33333333-3333-4333-8333-333333333333",
    };
    const result = await seedContext(
      facts(dir),
      [big],
      () => Promise.resolve(encoder.encode("pretend this is large")),
    );
    assert(result.ok);
    assertEquals(result.document.lazyInputs, undefined);
    assertEquals(
      await readFile(`${dir}/dataset.bin`, "utf8"),
      "pretend this is large",
    );
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("large pins past what a step can be handed fail before they are fetched", async () => {
  const dir = await scratch();
  try {
    const fetched: string[] = [];
    const result = await seedContext(
      facts(dir),
      [{
        entryKind: "file",
        slot: "dataset",
        path: "dataset.bin",
        digest: "c".repeat(64),
        sizeBytes: 64 * 1024 * 1024 + 1,
        mediaType: "application/octet-stream",
        lazy: true,
        versionId: "33333333-3333-4333-8333-333333333333",
      }],
      (input) => {
        fetched.push(input.slot);
        return Promise.resolve(new Uint8Array());
      },
    );
    assert(!result.ok);
    assertEquals(fetched, []);
    assertEquals(result.faults.map((fault) => fault.reason), [
      "context_input_too_large",
    ]);
    assert(describeSeedingFault(result.faults[0]).includes("dataset"));
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("a large file inside a folder is listed by range and still counts in the folder's manifest", async () => {
  const dir = await scratch();
  try {
    const small = await sha256Hex(encoder.encode("small"));
    const members = [
      {
        path: "data/small.txt",
        digest: small,
        sizeBytes: 5,
        mediaType: "text/plain",
        versionId: "55555555-5555-4555-8555-555555555555",
      },
      {
        path: "data/large.bin",
        digest: "d".repeat(64),
        sizeBytes: 9 * 1024 * 1024,
        mediaType: "application/octet-stream",
        versionId: "66666666-6666-4666-8666-666666666666",
        lazy: true,
      },
    ];
    const revision = await filesWorkspaceRevision({
      entries: members.map((file) => ({
        path: file.path.slice("data/".length),
        fileVersionId: file.versionId,
        sha256: file.digest,
      })),
    });
    const result = await seedContext(
      facts(dir),
      [{
        entryKind: "folder",
        slot: "data",
        path: "data",
        digest: revision.slice(WORKSPACE_REVISION_PREFIX.length),
        sizeBytes: 5 + 9 * 1024 * 1024,
        mediaType: "inode/directory",
        files: members,
      }],
      () => Promise.resolve(encoder.encode("small")),
      { readsLargeInputsOnDemand: true },
    );
    assert(result.ok, JSON.stringify(result));
    assertEquals(
      result.document.inputs.map((input) => input.path),
      ["data/small.txt"],
    );
    assertEquals(
      result.document.lazyInputs?.map((input) => [input.path, input.versionId]),
      [["data/large.bin", "66666666-6666-4666-8666-666666666666"]],
    );
    assertEquals(await readFile(`${dir}/data/small.txt`, "utf8"), "small");
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("each file of a folder shows its own kind in the index (#446)", async () => {
  const dir = await scratch();
  try {
    const sha = await sha256Hex(encoder.encode("small"));
    const member = (path: string, versionId: string) => ({
      path,
      digest: sha,
      sizeBytes: 5,
      mediaType: "text/plain",
      versionId,
    });
    const members = [
      {
        ...member("pack/brief.txt", "55555555-5555-4555-8555-555555555555"),
        kind: "plan",
      },
      member("pack/notes.txt", "66666666-6666-4666-8666-666666666666"),
    ];
    const revision = await filesWorkspaceRevision({
      entries: members.map((file) => ({
        path: file.path.slice("pack/".length),
        fileVersionId: file.versionId,
        sha256: file.digest,
      })),
    });
    const result = await seedContext(
      facts(dir),
      [{
        entryKind: "folder",
        slot: "pack",
        path: "pack",
        digest: revision.slice(WORKSPACE_REVISION_PREFIX.length),
        sizeBytes: 10,
        mediaType: "inode/directory",
        kind: null,
        files: members,
      }],
      () => Promise.resolve(encoder.encode("small")),
    );
    assert(result.ok, JSON.stringify(result));
    assertEquals(
      result.document.inputs.map((input) => [input.path, input.kind]),
      [["pack/brief.txt", "plan"], ["pack/notes.txt", null]],
    );
    const index = await readFile(`${dir}/CONTEXT.md`, "utf8");
    assert(index.includes("| `pack/brief.txt` | `plan` |"), index);
    assert(index.includes("| `pack/notes.txt` | none |"), index);
  } finally {
    await rm(dir, { recursive: true });
  }
});
