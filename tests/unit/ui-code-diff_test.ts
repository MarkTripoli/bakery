import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  DIFF_SIGNS,
  isolatePath,
  markInvisible,
  parseDiff,
  splitMarks,
  withoutTransportReturns,
} from "../../apps/web/src/lib/code-diff.ts";
import {
  INVISIBLE_MARK,
  markedNodes,
} from "../../apps/web/src/components/ui/code/invisible-marks.ts";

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

const HIDDEN_CLASSES: Readonly<Record<string, readonly string[]>> = {
  "zero width and direction marks": ["\u200b", "\u200e", "\u200f"],
  "word joiner and invisible operators": [
    "\u2060",
    "\u2061",
    "\u2062",
    "\u2063",
    "\u2064",
  ],
  "byte order mark and mongolian vowel separator": ["\ufeff", "\u180e"],
  "line and paragraph separators": ["\u2028", "\u2029"],
  "embedding, override and isolate controls": [
    "\u202a",
    "\u202b",
    "\u202c",
    "\u202d",
    "\u202e",
    "\u2066",
    "\u2067",
    "\u2068",
    "\u2069",
    "\u061c",
  ],
  "C0 and C1 controls": [
    "\u0000",
    "\u0001",
    "\u001b",
    "\u007f",
    "\u0085",
    "\u009f",
  ],
  "soft hyphen": ["\u00ad"],
  "deprecated format controls": [
    "\u206a",
    "\u206b",
    "\u206c",
    "\u206d",
    "\u206e",
    "\u206f",
  ],
  "interlinear annotation and arabic number signs": [
    "\ufff9",
    "\ufffa",
    "\ufffb",
    "\u0600",
    "\u0605",
  ],
  "invisible fillers and joiners": [
    "\u034f",
    "\u115f",
    "\u1160",
    "\u17b4",
    "\u17b5",
    "\u3164",
    "\uffa0",
  ],
  "tag characters": ["\u{e0000}", "\u{e0001}", "\u{e0041}", "\u{e007f}"],
  "supplementary variation selectors": ["\u{e0100}", "\u{e01ef}"],
  "mongolian free variation selectors": [
    "\u180b",
    "\u180c",
    "\u180d",
    "\u180e",
    "\u180f",
  ],
  "invisible operators, marks and unassigned ignorables": [
    "\u061c",
    "\u2060",
    "\u2061",
    "\u2064",
    "\ufeff",
    "\u{1d173}",
    "\u{e0fff}",
  ],
};

for (const [name, characters] of Object.entries(HIDDEN_CLASSES)) {
  test(`${name} are shown as marks`, () => {
    for (const character of characters) {
      const code = character.codePointAt(0)!.toString(16).toUpperCase()
        .padStart(4, "0");
      assertEquals(markInvisible(`a${character}b`), `a<U+${code}>b`);
      assertEquals(splitMarks(`a${character}b`), [
        { text: "a", mark: false },
        { text: `U+${code}`, mark: true },
        { text: "b", mark: false },
      ]);
    }
  });
}

test("tab, newline and ordinary text are never marked", () => {
  assertEquals(markInvisible("a\tb\nc \u00e9\u4e2d"), "a\tb\nc \u00e9\u4e2d");
  assertEquals(splitMarks("plain"), [{ text: "plain", mark: false }]);
  assertEquals(splitMarks(""), []);
});

test("a joiner between letters or emoji is part of the text, anywhere else it is a mark", () => {
  const family = "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}";
  assertEquals(splitMarks(family), [{ text: family, mark: false }]);
  const heart = "\u2764\ufe0f\u200d\u{1f525}";
  assertEquals(splitMarks(heart), [{ text: heart, mark: false }]);
  const persian = "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645";
  assertEquals(splitMarks(persian), [{ text: persian, mark: false }]);
  for (const joiner of ["\u200c", "\u200d"]) {
    const code = joiner === "\u200c" ? "U+200C" : "U+200D";
    assertEquals(markInvisible(`a ${joiner} b`), `a <${code}> b`);
    assertEquals(markInvisible(`${joiner}a`), `<${code}>a`);
    assertEquals(markInvisible(`a${joiner}`), `a<${code}>`);
    assertEquals(markInvisible(`a${joiner}1`), `a<${code}>1`);
  }
});

test("a joiner between letters of a script that joins is text, between other letters it is a mark", () => {
  const plain = [
    "\u0628\u200d\u0628",
    "\u0915\u094d\u200d\u0937",
    "\u0d15\u0d4d\u200d\u0d37",
    "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645",
  ];
  for (const word of plain) {
    assertEquals(splitMarks(word), [{ text: word, mark: false }]);
  }
  for (const joiner of ["\u200c", "\u200d"]) {
    const code = joiner === "\u200c" ? "U+200C" : "U+200D";
    assertEquals(
      markInvisible(`const fo${joiner}o = 1;`),
      `const fo<${code}>o = 1;`,
    );
    assertEquals(markInvisible(`src/ut${joiner}il.ts`), `src/ut<${code}>il.ts`);
    assertEquals(
      markInvisible(`\u043f${joiner}\u043f`),
      `\u043f<${code}>\u043f`,
    );
    assertEquals(
      markInvisible(`\u03b1${joiner}\u03b2`),
      `\u03b1<${code}>\u03b2`,
    );
    assertEquals(markInvisible(`a${joiner}\u0628`), `a<${code}>\u0628`);
    assertEquals(markInvisible(`\u0628${joiner}a`), `\u0628<${code}>a`);
  }
});

test("a variation selector is plain after an emoji, a keycap digit or a CJK ideograph", () => {
  const plain = [
    "\u263a\ufe0f",
    "\u2764\ufe0f",
    "\u263a\ufe0e",
    "1\ufe0f\u20e3",
    "\u{1f469}\u{1f3fd}\u200d\u{1f680}",
    "\u2764\ufe0f\u200d\u{1f525}",
    "\u8fba\ufe00",
    "\u8fba\ufe02",
  ];
  for (const text of plain) {
    assertEquals(splitMarks(text), [{ text, mark: false }]);
  }
});

test("a variation selector inside a word or path is a mark", () => {
  assertEquals(markInvisible("fo\ufe0fo"), "fo<U+FE0F>o");
  assertEquals(markInvisible("fo\ufe0eo"), "fo<U+FE0E>o");
  assertEquals(markInvisible("src/ut\ufe0fil.ts"), "src/ut<U+FE0F>il.ts");
  assertEquals(markInvisible("1\ufe0f"), "1<U+FE0F>");
  assertEquals(markInvisible("\u8fba\ufe0f"), "\u8fba<U+FE0F>");
  assertEquals(
    markInvisible("a\ufe0f\u200d\u{1f600}"),
    "a<U+FE0F><U+200D>\u{1f600}",
  );
});

test("a return that ends every line is transport, a lone one is content", () => {
  assertEquals(withoutTransportReturns("a\r\nb\r\n"), "a\nb\n");
  assertEquals(withoutTransportReturns("a\r\nb"), "a\nb");
  assertEquals(withoutTransportReturns("a\nb\r\n"), "a\nb\r\n");
  assertEquals(withoutTransportReturns("x\r"), "x\r");
  assertEquals(withoutTransportReturns("a\n\nb\r\n"), "a\n\nb\r\n");
});

test("a marked node carries the key it is given", () => {
  const node = markedNodes("a\u202eb", 7) as { key: string | null };
  assertEquals(node.key, "7");
});

test("a carriage return is one mark", () => {
  assertEquals(splitMarks("x\r"), [
    { text: "x", mark: false },
    { text: "\u240d", mark: true },
  ]);
});

test("typed text that looks like a mark stays plain text and is not a chip", () => {
  assertEquals(splitMarks("<U+202E>"), [{ text: "<U+202E>", mark: false }]);
  assertEquals(markedNodes("<U+202E>"), "<U+202E>");
  const hidden = markedNodes("a\u202eb") as {
    props: { children: readonly unknown[] };
  };
  const [before, chip, after] = hidden.props.children as [
    string,
    { type: string; props: Record<string, unknown> },
    string,
  ];
  assertEquals([before, after], ["a", "b"]);
  assertEquals(chip.type, "span");
  assertEquals(chip.props.className, INVISIBLE_MARK);
  assertEquals(chip.props.children, "U+202E");
});
