import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { DraftFile } from "../../apps/web/src/pages/library/skill-draft-state.ts";
import {
  skippedLines,
  sortPicked,
} from "../../apps/web/src/pages/library/upload-skipped.ts";
import en from "../../packages/i18n/locales/en.json" with { type: "json" };

const file = (path: string): DraftFile => ({
  id: path,
  path,
  mediaType: "text/markdown",
  isExecutable: false,
  sizeBytes: 1,
  sha256: "0".repeat(64),
});
const translate = (
  key: string,
  values: Record<string, string | number> = {},
) =>
  Object.entries(values).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    (en as Record<string, string>)[key],
  );

test("a picked file the skill already has, or picked twice, is skipped as already there", () => {
  const sorted = sortPicked([file("SKILL.md")], [
    "skill.md",
    "a.md",
    "A.md",
  ]);
  assertEquals(sorted.add, [1]);
  assertEquals(sorted.skipped, [{
    reason: "taken",
    names: ["skill.md", "A.md"],
  }]);
});

test("files added earlier in the same pick count toward the 256 limit", () => {
  const held = Array.from({ length: 255 }, (_, index) => file(`f${index}.md`));
  const sorted = sortPicked(held, ["one.md", "two.md", "three.md"]);
  assertEquals(sorted.add, [0]);
  assertEquals(sorted.skipped, [{
    reason: "full",
    names: ["two.md", "three.md"],
  }]);
});

test("a name with a backslash or one that is too long gets its own reason", () => {
  const sorted = sortPicked([], ["a\\b.md", "x".repeat(501), "ok.md"]);
  assertEquals(sorted.add, [2]);
  assertEquals(sorted.skipped.map(({ reason }) => reason), [
    "invalid",
    "tooLong",
  ]);
});

test("one reason is one line; several reasons start with how many files were not added", () => {
  const one = sortPicked([file("a.md")], ["a.md"]).skipped;
  assertEquals(skippedLines(one, translate), [
    "Already in this skill: a.md. Rename the file on your computer, or remove the one here first.",
  ]);
  const several = sortPicked([file("a.md")], ["a.md", "b\\c.md"]).skipped;
  const lines = skippedLines(several, translate);
  assertEquals(lines[0], "2 files were not added.");
  assertEquals(lines.length, 3);
});

test("a line names three files, then how many more", () => {
  const held = ["a", "b", "c", "d", "e"].map((name) => file(`${name}.md`));
  const lines = skippedLines(
    sortPicked(held, ["a.md", "b.md", "c.md", "d.md", "e.md"]).skipped,
    translate,
  );
  assertEquals(lines, [
    "Already in this skill: a.md, b.md, c.md and 2 more. Rename the file on your computer, or remove the one here first.",
  ]);
});
