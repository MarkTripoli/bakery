import { test } from "node:test";
import { assertEquals, assertThrows } from "../helpers/assert.ts";
import { normalizeSkillFilePath } from "../../apps/server/src/modules/catalog/validation.ts";

test("a skill file name padded with spaces is refused", () => {
  for (
    const padded of [
      "notes.txt ",
      " notes.txt",
      "docs /notes.txt",
      "docs/notes.txt\t",
    ]
  ) {
    assertThrows(
      () => normalizeSkillFilePath(padded),
      Error,
      undefined,
      padded,
    );
  }
});

test("an inner space in a skill file name is kept", () => {
  assertEquals(
    normalizeSkillFilePath("my notes/read me.txt"),
    "my notes/read me.txt",
  );
});
