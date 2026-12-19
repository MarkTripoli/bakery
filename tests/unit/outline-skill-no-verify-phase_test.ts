import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { assert } from "../helpers/assert.ts";

test("the outline skill forbids phases that only verify", async () => {
  const text = await readFile(
    new URL(
      "../../apps/server/src/modules/catalog/bundled-skills/bakery-outline-the-change/SKILL.md",
      import.meta.url,
    ),
    "utf8",
  );
  const flat = text.replace(/\s+/g, " ");
  assert(flat.includes("Every phase must change at least one file."));
  assert(
    flat.includes("Never write a phase that only verifies, runs checks"),
  );
});
