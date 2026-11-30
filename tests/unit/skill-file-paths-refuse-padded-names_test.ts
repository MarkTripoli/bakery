import { assertEquals, assertThrows } from "@std/assert";
import { normalizeSkillFilePath } from "../../apps/server/src/modules/catalog/validation.ts";

Deno.test("a skill file name padded with spaces is refused", () => {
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

Deno.test("an inner space in a skill file name is kept", () => {
  assertEquals(
    normalizeSkillFilePath("my notes/read me.txt"),
    "my notes/read me.txt",
  );
});
