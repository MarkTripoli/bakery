import { assertEquals, assertStringIncludes } from "@std/assert";
import { chmod, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyContextTree } from "../../apps/worker/src/context-digest.ts";
import type { ContextDocument } from "../../apps/worker/src/context-document.ts";
import {
  materializeContext,
  type PinnedInputBytes,
} from "../../apps/worker/src/context-materialize.ts";
import { sha256Hex } from "../../apps/worker/src/harness-common.ts";
import { contextChangeDetail } from "../../apps/worker/src/harness-context.ts";

async function inputAt(path: string, text: string): Promise<PinnedInputBytes> {
  const bytes = new TextEncoder().encode(text);
  return {
    entry: {
      slot: path.replaceAll("/", "."),
      path,
      digest: await sha256Hex(bytes),
      sizeBytes: bytes.length,
      mediaType: "text/markdown",
    },
    bytes,
  };
}

async function withSealedContext(
  work: (contextDir: string, document: ContextDocument) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "bakery-446-"));
  const contextDir = join(root, "context");
  const inputs = [
    await inputAt("plan.md", "# the plan\n"),
    await inputAt("notes/today.md", "notes\n"),
  ];
  const document: ContextDocument = {
    runId: "run-1",
    stepKey: "harness",
    goal: "read the plan and answer",
    outputs: [],
    inputs: inputs.map((input) => input.entry),
    contextDir,
    outputDir: join(root, "work"),
  };
  try {
    assertEquals(
      (await materializeContext(contextDir, document, inputs)).faults,
      [],
    );
    await work(contextDir, document);
    assertEquals(
      (await materializeContext(contextDir, document, inputs)).faults,
      [],
    );
    assertEquals(await verifyContextTree(contextDir, document), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function overwrite(path: string, text: string) {
  await chmod(path, 0o600);
  await writeFile(path, text);
}

Deno.test("every file a step is given is written read-only", async () => {
  await withSealedContext(async (contextDir, document) => {
    for (const path of ["plan.md", "notes/today.md", "CONTEXT.md"]) {
      assertEquals((await stat(join(contextDir, path))).mode & 0o777, 0o400);
    }
    assertEquals(await contextChangeDetail(contextDir, document), null);
  });
});

Deno.test("a rewritten input or index is reported by path", async () => {
  await withSealedContext(async (contextDir, document) => {
    await overwrite(join(contextDir, "plan.md"), "# the PLAN\n");
    await overwrite(join(contextDir, "CONTEXT.md"), "# rewritten index\n");
    assertEquals(await verifyContextTree(contextDir, document), [
      { reason: "changed", path: "plan.md" },
      { reason: "changed", path: "CONTEXT.md" },
    ]);
  });
});

Deno.test("a deleted input and an added file are both reported", async () => {
  await withSealedContext(async (contextDir, document) => {
    await rm(join(contextDir, "notes/today.md"), { force: true });
    await writeFile(join(contextDir, "extra-name.md"), "unpinned\n");
    const detail = await contextChangeDetail(contextDir, document) ?? "";
    assertStringIncludes(detail, "notes/today.md is missing");
    assertStringIncludes(detail, "a file was added beside them");
    assertEquals(detail.includes("extra-name"), false);
  });
});

Deno.test("a link standing where an input was is a changed input", async () => {
  await withSealedContext(async (contextDir, document) => {
    const plan = join(contextDir, "plan.md");
    await rm(plan, { force: true });
    await symlink(join(contextDir, "notes/today.md"), plan);
    assertEquals(await verifyContextTree(contextDir, document), [
      { reason: "changed", path: "plan.md" },
    ]);
  });
});

Deno.test("inputs a step made unreadable are refused, not skipped", async () => {
  await withSealedContext(async (contextDir, document) => {
    await chmod(join(contextDir, "notes"), 0o000);
    assertStringIncludes(
      await contextChangeDetail(contextDir, document) ?? "",
      "unreadable",
    );
    await chmod(join(contextDir, "notes"), 0o700);
  });
});

Deno.test("a context directory the step removed is refused", async () => {
  await withSealedContext(async (contextDir, document) => {
    await rm(contextDir, { recursive: true, force: true });
    assertStringIncludes(
      await contextChangeDetail(contextDir, document) ?? "",
      "unreadable",
    );
  });
});
