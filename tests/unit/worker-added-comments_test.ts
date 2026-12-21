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
import { harnessStepPrompt } from "../../apps/worker/src/step-prompt.ts";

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

test("an asterisk line that reads as code is not a comment", () => {
  assertEquals(
    findAddedComments(
      diffOf("src/a.ts", 1, [
        "+*pointer = 1;",
        "+  * 2",
        "+  * factor;",
        "+  * (a + b)",
      ]),
    ),
    [],
  );
});

test("added asterisk lines in a hunk that starts inside a block are comments", () => {
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -12,2 +12,5 @@",
    "  * Existing description.",
    "+ * Added detail.",
    "+ * @param value the input",
    "+ *",
    "  */",
  ].join("\n");
  assertEquals(
    findAddedComments(diff).map(({ line }) => line),
    [13, 14, 15],
  );
});

test("an added block close in a hunk that starts inside a block is a comment", () => {
  const diff = diffOf("src/a.css", 4, ["+ * trailing note", "+ */"]);
  assertEquals(
    findAddedComments(diff).map(({ line }) => line),
    [4, 5],
  );
});

test("asterisk lines are not comments in a file type without block comments", () => {
  assertEquals(
    findAddedComments(diffOf("notes.txt", 1, ["+* bullet", "+ * item"])),
    [],
  );
});

test("hash comments are reported in shell, Python, YAML, TOML and Dockerfiles", () => {
  const files = [
    "scripts/run.sh",
    "tools/a.py",
    ".github/workflows/ci.yml",
    "config/app.yaml",
    "pyproject.toml",
    "Dockerfile",
    "docker/worker.Dockerfile",
  ];
  for (const file of files) {
    assertEquals(
      findAddedComments(diffOf(file, 3, ["+value = 1", "+# note"])),
      [{ file, line: 4 }],
    );
  }
});

test("a trailing hash comment is reported", () => {
  assertEquals(
    findAddedComments(
      diffOf("tools/a.py", 1, ["+total = 1  # running total", "+x = 2#tag"]),
    ),
    [{ file: "tools/a.py", line: 1 }],
  );
  assertEquals(
    findAddedComments(diffOf("ci.yml", 1, ["+  run: make # build"])),
    [{ file: "ci.yml", line: 1 }],
  );
});

test("a shebang and hash tool directives pass", () => {
  const diff = [
    diffOf("scripts/run.sh", 1, [
      "+#!/usr/bin/env bash",
      "+# shellcheck disable=SC2086",
      "+echo $1 # shellcheck disable=SC2086",
    ]),
    diffOf("tools/a.py", 1, [
      "+#!/usr/bin/env python3",
      "+# -*- coding: utf-8 -*-",
      "+import os  # noqa: F401",
      "+x = []  # type: list[int]",
      "+# pylint: disable=invalid-name",
      "+# pyright: strict",
      "+# fmt: off",
    ]),
    diffOf("Dockerfile", 1, ["+# syntax=docker/dockerfile:1", "+FROM node"]),
    diffOf("a.yaml", 1, ["+# yaml-language-server: $schema=x.json"]),
  ].join("\n");
  assertEquals(findAddedComments(diff), []);
});

test("a hash inside a string or a variable is not a comment", () => {
  const diff = [
    diffOf("tools/a.py", 1, [
      '+label = "# not a comment"',
      "+color = '#ff0000'",
      '+escaped = "say \\" # still text"',
    ]),
    diffOf("scripts/run.sh", 1, [
      "+count=${#items[@]}",
      '+echo "$#"',
      '+url="https://x.test/#top"',
    ]),
    diffOf("config/app.yaml", 1, ['+color: "#fff"', "+anchor: 'a #b'"]),
  ].join("\n");
  assertEquals(findAddedComments(diff), []);
});

test("CSS colours and id selectors are not hash comments", () => {
  assertEquals(
    findAddedComments(
      diffOf("src/a.css", 1, [
        "+#main {",
        "+  color: #fff;",
        "+  background: #1a2b3c;",
        "+}",
      ]),
    ),
    [],
  );
});

test("Markdown headings are not hash comments", () => {
  assertEquals(
    findAddedComments(
      diffOf("docs/a.md", 1, ["+# Heading", "+## Section", "+text # tag"]),
    ),
    [],
  );
});

test("a hash in a TypeScript file is not a comment", () => {
  assertEquals(
    findAddedComments(
      diffOf("src/a.ts", 1, ["+class A { #secret = 1; }", "+  #count = 0;"]),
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

test("the implement and repair prompts carry the comment rule end to end", async () => {
  const repair = {
    revision: "c".repeat(40),
    findings: [],
    failedChecks: [{
      checkRunId: "run-1",
      checkId: "lint",
      result: "failed",
      reason: "lint failed",
      exitCode: 1,
      argv: ["pnpm", "lint"],
    }],
  };
  await withRepository(
    { "AGENTS.md": "- No comments in code.\n" },
    async (directory) => {
      const implement = await harnessStepPrompt({
        repair: undefined,
        planArtifact: "plan-1",
        input: { instructions: "Add a button." },
        worktree: directory,
        implement: { shell: false },
      });
      assertStringIncludes(implement, "plan-1");
      assertStringIncludes(implement, "Add a button.");
      assertStringIncludes(implement, COMMENT_RULE_NOTICE);
      const repaired = await harnessStepPrompt({
        repair,
        planArtifact: "plan-1",
        input: null,
        worktree: directory,
      });
      assertStringIncludes(repaired, "c".repeat(40));
      assertStringIncludes(repaired, COMMENT_RULE_NOTICE);
    },
  );
  await withRepository({}, async (directory) => {
    const plain = await harnessStepPrompt({
      repair,
      planArtifact: "plan-1",
      input: null,
      worktree: directory,
    });
    assertEquals(plain.includes(COMMENT_RULE_NOTICE), false);
  });
});
