import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  inputHeadings,
  MAX_HEADING_CHARACTERS,
  MAX_HEADINGS_PER_INPUT,
} from "../../apps/worker/src/context-headings.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

const headingsOf = (text: string, mediaType = "text/markdown") =>
  inputHeadings(mediaType, bytes(text))?.headings;

test("headings keep their level and lose closing marks", () => {
  assertEquals(
    headingsOf(
      "# Brief\r\n\r\ntext\r\n## Scope ##\r\n### C#\r\n#hashtag\r\n# \r\n",
    ),
    ["# Brief", "## Scope", "### C#"],
  );
});

test("lines inside fences and front matter are not headings", () => {
  assertEquals(
    headingsOf(
      [
        "---",
        "# a yaml comment",
        "---",
        "# Real",
        "````sh",
        "# a shell comment",
        "```",
        "# still inside the fence",
        "````",
        "~~~",
        "## inside tildes",
        "~~~",
        "    # indented code",
        "## After",
      ].join("\n"),
    ),
    ["# Real", "## After"],
  );
});

test("only markdown inputs are outlined", () => {
  assertEquals(headingsOf("# Not markdown", "text/plain"), undefined);
  assertEquals(headingsOf("no headings here"), undefined);
  assertEquals(
    headingsOf("# With a charset", "Text/Markdown; charset=utf-8"),
    ["# With a charset"],
  );
});

test("a long outline is cut and says how much it left out", () => {
  const many = Array.from(
    { length: MAX_HEADINGS_PER_INPUT + 3 },
    (_, index) => `## Part ${index}`,
  );
  const outline = inputHeadings("text/markdown", bytes(many.join("\n")))!;
  assertEquals(outline.headings.length, MAX_HEADINGS_PER_INPUT);
  assertEquals(outline.omitted, 3);
  const [long] = headingsOf(`# ${"é".repeat(500)}`)!;
  assertEquals([...long].length, MAX_HEADING_CHARACTERS + 2);
});

test("titles underlined with = or - are listed at their level", () => {
  assertEquals(
    headingsOf(
      [
        "The brief",
        "=====",
        "",
        "A title over",
        "two lines",
        "---",
        "",
        "text",
        "",
        "---",
        "- item",
        "---",
        "> quoted",
        "===",
        "| a | b |",
        "|---|---|",
        "    code",
        "---",
      ].join("\n"),
    ),
    ["# The brief", "## A title over two lines"],
  );
});

test("a file that opens with a rule keeps its titles", () => {
  assertEquals(
    headingsOf("---\n\n# First\n\n---\n\n# Second\n"),
    ["# First", "# Second"],
  );
  assertEquals(
    headingsOf("---\n# First\nSome prose here.\n\n---\n# Second\n"),
    ["# First", "# Second"],
  );
  assertEquals(
    headingsOf("---\ntitle: Brief\ntags:\n- a\n---\n# Body\n"),
    ["# Body"],
  );
});

const LARGEST_WHOLE_INPUT_BYTES = 8 * 1024 * 1024;
const READ_BOUND_MS = 4000;

const filled = (before: string, fill: string, after: string) =>
  before + fill.repeat(LARGEST_WHOLE_INPUT_BYTES - 16) + after;

for (
  const [shape, text] of [
    ["spaces inside a title", filled("# a", " ", "b")],
    ["tabs inside a title", filled("# a", "\t", "b")],
    ["a line separator after spaces", filled("#", " ", "x\u2028")],
    ["a run of fence marks", filled("", "`", "\u2028")],
    ["closing marks that never close", filled("# a", "#", "b")],
    ["one title per line", "# a\n".repeat(LARGEST_WHOLE_INPUT_BYTES / 4)],
    ["one long underlined paragraph", `${"a\n".repeat(2_000_000)}===`],
  ] as const
) {
  test(`the largest input is read in one pass: ${shape}`, () => {
    const input = bytes(text);
    const started = performance.now();
    inputHeadings("text/markdown", input);
    const elapsed = performance.now() - started;
    assert(elapsed < READ_BOUND_MS, `took ${Math.round(elapsed)} ms`);
  });
}
