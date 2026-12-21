import { test } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertEquals, assertStringIncludes } from "../helpers/assert.ts";
import {
  COMMENT_RULE_NOTICE,
  commentFindings,
  findAddedComments,
  formatAddedComments,
  repositoryForbidsComments,
  withCommentRule,
} from "../../apps/worker/src/added-comments.ts";
import {
  reviewPrompt,
  withCommentFindings,
} from "../../apps/worker/src/reviewer.ts";

function diffOf(file: string, start: number, lines: readonly string[]): string {
  return [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -${start},0 +${start},${lines.length} @@`,
    ...lines,
  ].join("\n");
}

test("an added line comment is reported with its file and line", () => {
  const diff = diffOf("src/a.ts", 10, [
    " const a = 1;",
    "+// note",
    "+const b = 2;",
  ]);
  assertEquals(findAddedComments(diff), [{ file: "src/a.ts", line: 11 }]);
  assertEquals(formatAddedComments(findAddedComments(diff)), "src/a.ts:11");
});

test("every line of an added doc block is reported", () => {
  const diff = diffOf("src/a.ts", 1, [
    "+import x from 'x';",
    "+/**",
    "+ * Does a thing.",
    "+ */",
    "+export const a = 1;",
  ]);
  assertEquals(
    findAddedComments(diff).map(({ line }) => line),
    [2, 3, 4],
  );
});

test("a single-line block comment and a JSX comment are reported", () => {
  const diff = diffOf("src/a.tsx", 1, [
    "+/* one */",
    "+const a = <div>{/* two */}</div>;",
    "+  {/* three */}",
  ]);
  assertEquals(
    findAddedComments(diff).map(({ line }) => line),
    [1, 3],
  );
});

test("a SQL comment is reported only in a SQL file", () => {
  assertEquals(
    findAddedComments(diffOf("db/a.sql", 1, ["+-- note", "+select 1;"])),
    [{ file: "db/a.sql", line: 1 }],
  );
  assertEquals(
    findAddedComments(diffOf("src/a.ts", 1, ["+--counter;"])),
    [],
  );
});

test("a line starting with an asterisk is a comment only inside a block", () => {
  assertEquals(
    findAddedComments(
      diffOf("src/a.ts", 1, ["+* bullet", "+*pointer = 1;", "+  * 2"]),
    ),
    [],
  );
});

test("a block opened on a context line makes added asterisk lines comments", () => {
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,2 +1,3 @@",
    " /**",
    "+ * added",
    "  */",
  ].join("\n");
  assertEquals(findAddedComments(diff), [{ file: "src/a.ts", line: 2 }]);
});

test("a shebang and tool directives pass", () => {
  const diff = diffOf("scripts/run.ts", 1, [
    "+#!/usr/bin/env -S deno run",
    "+// @vitest-environment jsdom",
    "+// @ts-expect-error the fixture is partial",
    "+// lane-stacks: exempt - generated",
    "+// deno-lint-ignore no-explicit-any",
    "+const a = 1;",
  ]);
  assertEquals(findAddedComments(diff), []);
});

test("a license header passes and a later comment does not", () => {
  const diff = diffOf("src/a.ts", 1, [
    "+/*",
    "+ * Copyright 2026 Example",
    "+ * SPDX-License-Identifier: MIT",
    "+ */",
    "+const a = 1;",
    "+// note",
  ]);
  assertEquals(findAddedComments(diff), [{ file: "src/a.ts", line: 6 }]);
});

test("Markdown files, removed lines and context lines are ignored", () => {
  const diff = [
    diffOf("docs/a.md", 1, ["+// example", "+/* example */"]),
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,2 +1,1 @@",
    "-// old note",
    " // kept note",
  ].join("\n");
  assertEquals(findAddedComments(diff), []);
});

test("line numbers follow the new file across hunks and files", () => {
  const diff = [
    "diff --git a/one.ts b/one.ts",
    "--- a/one.ts",
    "+++ b/one.ts",
    "@@ -5,3 +5,3 @@",
    " keep",
    "-old",
    "+// first",
    " keep",
    "@@ -40,1 +40,2 @@",
    " keep",
    "+// second",
    "diff --git a/two.ts b/two.ts",
    "--- a/two.ts",
    "+++ b/two.ts",
    "@@ -1,1 +1,2 @@",
    "+// third",
    " keep",
  ].join("\n");
  assertEquals(
    formatAddedComments(findAddedComments(diff)),
    [
      "one.ts:6",
      "one.ts:41",
      "two.ts:1",
    ].join("\n"),
  );
});

test("a deleted file adds nothing", () => {
  const diff = [
    "diff --git a/gone.ts b/gone.ts",
    "--- a/gone.ts",
    "+++ /dev/null",
    "@@ -1,1 +0,0 @@",
    "-// note",
  ].join("\n");
  assertEquals(findAddedComments(diff), []);
});

test("comment findings are major, one per file, and name the first line", () => {
  const findings = commentFindings([
    { file: "a.ts", line: 3 },
    { file: "a.ts", line: 9 },
    { file: "b.ts", line: 1 },
  ]);
  assertEquals(
    findings.map(({ severity, path, line }) => [severity, path, line]),
    [["major", "a.ts", 3], ["major", "b.ts", 1]],
  );
  assertStringIncludes(findings[0]!.detail, "3, 9");
});

test("comment findings stay inside the detail limit", () => {
  const lines = Array.from({ length: 400 }, (_, index) => ({
    file: "a.ts",
    line: index + 1,
  }));
  const [finding] = commentFindings(lines);
  assertEquals(finding!.detail.length <= 500, true);
});

test("the review reports comment findings ahead of the model's", () => {
  const model = [{
    severity: "note" as const,
    category: "x",
    title: "y",
    path: "z.ts",
    line: null,
    detail: "d",
  }];
  const merged = withCommentFindings(model, [{ file: "a.ts", line: 2 }]);
  assertEquals(merged.map(({ path }) => path), ["a.ts", "z.ts"]);
  assertEquals(withCommentFindings(model, []), model);
});

const reviewInput = {
  revision: "a".repeat(40),
  baseSha: "b".repeat(40),
  evidence: [],
  rules: [],
  stat: "",
  diff: "",
  diffTruncated: false,
  removedSymlinks: 0,
  boundary: "id",
};

test("the review prompt shows the comment check result", () => {
  assertStringIncludes(
    reviewPrompt({ ...reviewInput, commentCheck: ["a.ts:3"] }),
    "comment check failed",
  );
  assertStringIncludes(
    reviewPrompt({ ...reviewInput, commentCheck: [] }),
    "comment check passed",
  );
  assertEquals(
    reviewPrompt(reviewInput).includes("comment check"),
    false,
  );
});

async function withRepository(
  files: Readonly<Record<string, string>>,
  body: (directory: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "comment-rule-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      await mkdir(join(directory, name, ".."), { recursive: true });
      await writeFile(join(directory, name), text);
    }
    await body(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("a repository whose rules forbid comments adds the rule to the prompt", async () => {
  await withRepository(
    { "AGENTS.md": "6. **No comments in code.** Make the code say it.\n" },
    async (directory) => {
      assertEquals(await repositoryForbidsComments(directory), true);
      assertEquals(
        await withCommentRule("Build it.", directory),
        `Build it.\n\n${COMMENT_RULE_NOTICE}`,
      );
    },
  );
  await withRepository(
    { "CLAUDE.md": "- No inline comments.\n" },
    async (directory) => {
      assertEquals(await repositoryForbidsComments(directory), true);
    },
  );
});

test("a repository without the rule leaves the prompt unchanged", async () => {
  await withRepository(
    { "AGENTS.md": "Write clear commit messages.\n" },
    async (directory) => {
      assertEquals(await repositoryForbidsComments(directory), false);
      assertEquals(await withCommentRule("Build it.", directory), "Build it.");
    },
  );
  await withRepository({}, async (directory) => {
    assertEquals(await withCommentRule("Build it.", directory), "Build it.");
  });
});
