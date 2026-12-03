import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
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
async function refusalAfter(
  swap: (contextDir: string, aside: string) => Promise<() => Promise<void>>,
) {
  let detail = "";
  await withSealedContext(async (contextDir, document) => {
    const restore = await swap(contextDir, `${contextDir}-aside`);
    try {
      detail = await contextChangeDetail(contextDir, document) ?? "";
    } finally {
      await restore();
    }
  });
  return detail;
}

async function replacedByLink(
  contextDir: string,
  aside: string,
  target: string,
) {
  await rename(contextDir, aside);
  await symlink(target, contextDir);
  return async () => {
    await rm(contextDir, { force: true });
    await rename(aside, contextDir);
  };
}

Deno.test("a context folder swapped for a link to itself is refused", async () => {
  const detail = await refusalAfter((contextDir, aside) =>
    replacedByLink(contextDir, aside, contextDir)
  );
  assertStringIncludes(detail, "the folder holding them was replaced");
});

Deno.test("a context folder swapped for a link to a copy of it is refused", async () => {
  const detail = await refusalAfter(async (contextDir, aside) => {
    const copy = `${contextDir}-copy`;
    await cp(contextDir, copy, { recursive: true });
    return await replacedByLink(contextDir, aside, copy);
  });
  assertStringIncludes(detail, "the folder holding them was replaced");
});

Deno.test("a folder a step nested too deeply to read is refused", async () => {
  const detail = await refusalAfter(async (contextDir) => {
    const chain = Array.from({ length: 12 }, () => "d".repeat(200)).join("/");
    const upper = join(contextDir, chain);
    const lower = join(contextDir, "..", "lower");
    await mkdir(upper, { recursive: true });
    await mkdir(join(lower, chain), { recursive: true });
    await rename(lower, join(upper, "lower"));
    return async () => {
      await rename(join(upper, "lower"), lower);
      await rm(lower, { recursive: true });
      await rm(join(contextDir, "d".repeat(200)), { recursive: true });
    };
  });
  assertStringIncludes(detail, "unreadable");
});
Deno.test("a step that adds a very large number of files is still answered", async () => {
  await withSealedContext(async (contextDir, document) => {
    const crowd = join(contextDir, "crowd");
    await mkdir(crowd);
    for (let at = 0; at < 150_000; at += 500) {
      await Promise.all(
        Array.from(
          { length: 500 },
          (_, index) => writeFile(join(crowd, String(at + index)), ""),
        ),
      );
    }
    const detail = await contextChangeDetail(contextDir, document) ?? "";
    await rm(crowd, { recursive: true });
    assertStringIncludes(detail, "a file was added beside them");
  });
});
