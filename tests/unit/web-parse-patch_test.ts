import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  isPatchFile,
  parsePatch,
} from "../../apps/web/src/pages/file-viewer/parse-patch.ts";

const patch = (...lines: string[]) => `${lines.join("\n")}\n`;

const MODIFIED = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 111..222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -3,3 +3,4 @@ function a() {",
  " keep",
  "-old",
  "+new",
  "+more",
  " tail",
];

test("a patch is read as files with counts and old and new line numbers", () => {
  const files = parsePatch(patch(...MODIFIED));
  assertEquals(files?.length, 1);
  const [file] = files!;
  assertEquals(
    [file?.path, file?.status, file?.added, file?.removed],
    ["src/a.ts", "modified", 2, 1],
  );
  assertEquals(
    file?.lines.map((line) => [line.kind, line.oldNumber, line.newNumber]),
    [
      ["hunk", undefined, undefined],
      ["context", 3, 3],
      ["removed", 4, undefined],
      ["added", undefined, 4],
      ["added", undefined, 5],
      ["context", 5, 6],
    ],
  );
});

test("new, deleted, renamed and binary files say what happened", () => {
  const files = parsePatch(patch(
    "diff --git a/new.txt b/new.txt",
    "new file mode 100644",
    "index 000..111",
    "--- /dev/null",
    "+++ b/new.txt",
    "@@ -0,0 +1 @@",
    "+hello",
    "diff --git a/gone.txt b/gone.txt",
    "deleted file mode 100644",
    "--- a/gone.txt",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-bye",
    "\\ No newline at end of file",
    "diff --git a/old name.md b/new name.md",
    "similarity index 100%",
    "rename from old name.md",
    "rename to new name.md",
    "diff --git a/logo.png b/logo.png",
    "index 111..222 100644",
    "Binary files a/logo.png and b/logo.png differ",
    "diff --git a/blob.bin b/blob.bin",
    "new file mode 100644",
    "GIT binary patch",
    "literal 4",
    "LcmZQz",
    "",
    "diff --git a/empty b/empty",
    "new file mode 100644",
    "-- ",
    "2.50.0",
  ));
  assertEquals(
    files?.map((file) => [file.path, file.status, file.binary]),
    [
      ["new.txt", "added", false],
      ["gone.txt", "deleted", false],
      ["new name.md", "renamed", false],
      ["logo.png", "modified", true],
      ["blob.bin", "added", true],
      ["empty", "added", false],
    ],
  );
  assertEquals(files?.[2]?.previousPath, "old name.md");
});

test("each binary line from a recursive diff is its own binary file", () => {
  const files = parsePatch(patch(
    "diff -ru old/logo.png new/logo.png",
    "Binary files old/logo.png and new/logo.png differ",
    "Binary files old/icon.png and new/icon.png differ",
    "--- old/notes.txt\t2026-01-01",
    "+++ new/notes.txt\t2026-01-02",
    "@@ -1 +1 @@",
    "-a",
    "+b",
    "Binary files old/tail.bin and new/tail.bin differ",
  ));
  assertEquals(
    files?.map((file) => [file.path, file.binary, file.added]),
    [
      ["new/logo.png", true, 0],
      ["new/icon.png", true, 0],
      ["new/notes.txt", false, 1],
      ["new/tail.bin", true, 0],
    ],
  );
});

test("lines that look like headers inside a hunk stay changes", () => {
  const files = parsePatch(patch(
    "--- a/x.md\t2026-01-01",
    "+++ b/x.md\t2026-01-02",
    "@@ -1 +1 @@",
    "--- rule",
    "+++ rule",
    "--- a/y.md",
    "+++ b/y.md",
    "@@ -1 +1 @@",
    "-a",
    "+b",
  ));
  assertEquals(files?.map((file) => file.path), ["x.md", "y.md"]);
  assertEquals(files?.[0]?.lines.map((line) => line.text).slice(1), [
    "-- rule",
    "++ rule",
  ]);
});

test("a mailed patch ignores its message and signature", () => {
  const files = parsePatch(patch(
    "From 111 Mon Sep 17 00:00:00 2001",
    "Subject: [PATCH] change a",
    "",
    "- a bullet in the message",
    "---",
    " src/a.ts | 3 ++-",
    "",
    ...MODIFIED,
    "-- ",
    "2.50.0",
  ));
  assertEquals(files?.map((file) => file.path), ["src/a.ts"]);
});

test("quoted git paths are decoded", () => {
  const files = parsePatch(patch(
    'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"',
    "old mode 100644",
    "new mode 100755",
  ));
  assertEquals(files?.[0]?.path, "café.txt");
});

test("a patch that cannot be parsed is not shown as a diff", () => {
  for (
    const text of [
      "",
      "just some text",
      "--- a/x\n+++ b/x\n-no hunk header\n",
      "--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n one\n",
      "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n+extra\n",
      "--- a/x\n+++ b/x\n@@ broken @@\n",
      "diff --cc x\n@@@ -1 -1 +1 @@@\n",
    ]
  ) assertEquals(parsePatch(text), null);
});

test("a patch cut at the size limit keeps its whole lines", () => {
  const files = parsePatch(
    "--- a/x\n+++ b/x\n@@ -1,9 +1,9 @@\n one\n-two\n+tw",
    true,
  );
  assertEquals(files?.[0]?.lines.map((line) => line.text).slice(1), [
    "one",
    "two",
  ]);
});

test("a patch is recognised by media type or by name", () => {
  assertEquals(isPatchFile("text/x-diff; charset=utf-8", "changes"), true);
  assertEquals(isPatchFile("text/x-patch", "changes"), true);
  assertEquals(isPatchFile("text/plain", "fix.PATCH"), true);
  assertEquals(isPatchFile("text/plain", "fix.diff"), true);
  assertEquals(isPatchFile("text/plain", "notes.txt"), false);
});
