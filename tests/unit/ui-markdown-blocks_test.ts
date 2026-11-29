import { assert, assertEquals } from "@std/assert";
import {
  type MarkdownBlock,
  markdownBlocks,
  type MarkdownInline,
  MOST_NESTING,
  MOST_TABLE_CELLS,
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
  const read = (source: string) => {
    const started = performance.now();
    const blocks = markdownBlocks(source);
    const took = performance.now() - started;
    assert(took < 3_000, `${source.slice(0, 20)} took ${Math.round(took)} ms`);
    return blocks;
  };
  assertEquals(depthOf(read(`${"> ".repeat(60_000)}x`)), MOST_NESTING);
  assertEquals(depthOf(read(`${"- ".repeat(60_000)}x`)), MOST_NESTING);
  const staircase = Array.from(
    { length: 1_500 },
    (_, level) => `${"  ".repeat(level)}- x`,
  ).join("\n");
  assertEquals(depthOf(read(staircase)), MOST_NESTING);
  read(`- x${"\n".repeat(120_000)}y`);
  read(`- x\n${"\n  ".repeat(60_000)}\n  y`);
  read("- x\n".repeat(60_000));
  read(`1. ${" ".repeat(120_000)}\u2028`);
  read(`${" ".repeat(120_000)}- x`);
  read(`<a${" ".repeat(120_000)}`);
  read("```\n".repeat(60_000));
  read(`${"`".repeat(120_000)}x\``);
  read(`> a\n${"b\n".repeat(60_000)}`);
  read(`<a ${"x ".repeat(60_000)}<`);
  read("a\n".repeat(60_000));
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

function spoken(nodes: readonly MarkdownInline[]): string {
  return nodes.map((node) => {
    switch (node.kind) {
      case "text":
        return node.text;
      case "code":
        return `<code>${node.text}</code>`;
      case "break":
        return "<br>";
      case "strong":
        return `<strong>${spoken(node.content)}</strong>`;
      case "emphasis":
        return `<em>${spoken(node.content)}</em>`;
      case "struck":
        return `<s>${spoken(node.content)}</s>`;
      case "link":
        return `<a ${node.href}>${spoken(node.content)}</a>`;
      case "image":
        return `<img ${node.alt}|${node.address}|${node.href ?? ""}>`;
    }
  }).join("");
}

function show(blocks: readonly MarkdownBlock[]): string {
  return blocks.map((block): string => {
    switch (block.kind) {
      case "paragraph":
        return `<p>${spoken(block.content)}</p>`;
      case "heading": {
        const level = Math.max(2, block.level);
        return `<h${level}>${spoken(block.content)}</h${level}>`;
      }
      case "rule":
        return "<hr>";
      case "code":
      case "overflow":
        return `<pre>${block.text}</pre>`;
      case "html":
        return `<html>${block.text}</html>`;
      case "table":
        return "<table>";
      case "list":
        return block.items.map((item) => `<li>${show(item)}</li>`).join("");
      case "quote":
        return `<quote>${show(block.blocks)}</quote>`;
    }
  }).join("");
}

const reads = (source: string) => show(markdownBlocks(source));

function marks(cases: readonly (readonly [string, string])[]) {
  for (const [source, expected] of cases) {
    assertEquals(reads(source), expected, JSON.stringify(source));
  }
}

Deno.test("emphasis opens after a slash, a dot, code or a link", () => {
  marks([
    [
      "**read**/**write** access",
      "<p><strong>read</strong>/<strong>write</strong> access</p>",
    ],
    ["**Yes**/**No**", "<p><strong>Yes</strong>/<strong>No</strong></p>"],
    ["*GET*/*POST*", "<p><em>GET</em>/<em>POST</em></p>"],
    ["and/**or** pick", "<p>and/<strong>or</strong> pick</p>"],
    ["`a`/**b** x", "<p><code>a</code>/<strong>b</strong> x</p>"],
    [
      "[x](https://a.test)/**y**",
      "<p><a https://a.test>x</a>/<strong>y</strong></p>",
    ],
    ["**one**.**two**", "<p><strong>one</strong>.<strong>two</strong></p>"],
    ["***both***", "<p><em><strong>both</strong></em></p>"],
    ["two *file*s", "<p>two <em>file</em>s</p>"],
  ]);
});

Deno.test("marks nest inside marks and links", () => {
  marks([
    [
      "**Run `pnpm test` first**",
      "<p><strong>Run <code>pnpm test</code> first</strong></p>",
    ],
    ["*see `x` here*", "<p><em>see <code>x</code> here</em></p>"],
    [
      "**see [docs](https://a.test)**",
      "<p><strong>see <a https://a.test>docs</a></strong></p>",
    ],
    [
      "[`code` link](https://a.test)",
      "<p><a https://a.test><code>code</code> link</a></p>",
    ],
    [
      "[**bold link**](https://a.test)",
      "<p><a https://a.test><strong>bold link</strong></a></p>",
    ],
    [
      "_underscore_ and __strong__",
      "<p><em>underscore</em> and <strong>strong</strong></p>",
    ],
    [
      "keep snake_case_name and __init__.py as typed",
      "<p>keep snake_case_name and __init__.py as typed</p>",
    ],
  ]);
});

Deno.test("escapes, code, addresses, entities and line breaks are read", () => {
  marks([
    ["[x](https://a.test/A_(b))", "<p><a https://a.test/A_(b)>x</a></p>"],
    [
      "\\*not em\\* and \\`not code\\`",
      "<p>*not em* and `not code`</p>",
    ],
    ["\\# not a heading", "<p># not a heading</p>"],
    ["`` a ` b ``", "<p><code>a ` b</code></p>"],
    ['[x](https://a.test "Title")', "<p><a https://a.test>x</a></p>"],
    [
      "<https://a.test/x>",
      "<p><a https://a.test/x>https://a.test/x</a></p>",
    ],
    ["[ref][r]\n\n[r]: https://a.test", "<p><a https://a.test>ref</a></p>"],
    ["one  \ntwo", "<p>one<br>two</p>"],
    ["one\\\ntwo", "<p>one<br>two</p>"],
    ["a &amp; b &lt; c", "<p>a & b < c</p>"],
    ["~~gone~~", "<p><s>gone</s></p>"],
  ]);
});

Deno.test("indented code, other heading forms and spaced rules are blocks", () => {
  marks([
    ["    indented code\n    more", "<pre>indented code\nmore</pre>"],
    [
      "text\n\n    npm run x\n\ntext",
      "<p>text</p><pre>npm run x</pre><p>text</p>",
    ],
    ["Title\n===\n\nbody", "<h2>Title</h2><p>body</p>"],
    ["Sub\n---\n\nbody", "<h2>Sub</h2><p>body</p>"],
    ["## Title ##", "<h2>Title</h2>"],
    ["  ## spaced", "<h2>spaced</h2>"],
    ["- - -", "<hr>"],
    ["* * *", "<hr>"],
    ["_ _ _", "<hr>"],
  ]);
});

Deno.test("asterisks in file patterns and sums stay as written", () => {
  for (
    const text of [
      "src/*.ts and tests/*.ts",
      "*.md and *.ts",
      "**/*.ts then dist/**",
      "**/*.md and 2*3*4",
      "2 * 3 * 4",
      "**/node_modules/**",
      "*path/*",
      "use *path/* here",
      "*.ts under src/*",
      "**.ts under src/**",
      "src/*_test.go and pkg/*_test.go",
      "run src/**/ and lib/**/",
      "dist/**/*.js and src/**/*.ts",
    ]
  ) {
    assertEquals(reads(text), `<p>${text}</p>`, text);
  }
});

Deno.test("emphasis may still end in a slash or start like a path", () => {
  for (
    const word of [
      "scripts/",
      "references/",
      ".github/",
      "the scripts/",
      "/clear",
      ".env",
    ]
  ) {
    assertEquals(
      reads(`in **${word}** here`),
      `<p>in <strong>${word}</strong> here</p>`,
      word,
    );
  }
});

Deno.test("an address that could run code is never a link", () => {
  for (
    const source of [
      "[x](javascript:alert(1))",
      "[x](JavaScript:alert(1))",
      "[x](javascript&#58;alert(1))",
      "[x](data:text/html;base64,PHNjcmlwdD4=)",
      "[x](data:image/png;base64,iVBOR)",
      "[x](vbscript:run)",
      "[x](file:///etc/passwd)",
      "<javascript:alert(1)>",
      "[x][r]\n\n[r]: javascript:alert(1)",
      "[![b](https://a.test/b.svg)](javascript:alert(1))",
      "[![b](data:image/png;base64,iVBOR)](data:text/html,x)",
      "![b](data:image/png;base64,iVBOR)",
    ]
  ) {
    const [first] = markdownBlocks(source);
    assert(first?.kind === "paragraph", source);
    const linked = JSON.stringify(first.content).match(/"href":"([^"]*)"/g);
    for (const href of linked ?? []) {
      assert(href.startsWith('"href":"https://'), `${source} -> ${href}`);
    }
  }
});

Deno.test("other addresses show as source and images are only named", () => {
  marks([
    ["[docs](./a.md)", "<p>[docs](./a.md)</p>"],
    ["<ftp://a.test>", "<p><ftp://a.test></p>"],
    ["![Chart](./chart.png)", "<p><img Chart|./chart.png|></p>"],
    [
      "[![Build](https://ci.test/b.svg)](https://ci.test/run)",
      "<p><img Build|https://ci.test/b.svg|https://ci.test/run></p>",
    ],
    [
      "[![Build](https://ci.test/b.svg)](./run)",
      "<p><img Build|https://ci.test/b.svg|></p>",
    ],
    ["an <b>inline</b> tag", "<p>an <b>inline</b> tag</p>"],
  ]);
});

Deno.test("an address with square brackets still links", () => {
  for (
    const address of [
      "https://api.test/items?page[size]=2",
      "https://[::1]/path",
    ]
  ) {
    assertEquals(
      reads(`see [docs](${address}) now`),
      `<p>see <a ${address}>docs</a> now</p>`,
    );
  }
});

const bomb = (columns: number, rows: number) =>
  [
    "a|".repeat(columns),
    "-|".repeat(columns),
    ...Array.from({ length: rows }, () => "|"),
  ].join("\n");

Deno.test("a table never renders more cells than the limit", () => {
  const wide = markdownBlocks(bomb(800, 800));
  assertEquals(wide.map((block) => block.kind), ["overflow", "paragraph"]);
  const lines = wide.flatMap((block) =>
    "text" in block ? block.text.split("\n") : []
  );
  assertEquals(lines.length, 802);
  const [tall, rest] = markdownBlocks(bomb(40, 400));
  assert(tall?.kind === "table" && rest?.kind === "overflow");
  assertEquals(tall.rows.length, MOST_TABLE_CELLS / 40 - 1);
  assertEquals(tall.rows.length + rest.text.split("\n").length, 400);
  const two = markdownBlocks(`${bomb(40, 124)}\n\n${bomb(40, 3)}`);
  assertEquals(two.map((block) => block.kind), ["table", "overflow"]);
});

Deno.test("long hostile lines are read in time", () => {
  for (
    const source of [
      "[".repeat(120_000),
      "[a](".repeat(40_000),
      "*".repeat(120_001),
      " **a/".repeat(20_000),
      " *a".concat("/".repeat(120_000)),
      "*a ".repeat(20_000).concat("b* ".repeat(20_000)),
      "*.a ".repeat(10_000).concat("a/* ".repeat(10_000)),
      "**x *".repeat(20_000),
      "a**b".repeat(20_000),
      "__a".repeat(20_000),
      "~~a ".repeat(20_000),
      "`".concat("a".repeat(120_000)),
      "[a](".concat("]".repeat(120_000)),
      "![".repeat(60_000),
      "![](".repeat(30_000),
      "[![a](b)](".repeat(10_000),
      "<a ".repeat(40_000),
      "&#".repeat(60_000),
      `#${" ".repeat(120_000)}\u2028`,
      `a | b\n|${" ".repeat(120_000)}x`,
      `a | b\n|${"- ".repeat(60_000)}x`,
      "[a]: b\n".repeat(20_000),
    ]
  ) {
    const at = performance.now();
    markdownBlocks(source);
    const took = performance.now() - at;
    assert(took < 3_000, `${source.slice(0, 20)} took ${Math.round(took)} ms`);
  }
});

Deno.test("marks nested too deep are shown as typed", () => {
  const shown = reads(`${"*a **b ".repeat(200)}x${" b** a*".repeat(200)}`);
  assert(shown.includes("x"), shown.slice(0, 200));
  assert(shown.split("<strong>").length + shown.split("<em>").length <= 34);
});

Deno.test("a fence indented under a numbered item keeps its inner indent", () => {
  const fence = "  ```py\n  def run():\n      return 1\n  ```";
  assertEquals(outline(markdownBlocks(`1. Run it\n${fence}`)), [
    ["ol 1", [["Run it", "code py: def run():\n    return 1"]]],
  ]);
});

Deno.test("a list inside a quoted list item still nests at two spaces", () => {
  assertEquals(
    outline(markdownBlocks("- Read\n  > 1. one\n  >   - two")),
    [["ul", [["Read", ["quote", [["ol 1", [["one", ["ul", [["two"]]]]]]]]]]]],
  );
});

for (
  const [name, source] of [
    ["lists that keep changing type", "- a\n1. b\n".repeat(10_000)],
    [
      "lists that change type before a paragraph",
      "- a\n1. b\n".repeat(10_000) + "\nThat is all.",
    ],
    [
      "very long runs of asterisks",
      "*".repeat(45_000) + "a" + "*".repeat(45_000),
    ],
  ] as const
) {
  Deno.test(`${name} are read in time`, () => {
    const started = performance.now();
    markdownBlocks(source);
    const took = performance.now() - started;
    assert(took < 3_000, `took ${Math.round(took)} ms`);
  });
}

Deno.test("a deeper list earlier on does not flatten a later nested step", () => {
  assertEquals(
    outline(markdownBlocks(
      "1. see\n      - Run\n   2) Then\n     1. Check\n        1. Verify",
    )),
    [["ol 1", [[
      "see",
      ["ul", [["Run"]]],
      ["ol 2", [["Then", ["ol 1", [["Check", ["ol 1", [["Verify"]]]]]]]]],
    ]]]],
  );
});
