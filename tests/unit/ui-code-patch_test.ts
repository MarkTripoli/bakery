import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { parseDiff } from "../../apps/web/src/lib/code-diff.ts";
import {
  diffFiles,
  parsePatch,
  parsePatchHead,
  summarizePatch,
} from "../../apps/web/src/lib/code-patch.ts";
import { isPatchFile } from "../../apps/web/src/pages/file-viewer/patch-file.ts";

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

test("a quoted path of any length is decoded", () => {
  const name = "a".repeat(200_000);
  const plain = parsePatch(patch(
    `--- "${name}"`,
    `+++ "${name}"`,
    "@@ -1 +1 @@",
    "-a",
    "+b",
  ));
  assertEquals(plain?.[0]?.path, name);
  const git = parsePatch(patch(
    `diff --git "a/${name}" "b/${name}"`,
    "old mode 100644",
    "new mode 100755",
  ));
  assertEquals(git?.[0]?.path, name);
});

test("a mode that is not octal digits is not kept", () => {
  const files = parsePatch(patch(
    "diff --git a/x b/x",
    "old mode 100644",
    "new mode 100\u202e755",
  ));
  assertEquals(files?.[0]?.oldMode, "100644");
  assertEquals(files?.[0]?.newMode, undefined);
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

test("a patch made without a path prefix is read", () => {
  const files = parsePatch(patch(
    "diff --git src/a.ts src/a.ts",
    "index 111..222 100644",
    "--- src/a.ts",
    "+++ src/a.ts",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "diff --git a/b.ts a/b.ts",
    "--- a/b.ts",
    "+++ a/b.ts",
    "@@ -1 +1 @@",
    "-x",
    "+y",
    "diff --git docs/old.md docs/new.md",
    "similarity index 100%",
    "rename from docs/old.md",
    "rename to docs/new.md",
    "diff --git added.txt added.txt",
    "new file mode 100644",
    "--- /dev/null",
    "+++ added.txt",
    "@@ -0,0 +1 @@",
    "+hi",
  ));
  assertEquals(
    files?.map((file) => [file.path, file.status, file.previousPath]),
    [
      ["src/a.ts", "modified", "src/a.ts"],
      ["a/b.ts", "modified", "a/b.ts"],
      ["docs/new.md", "renamed", "docs/old.md"],
      ["added.txt", "added", "added.txt"],
    ],
  );
});

test("a patch made with mnemonic prefixes is read", () => {
  const files = parsePatch(patch(
    "diff --git c/src/a.ts w/src/a.ts",
    "--- c/src/a.ts",
    "+++ w/src/a.ts",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "diff --git i/mode.sh w/mode.sh",
    "old mode 100644",
    "new mode 100755",
  ));
  assertEquals(files?.map((file) => file.path), ["src/a.ts", "mode.sh"]);
});

test("a file with spaces and no prefix is named by its own lines", () => {
  const files = parsePatch(patch(
    "diff --git my notes.md my notes.md",
    "--- my notes.md",
    "+++ my notes.md",
    "@@ -1 +1 @@",
    "-a",
    "+b",
  ));
  assertEquals(files?.map((file) => file.path), ["my notes.md"]);
});

test("a carriage return that is part of a line stays in the line", () => {
  const files = parsePatch(patch(
    "diff --git a/win.txt b/win.txt",
    "--- a/win.txt",
    "+++ b/win.txt",
    "@@ -1,2 +1,2 @@",
    "-same",
    "+same\r",
    " tail\r",
  ));
  assertEquals(
    files?.[0]?.lines.map((line) => line.text),
    ["@@ -1,2 +1,2 @@", "same", "same\r", "tail\r"],
  );
});

test("carriage returns that end every line of the patch are dropped", () => {
  const files = parsePatch(
    "diff --git a/x b/x\r\n--- a/x\r\n+++ b/x\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n",
  );
  assertEquals(files?.[0]?.path, "x");
  assertEquals(files?.[0]?.lines.map((line) => line.text).slice(1), ["a", "b"]);
});

test("every escape git writes in a quoted path is decoded", () => {
  const files = parsePatch(patch(
    'diff --git "a/tab\\there.txt" "b/tab\\there.txt"',
    "old mode 100644",
    "new mode 100755",
    'diff --git "a/say \\"hi\\".txt" "b/say \\"hi\\".txt"',
    "old mode 100644",
    "new mode 100755",
    'diff --git "a/back\\\\slash.txt" "b/back\\\\slash.txt"',
    "old mode 100644",
    "new mode 100755",
    'diff --git "a/bell\\a\\b\\f\\v.txt" "b/bell\\a\\b\\f\\v.txt"',
    "old mode 100644",
    "new mode 100755",
  ));
  assertEquals(files?.map((file) => file.path), [
    "tab\there.txt",
    'say "hi".txt',
    "back\\slash.txt",
    "bell\x07\b\f\v.txt",
  ]);
});

test("a change of mode alone, or an empty new file, keeps its modes", () => {
  const files = parsePatch(patch(
    "diff --git a/run.sh b/run.sh",
    "old mode 100644",
    "new mode 100755",
    "diff --git a/empty.txt b/empty.txt",
    "new file mode 100644",
    "index 0000000..e69de29",
    "diff --git a/gone.txt b/gone.txt",
    "deleted file mode 100600",
    "index e69de29..0000000",
  ));
  assertEquals(
    files?.map((
      file,
    ) => [
      file.path,
      file.status,
      file.oldMode,
      file.newMode,
      file.lines.length,
    ]),
    [
      ["run.sh", "modified", "100644", "100755", 0],
      ["empty.txt", "added", undefined, "100644", 0],
      ["gone.txt", "deleted", "100600", undefined, 0],
    ],
  );
});

test("a signature cut down to two dashes ends the patch", () => {
  const files = parsePatch(patch(...MODIFIED, "--", "2.50.0"));
  assertEquals(files?.map((file) => file.path), ["src/a.ts"]);
});

test("only the last file of a cut patch is marked as not fully counted", () => {
  const cut = parsePatch(
    patch(
      ...MODIFIED,
      "diff --git a/b.ts b/b.ts",
      "--- a/b.ts",
      "+++ b/b.ts",
      "@@ -1,9 +1,9 @@",
      " one",
      "-two",
      "+tw",
    ),
    true,
  );
  assertEquals(cut?.map((file) => [file.path, file.partial]), [
    ["src/a.ts", false],
    ["b.ts", true],
  ]);
  const whole = parsePatch(patch(...MODIFIED));
  assertEquals(whole?.[0]?.partial, false);
});

test("a header cut off at the limit does not leave an empty file", () => {
  const files = parsePatch(
    patch(...MODIFIED, "diff --git a/next.ts b/next.ts", "index 111..2"),
    true,
  );
  assertEquals(files?.map((file) => [file.path, file.partial]), [
    ["src/a.ts", false],
  ]);
});

test("a patch sent with CRLF line ends keeps its last line when that line has no CR", () => {
  const crlf = patch(...MODIFIED).replaceAll("\n", "\r\n").slice(0, -2);
  assertEquals(crlf.endsWith("\r"), false);
  const [file] = parsePatch(crlf)!;
  assertEquals(file?.lines.map((line) => line.text), [
    "@@ -3,3 +3,4 @@ function a() {",
    "keep",
    "old",
    "new",
    "more",
    "tail",
  ]);
});

test("returns that belong to the content of every line are kept", () => {
  const mixed = patch(...MODIFIED).replace("+new\n", "+new\r\n");
  const [file] = parsePatch(mixed)!;
  assertEquals(file?.lines.some((line) => line.text === "new\r"), true);
});

const ODD = patch(
  "diff --git a/odd.md b/odd.md",
  "--- a/odd.md",
  "+++ b/odd.md",
  "@@ -1,3 +1,3 @@",
  "--- rule",
  "-- ",
  "+++ counter",
  "+kept",
  " tail",
  "\\ No newline at end of file",
  "diff --git a/two.ts b/two.ts",
  "--- /dev/null",
  "+++ b/two.ts",
  "@@ -0,0 +1 @@",
  "+first",
);

test("the file viewer, the diff view and the run summary count an odd patch the same way", () => {
  const files = parsePatch(ODD)!;
  const counted = files.map((file) => [file.added, file.removed]);
  assertEquals(counted, [[2, 2], [1, 0]]);
  assertEquals(
    diffFiles(ODD).map((file) => [file.added, file.removed]),
    counted,
  );
  assertEquals(summarizePatch(ODD), { files: 2, added: 3, removed: 2 });
});

test("a patch that cannot be read and ends every line with a return drops those returns", () => {
  const unreadable = "@@ -1 +1 @@\r\n-a\r\n+b\r\n";
  const [file] = diffFiles(unreadable);
  assertEquals(file?.lines.map((line) => line.text), [
    "@@ -1 +1 @@",
    "a",
    "b",
  ]);
});

test("a patch that cannot be read falls back to the line by line reading", () => {
  const unreadable = "@@ -1 +1 @@\n-a\n+b\n";
  assertEquals(parsePatch(unreadable), null);
  assertEquals(diffFiles(unreadable), parseDiff(unreadable));
});

test("names keep a leading a/ or b/ when the git line shows no prefixes", () => {
  const files = parsePatch(patch(
    "diff --git a/x.ts a/x.ts",
    "--- a/x.ts",
    "+++ a/x.ts",
    "@@ -1 +1 @@",
    "-old",
    "+new",
  ));
  assertEquals(files?.map((file) => file.path), ["a/x.ts"]);
  const plain = parsePatch(patch(
    "--- b/notes.md\t2024-01-01",
    "+++ b/notes.md\t2024-01-02",
    "@@ -1 +1 @@",
    "-old",
    "+new",
  ));
  assertEquals(plain?.map((file) => file.path), ["b/notes.md"]);
});

test("a patch over the parse limit is read up to it and marked partial", () => {
  const body = Array.from({ length: 200 }, (_, n) => `+line ${n}`);
  const text = patch(
    "diff --git a/big.txt b/big.txt",
    "--- /dev/null",
    "+++ b/big.txt",
    "@@ -0,0 +1,200 @@",
    ...body,
  );
  const files = parsePatchHead(text, 400);
  assertEquals(files?.length, 1);
  assertEquals(files?.[0]?.partial, true);
  assertEquals(files![0]!.lines.length < 200, true);
  assertEquals(
    parsePatchHead(text)?.[0]?.lines.length,
    parsePatch(text)?.[0]?.lines.length,
  );
});
