import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { readFile } from "node:fs/promises";

function descriptionsIn(node: unknown, found: string[] = []): string[] {
  if (typeof node !== "object" || node === null) return found;
  for (const [key, value] of Object.entries(node)) {
    if (key === "description" && typeof value === "string") found.push(value);
    else descriptionsIn(value, found);
  }
  return found;
}

const generated = descriptionsIn(JSON.parse(
  await readFile(
    new URL(
      "../../packages/contracts/generated/contracts.json",
      import.meta.url,
    ),
    "utf8",
  ),
));

test("no generated description says the same sentence twice in a row", () => {
  assertEquals(
    generated.filter((text) => /^(.{20,}?\.) \1/.test(text)),
    [],
  );
});

test("an optional action output keeps its meaning before the omission note", () => {
  assert(
    generated.some((text) =>
      text.startsWith("Version of Claude Code that ran the session") &&
      text.endsWith("output may be omitted by adapters that do not expose it.")
    ),
  );
});
