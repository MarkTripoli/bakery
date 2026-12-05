import { assertEquals } from "@std/assert";
import {
  inputHeadings,
  MAX_HEADING_CHARACTERS,
  MAX_HEADINGS_PER_INPUT,
} from "../../apps/worker/src/context-headings.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

const headingsOf = (text: string, mediaType = "text/markdown") =>
  inputHeadings(mediaType, bytes(text))?.headings;

Deno.test("headings keep their level and lose closing marks", () => {
  assertEquals(
    headingsOf(
      "# Brief\r\n\r\ntext\r\n## Scope ##\r\n### C#\r\n#hashtag\r\n# \r\n",
    ),
    ["# Brief", "## Scope", "### C#"],
  );
});

Deno.test("lines inside fences and front matter are not headings", () => {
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

Deno.test("only markdown inputs are outlined", () => {
  assertEquals(headingsOf("# Not markdown", "text/plain"), undefined);
  assertEquals(headingsOf("no headings here"), undefined);
  assertEquals(
    headingsOf("# With a charset", "Text/Markdown; charset=utf-8"),
    ["# With a charset"],
  );
});

Deno.test("a long outline is cut and says how much it left out", () => {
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
