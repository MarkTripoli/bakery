import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { splitFrontMatter } from "../../apps/web/src/lib/markdown-front-matter.ts";

const file = (...lines: string[]) => lines.join("\n");

test("name and description lead, then other fields by key, empty ones left out", () => {
  const split = splitFrontMatter(file(
    "---",
    "version: 2",
    "license:",
    "description: >",
    "  Read the diff,",
    "  then run the checks.",
    "allowed-tools: [Read, Bash]",
    "name: review-a-change",
    "metadata:",
    "  team: web",
    "---",
    "",
    "# Review",
  ));
  assertEquals(split, {
    kind: "fields",
    fields: [
      { key: "name", value: "review-a-change" },
      { key: "description", value: "Read the diff, then run the checks." },
      { key: "allowed-tools", value: "Read, Bash" },
      { key: "metadata", value: "team: web" },
      { key: "version", value: "2" },
    ],
    body: "\n# Review",
  });
});

test("Windows line ends and a byte order mark still read", () => {
  assertEquals(splitFrontMatter("\uFEFF---\r\nname: a\r\n---\r\nBody"), {
    kind: "fields",
    fields: [{ key: "name", value: "a" }],
    body: "Body",
  });
});

test("front matter that cannot be read is kept line for line", () => {
  for (
    const source of [
      "description: Use when: asked",
      "name: &a x\ndescription: *a",
      `name: a\ndescription: ${"x".repeat(20_000)}`,
    ]
  ) {
    assertEquals(splitFrontMatter(`---\n${source}\n---\nBody`), {
      kind: "unread",
      source,
      body: "Body",
    });
  }
});

test("a rule at the top of a document is not front matter", () => {
  for (
    const text of [
      "---\nJust a line of prose.\n---\nMore",
      "---\n\n# Title: part one\n\n---",
      "---\nname: never closed",
      "Intro\n---\nname: a\n---",
    ]
  ) {
    assertEquals(splitFrontMatter(text), { kind: "none", body: text });
  }
});

test("a field named like an object property is only text", () => {
  assertEquals(splitFrontMatter("---\n__proto__: x\n---\n"), {
    kind: "fields",
    fields: [{ key: "__proto__", value: "x" }],
    body: "",
  });
});
