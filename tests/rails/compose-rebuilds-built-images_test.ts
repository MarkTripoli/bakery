import { assert, assertEquals } from "@std/assert";

function serviceBlocks(compose: string): Map<string, string> {
  const services = compose.split(/^services:\n/m)[1]?.split(/^\S/m)[0] ?? "";
  const blocks = new Map<string, string>();
  for (const block of services.split(/^(?= {2}[a-z][a-z0-9-]*:\n)/m)) {
    const name = /^ {2}([a-z][a-z0-9-]*):\n/.exec(block)?.[1];
    if (name !== undefined) blocks.set(name, block);
  }
  return blocks;
}

Deno.test("compose rebuilds every image it builds instead of reusing a stale tag", async () => {
  const blocks = serviceBlocks(await Deno.readTextFile("infra/compose.yaml"));
  const built = [...blocks].filter(([, block]) => /^ {4}build:$/m.test(block));
  assert(built.some(([name]) => name === "server"));
  const unpinned = built
    .filter(([, block]) => !/^ {4}pull_policy: build$/m.test(block))
    .map(([name]) => name);
  assertEquals(unpinned, []);
});
