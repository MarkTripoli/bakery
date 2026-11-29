import { assert, assertEquals } from "@std/assert";
import {
  type MarkdownBlock,
  markdownBlocks,
  MOST_NESTING,
} from "../../packages/ui/src/markdown-blocks.ts";

function outline(blocks: readonly MarkdownBlock[]): unknown[] {
  return blocks.map((block) => {
    switch (block.kind) {
      case "paragraph":
        return block.text;
      case "list":
        return [
          block.ordered ? `ol ${block.start}` : "ul",
          block.items.map(outline),
        ];
      case "quote":
        return ["quote", outline(block.blocks)];
      case "code":
        return `code ${block.language}: ${block.text}`;
      case "html":
        return `html: ${block.text}`;
      default:
        return block.kind;
    }
  });
}

Deno.test("numbered steps stay separate items and keep their start", () => {
  assertEquals(outline(markdownBlocks("3. Read\n4. Check\n5. Ship")), [
    ["ol 3", [["Read"], ["Check"], ["Ship"]]],
  ]);
});

Deno.test("nested lists keep their levels at two or more spaces", () => {
  const source = "1. Read\n  - the diff\n  - the tests\n2. Check\n\n   - twice";
  assertEquals(outline(markdownBlocks(source)), [
    ["ol 1", [
      ["Read", ["ul", [["the diff"], ["the tests"]]]],
      ["Check", ["ul", [["twice"]]]],
    ]],
  ]);
});

Deno.test("a list item keeps its wrapped line, its code and its blank lines", () => {
  const source =
    "- Run it\nand wait\n\n  ```bash\n  pnpm test\n  ```\n- Done\n\nAfter";
  assertEquals(outline(markdownBlocks(source)), [
    ["ul", [["Run it\nand wait", "code bash: pnpm test"], ["Done"]]],
    "After",
  ]);
});

Deno.test("a year at the start of a wrapped line does not open a list", () => {
  assertEquals(outline(markdownBlocks("It shipped in\n2026. Then more.")), [
    "It shipped in\n2026. Then more.",
  ]);
});

Deno.test("quotes hold their own blocks", () => {
  assertEquals(outline(markdownBlocks("> Note\n>\n> - one\n\nout")), [
    ["quote", ["Note", ["ul", [["one"]]]]],
    "out",
  ]);
});

Deno.test("raw HTML is its own block and an autolink is not HTML", () => {
  assertEquals(
    outline(markdownBlocks("<script>alert(1)</script>\n\n<!-- x -->")),
    ["html: <script>alert(1)</script>", "html: <!-- x -->"],
  );
  assertEquals(outline(markdownBlocks("<https://example.com>")), [
    "<https://example.com>",
  ]);
});

const depthOf = (blocks: readonly MarkdownBlock[]): number =>
  Math.max(
    0,
    ...blocks.map((block) =>
      block.kind === "quote"
        ? 1 + depthOf(block.blocks)
        : block.kind === "list"
        ? 1 + Math.max(0, ...block.items.map(depthOf))
        : 0
    ),
  );

Deno.test("nesting stops at the limit and hostile files are read in time", () => {
  const started = performance.now();
  assertEquals(
    depthOf(markdownBlocks(`${"> ".repeat(60_000)}x`)),
    MOST_NESTING,
  );
  assertEquals(
    depthOf(markdownBlocks(`${"- ".repeat(60_000)}x`)),
    MOST_NESTING,
  );
  const staircase = Array.from(
    { length: 1_500 },
    (_, level) => `${"  ".repeat(level)}- x`,
  ).join("\n");
  assertEquals(depthOf(markdownBlocks(staircase)), MOST_NESTING);
  markdownBlocks(`- x${"\n".repeat(120_000)}y`);
  markdownBlocks(`- x\n${"\n  ".repeat(60_000)}\n  y`);
  markdownBlocks("- x\n".repeat(60_000));
  markdownBlocks(`1. ${" ".repeat(120_000)}\u2028`);
  markdownBlocks(`${" ".repeat(120_000)}- x`);
  markdownBlocks(`<a${" ".repeat(120_000)}`);
  markdownBlocks("```\n".repeat(60_000));
  markdownBlocks(`${"`".repeat(120_000)}x\``);
  markdownBlocks(`> a\n${"b\n".repeat(60_000)}`);
  markdownBlocks(`<a ${"x ".repeat(60_000)}<`);
  markdownBlocks("a\n".repeat(60_000));
  assert(performance.now() - started < 2_000);
});

Deno.test("a line that opens with an inline code span is not a fence", () => {
  assertEquals(
    outline(markdownBlocks("```npm test``` runs them.\n\n# After")),
    ["```npm test``` runs them.", "heading"],
  );
});

Deno.test("only a bare run of the same fence closes a code block", () => {
  assertEquals(
    outline(markdownBlocks("```md\n```bash\nls\n```\nAfter")),
    ["code md: ```bash\nls", "After"],
  );
  assertEquals(
    outline(markdownBlocks("````\n```\n````\nAfter")),
    ["code : ```", "After"],
  );
  assertEquals(
    outline(markdownBlocks("~~~\n```\n~~~ \nAfter")),
    ["code : ```", "After"],
  );
});

Deno.test("a wrapped quote line without its marker stays in the quote", () => {
  assertEquals(
    outline(markdownBlocks("> Read the diff\nbefore you answer.\n\nAfter")),
    [["quote", ["Read the diff\nbefore you answer."]], "After"],
  );
  assertEquals(
    outline(markdownBlocks("> ```\n> ls\nAfter")),
    [["quote", ["code : ls"]], "After"],
  );
  assertEquals(outline(markdownBlocks("> # Title\nAfter")), [
    ["quote", ["heading"]],
    "After",
  ]);
});

Deno.test("a wrapped line that starts with a placeholder stays in its paragraph", () => {
  assertEquals(
    outline(markdownBlocks("Close the\n<issue> when done.")),
    ["Close the\n<issue> when done."],
  );
  assertEquals(
    outline(markdownBlocks("<issue> is the number.")),
    ["<issue> is the number."],
  );
  assertEquals(outline(markdownBlocks("<example>\nx\n</example>")), [
    "html: <example>\nx\n</example>",
  ]);
  assertEquals(outline(markdownBlocks("Text\n<div>")), [
    "Text",
    "html: <div>",
  ]);
});
