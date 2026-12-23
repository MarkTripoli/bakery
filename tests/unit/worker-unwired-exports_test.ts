import { test } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assertEquals } from "../helpers/assert.ts";
import {
  findAddedExports,
  UNWIRED_EXPORT_CATEGORY,
  UNWIRED_EXPORT_TITLE,
  unwiredExportFindingsFor,
} from "../../apps/worker/src/unwired-exports.ts";
import { withUnwiredExportFindings } from "../../apps/worker/src/reviewer.ts";

function newFileDiff(file: string, lines: readonly string[]): string {
  return [
    `diff --git a/${file} b/${file}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${file}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
  ].join("\n");
}

function modifiedDiff(
  file: string,
  removed: readonly string[],
  added: readonly string[],
): string {
  return [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -1,${removed.length} +1,${added.length} @@`,
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
  ].join("\n");
}

async function withCheckout(
  files: Readonly<Record<string, string>>,
  run: (root: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "unwired-exports-"));
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const HELPER = "export function trimName(name: string) {";
const HELPER_SOURCE = `${HELPER}\n  return name.trim();\n}\n`;

test("an added export that nothing calls is a blocker naming the file and symbol", async () => {
  await withCheckout({
    "src/helper.ts": HELPER_SOURCE,
    "src/main.ts": "export const run = () => 1;\n",
  }, async (root) => {
    const findings = await unwiredExportFindingsFor(
      root,
      newFileDiff("src/helper.ts", [HELPER, "  return name.trim();", "}"]),
    );
    assertEquals(findings.length, 1);
    assertEquals(findings[0]!.severity, "blocker");
    assertEquals(findings[0]!.category, UNWIRED_EXPORT_CATEGORY);
    assertEquals(findings[0]!.title, UNWIRED_EXPORT_TITLE);
    assertEquals(findings[0]!.path, "src/helper.ts");
    assertEquals(findings[0]!.line, 1);
    assertEquals(findings[0]!.detail.includes("trimName"), true);
    assertEquals(findings[0]!.detail.includes("src/helper.ts"), true);
  });
});

test("an added export that another source file calls gets no finding", async () => {
  await withCheckout({
    "src/helper.ts": HELPER_SOURCE,
    "src/main.ts":
      'import { trimName } from "./helper.ts";\nexport const run = () => trimName(" a ");\n',
  }, async (root) => {
    assertEquals(
      await unwiredExportFindingsFor(
        root,
        newFileDiff("src/helper.ts", [HELPER, "  return name.trim();", "}"]),
      ),
      [],
    );
  });
});

test("an export used only by a test file still gets a finding", async () => {
  await withCheckout({
    "src/helper.ts": HELPER_SOURCE,
    "tests/helper_test.ts":
      'import { trimName } from "../src/helper.ts";\ntrimName(" a ");\n',
  }, async (root) => {
    const findings = await unwiredExportFindingsFor(
      root,
      newFileDiff("src/helper.ts", [HELPER, "  return name.trim();", "}"]),
    );
    assertEquals(findings.length, 1);
  });
});

test("an export used inside its own file counts as wired", async () => {
  await withCheckout({
    "src/helper.ts":
      `${HELPER_SOURCE}export const run = () => trimName(" a ");\n`,
  }, async (root) => {
    const findings = await unwiredExportFindingsFor(
      root,
      newFileDiff("src/helper.ts", [HELPER, "  return name.trim();", "}"]),
    );
    assertEquals(findings.map(({ detail }) => detail.includes("trimName")), []);
  });
});

test("an export list names every unused symbol", () => {
  assertEquals(
    findAddedExports(
      newFileDiff("src/a.ts", ["const a = 1;", "export { a as first };"]),
    ),
    [{ file: "src/a.ts", symbol: "first", line: 2 }],
  );
});

test("an export that the file already had gets no finding", async () => {
  await withCheckout({ "src/helper.ts": HELPER_SOURCE }, async (root) => {
    assertEquals(
      await unwiredExportFindingsFor(
        root,
        modifiedDiff(
          "src/helper.ts",
          ["export function trimName(name: string, extra: string) {"],
          [HELPER],
        ),
      ),
      [],
    );
  });
});

test("test files and diffs without exports produce nothing", () => {
  assertEquals(
    findAddedExports(newFileDiff("tests/a_test.ts", ["export const a = 1;"])),
    [],
  );
  assertEquals(
    findAddedExports(newFileDiff("src/a.ts", ["const a = 1;"])),
    [],
  );
  assertEquals(
    findAddedExports(newFileDiff("README.md", ["export const a = 1;"])),
    [],
  );
});

test("the wrapper keeps the model findings and adds no duplicate", async () => {
  const model = [{
    severity: "minor" as const,
    category: "correctness",
    title: "Other",
    path: "src/a.ts",
    line: 1,
    detail: "x",
  }];
  await withCheckout({ "src/helper.ts": HELPER_SOURCE }, async (root) => {
    const unwired = await unwiredExportFindingsFor(
      root,
      newFileDiff("src/helper.ts", [HELPER, "  return name.trim();", "}"]),
    );
    const merged = withUnwiredExportFindings(model, unwired);
    assertEquals(merged.length, 2);
    assertEquals(merged[1], model[0]);
    assertEquals(withUnwiredExportFindings(merged, unwired), merged);
  });
});
