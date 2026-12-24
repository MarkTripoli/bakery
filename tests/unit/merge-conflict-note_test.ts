import { test } from "node:test";
import {
  mergeConflictSection,
  withMergeConflictSection,
} from "../../apps/server/src/modules/delivery/merge-conflict-note.ts";
import { assert, assertEquals } from "../helpers/assert.ts";

test("the pull request text names the conflicting files and asks someone to resolve them", () => {
  const section = mergeConflictSection({
    files: ["a.ts", "b.ts"],
    omitted: 0,
  });
  assertEquals(
    withMergeConflictSection("Does the thing.", section),
    [
      "Does the thing.",
      "",
      "## Merge conflict with the target branch",
      "",
      "The target branch could not be merged into this change. These files conflict:",
      "",
      "- `a.ts`",
      "- `b.ts`",
      "",
      "Someone must resolve the conflict before this pull request can be merged.",
      "",
    ].join("\n"),
  );
});

test("a cut list says it is not the whole list", () => {
  const section = mergeConflictSection({ files: ["a.ts"], omitted: 4 });
  assert(section.includes("These are some of the conflicting files:"));
  assert(section.includes("- and 4 more that are not listed here"));
});

test("a run without a conflict gets no text, and an earlier note is taken out", () => {
  assertEquals(mergeConflictSection(null), "");
  assertEquals(mergeConflictSection({ files: [], omitted: 0 }), "");
  assertEquals(withMergeConflictSection("Body.\n", ""), "Body.\n");
  const noted = withMergeConflictSection(
    "Body.",
    mergeConflictSection({ files: ["a.ts"], omitted: 0 }),
  );
  assertEquals(withMergeConflictSection(noted, ""), "Body.");
});

test("adding the note again replaces it instead of repeating it", () => {
  const section = mergeConflictSection({ files: ["a.ts"], omitted: 0 });
  const once = withMergeConflictSection("Body.", section);
  assertEquals(withMergeConflictSection(once, section), once);
});

test("a path with Markdown characters stays inside its own code span", () => {
  const section = mergeConflictSection({
    files: [
      "docs/[x](http://e.test) @team #1 <img>.md",
      "a`b``c.ts",
      "`edge`",
      "line\n## Injected",
    ],
    omitted: 0,
  });
  const listed = section.split("\n").filter((line) => line.startsWith("- "));
  assertEquals(listed, [
    "- `docs/[x](http://e.test) @team #1 <img>.md`",
    "- ```a`b``c.ts```",
    "- `` `edge` ``",
    "- `line\\u{a}## Injected`",
  ]);
  assertEquals(
    section.split("\n").filter((line) => line.startsWith("## ")).length,
    1,
  );
});

test("a long body is cut so the note still fits", () => {
  const section = mergeConflictSection({ files: ["a.ts"], omitted: 0 });
  const body = withMergeConflictSection("x".repeat(65_536), section);
  assert(body.length <= 65_536, String(body.length));
  assert(body.endsWith(`${section}\n`));
});
