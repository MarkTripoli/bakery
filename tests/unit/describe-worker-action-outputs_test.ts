import { assert, assertEquals } from "@std/assert";

function descriptionsIn(node: unknown, found: string[] = []): string[] {
  if (typeof node !== "object" || node === null) return found;
  for (const [key, value] of Object.entries(node)) {
    if (key === "description" && typeof value === "string") found.push(value);
    else descriptionsIn(value, found);
  }
  return found;
}

const generated = descriptionsIn(JSON.parse(
  await Deno.readTextFile(
    new URL(
      "../../packages/contracts/generated/contracts.json",
      import.meta.url,
    ),
  ),
));

Deno.test("no generated description says the same sentence twice in a row", () => {
  assertEquals(
    generated.filter((text) => /^(.{20,}?\.) \1/.test(text)),
    [],
  );
});

Deno.test("an optional action output keeps its meaning before the omission note", () => {
  assert(
    generated.some((text) =>
      text.startsWith("Version of Claude Code that ran the session") &&
      text.endsWith("output may be omitted by adapters that do not expose it.")
    ),
  );
});
