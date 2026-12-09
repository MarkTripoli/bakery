import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  DIFF_SIGNS,
  isolatePath,
  markInvisible,
  parseDiff,
} from "../../packages/ui/src/code-diff.ts";

const PATCH = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 111..222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,3 @@",
  " keep",
  "-old",
  "+new",
  "+more",
  "\\ No newline at end of file",
  "diff --git a/b.md b/b.md",
  "--- a/b.md",
  "+++ b/b.md",
  "@@ -1 +1 @@",
  "-x",
  "+y",
].join("\n");

test("a patch is read as files with their paths, counts and typed lines", () => {
  const [first, second] = parseDiff(PATCH);
  assertEquals(first?.path, "src/a.ts");
  assertEquals([first?.added, first?.removed], [2, 1]);
  assertEquals(first?.lines.map((line) => line.kind), [
    "hunk",
    "context",
    "removed",
    "added",
    "added",
    "note",
  ]);
  assertEquals(first?.lines[2]?.text, "old");
  assertEquals(second?.path, "b.md");
  assertEquals([second?.added, second?.removed], [1, 1]);
});

test("a diff body with no file headers is one unnamed file", () => {
  const files = parseDiff("-old line\n+new line\n unchanged");
  assertEquals(files.length, 1);
  assertEquals(files[0]?.path, "");
  assertEquals(files[0]?.lines.map((line) => line.sign), [
    "\u2212",
    "+",
    "\u00a0",
  ]);
});

test("a removed line that starts with dashes is a removal, not a header", () => {
  const [file] = parseDiff(
    "--- a/x.md\n+++ b/x.md\n@@ -1,2 +1,1 @@\n--- rule\n+kept\n",
  );
  assertEquals(file?.removed, 1);
  assertEquals(file?.lines[1]?.text, "-- rule");
});
test("direction and carriage return characters are shown as visible marks", () => {
  assertEquals(markInvisible("a\u202eb\u202ac"), "a<U+202E>b<U+202A>c");
  assertEquals(
    markInvisible("\u2066x\u2069\u200e\u200f\u061c"),
    "<U+2066>x<U+2069><U+200E><U+200F><U+061C>",
  );
  assertEquals(markInvisible("line\r"), "line\u240d");
  assertEquals(markInvisible("plain text"), "plain text");
});

test("a path is marked and then isolated as left to right", () => {
  assertEquals(
    isolatePath("src/\u202eevil.ts"),
    "\u2066src/<U+202E>evil.ts\u2069",
  );
});

test("the diff view uses the shared signs, with the real minus for removals", () => {
  assertEquals(DIFF_SIGNS.removed, "\u2212");
  const [file] = parseDiff("--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n");
  assertEquals(file?.lines.map((line) => line.sign), [
    "",
    DIFF_SIGNS.removed,
    DIFF_SIGNS.added,
  ]);
});
