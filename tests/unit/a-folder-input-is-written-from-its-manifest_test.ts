import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import { join } from "node:path";
import {
  describeSeedingFault,
  fetcherForAttempt,
  seedContext,
} from "../../apps/worker/src/context-seed.ts";
import { validateContextDocument } from "../../apps/worker/src/context-document.ts";
import { verifyContextTree } from "../../apps/worker/src/context-digest.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
import { sha256Hex } from "../../apps/worker/src/harness-common.ts";
import {
  filesWorkspaceRevision,
  WORKSPACE_REVISION_PREFIX,
} from "../../packages/contracts/src/workspace-contract.ts";
import { readFile, rm, stat } from "node:fs/promises";
import { isNotFound } from "@bakery/config/process";
import { makeTempDir } from "../helpers/temp.ts";
import { test } from "node:test";

type Pin = NonNullable<JobAssignment["contextInputs"]>[number];

const encode = (text: string) => new TextEncoder().encode(text);

async function member(path: string, text: string) {
  return {
    path,
    digest: await sha256Hex(encode(text)),
    sizeBytes: encode(text).length,
    mediaType: "text/plain",
    versionId: crypto.randomUUID(),
  };
}

async function folderPin(
  files: Awaited<ReturnType<typeof member>>[],
): Promise<Pin> {
  const revision = await filesWorkspaceRevision({
    entries: files.map((file) => ({
      path: file.path.slice("docs/".length),
      fileVersionId: file.versionId,
      sha256: file.digest,
    })),
  });
  return {
    entryKind: "folder",
    slot: "docs",
    path: "docs",
    digest: revision.slice(WORKSPACE_REVISION_PREFIX.length),
    sizeBytes: files.reduce((sum, file) => sum + file.sizeBytes, 0),
    mediaType: "inode/directory",
    kind: null,
    files,
  };
}

const served = async (...texts: string[]) =>
  await Promise.all(texts.map(async (text) => ({
    digest: await sha256Hex(encode(text)),
    contentBase64: btoa(text),
  })));

async function seed(pin: Pin, texts: string[]) {
  const root = await makeTempDir();
  const contextDir = join(root, "context");
  const bytes = await served(...texts);
  const seeding = await seedContext(
    {
      runId: "run",
      stepKey: "step",
      goal: "Read the folder.",
      outputs: [],
      contextDir,
      outputDir: join(root, "out"),
    },
    [pin],
    await fetcherForAttempt(() => Promise.resolve(bytes)),
  );
  return { root, contextDir, seeding };
}

test("a folder slot writes every file of its snapshot beneath the slot, sealed with the index", async () => {
  const files = [
    await member("docs/deep/more.txt", "more"),
    await member("docs/notes.txt", "notes"),
  ];
  const { root, contextDir, seeding } = await seed(await folderPin(files), [
    "more",
    "notes",
  ]);
  try {
    assert(seeding.ok, JSON.stringify(seeding));
    assertEquals(
      await readFile(join(contextDir, "docs/deep/more.txt"), "utf8"),
      "more",
    );
    assertEquals(
      await readFile(join(contextDir, "docs/notes.txt"), "utf8"),
      "notes",
    );
    assertEquals(validateContextDocument(seeding.document), null);
    assertEquals(await verifyContextTree(contextDir, seeding.document), []);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("a folder whose listed files differ from its pinned manifest writes nothing", async () => {
  const pin = await folderPin([
    await member("docs/notes.txt", "notes"),
    await member("docs/other.txt", "other"),
  ]);
  const { root, contextDir, seeding } = await seed(
    { ...pin, files: pin.files!.slice(0, 1) },
    ["notes"],
  );
  try {
    assert(!seeding.ok);
    assertEquals(seeding.faults.map((fault) => fault.reason), [
      "context_input_folder_mismatch",
    ]);
    assert(describeSeedingFault(seeding.faults[0]!).includes("manifest"));
    await stat(contextDir).then(
      () => {
        throw new Error("nothing should have been written");
      },
      (error) => assert(isNotFound(error)),
    );
  } finally {
    await rm(root, { recursive: true });
  }
});

test("a folder slot may not name a file outside its own directory", async () => {
  const pin = await folderPin([await member("docs/notes.txt", "notes")]);
  const { root, seeding } = await seed(
    { ...pin, files: [{ ...pin.files![0]!, path: "elsewhere/notes.txt" }] },
    ["notes"],
  );
  try {
    assert(!seeding.ok);
    assertEquals(seeding.faults.map((fault) => fault.reason), [
      "context_input_path_unsafe",
    ]);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("a folder pin handed to the file reader is refused by its kind, not by its digest", async () => {
  const pin = await folderPin([await member("docs/notes.txt", "notes")]);
  const fetch = await fetcherForAttempt(() =>
    Promise.resolve([{ digest: pin.digest, contentBase64: btoa("anything") }])
  );
  assertThrows(() => fetch(pin), Error, "input docs is a folder");
});

test("only the files of one folder may share a slot", () => {
  const entry = (path: string, inFolder?: boolean) => ({
    slot: "docs",
    path,
    digest: "a".repeat(64),
    sizeBytes: 1,
    mediaType: "text/plain",
    ...(inFolder ? { inFolder } : {}),
  });
  const document = (...inputs: ReturnType<typeof entry>[]) => ({
    runId: "run",
    stepKey: "step",
    goal: "Read.",
    outputs: [],
    inputs,
    contextDir: "/context",
    outputDir: "/out",
  });
  assertEquals(
    validateContextDocument(
      document(entry("docs/a", true), entry("docs/b", true)),
    ),
    null,
  );
  assertEquals(
    validateContextDocument(document(entry("docs.txt"), entry("docs/b", true))),
    { reason: "context_input_slot_repeated" },
  );
});
