import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { assert, assertEquals } from "../helpers/assert.ts";

function serviceBlocks(compose: string): Map<string, string> {
  const services = compose.split(/^services:\n/m)[1]?.split(/^\S/m)[0] ?? "";
  const blocks = new Map<string, string>();
  for (const block of services.split(/^(?= {2}[a-z][a-z0-9-]*:\n)/m)) {
    const name = /^ {2}([a-z][a-z0-9-]*):\n/.exec(block)?.[1];
    if (name !== undefined) blocks.set(name, block);
  }
  return blocks;
}

test("compose rebuilds every image it builds instead of reusing a stale tag", async () => {
  const blocks = serviceBlocks(await readFile("infra/compose.yaml", "utf8"));
  const built = [...blocks].filter(([, block]) => /^ {4}build:$/m.test(block));
  assert(built.some(([name]) => name === "server"));
  const unpinned = built
    .filter(([, block]) => !/^ {4}pull_policy: build$/m.test(block))
    .map(([name]) => name);
  assertEquals(unpinned, []);
});

test("the AppArmor overlay confines only the server with the repo profile that allows user namespaces", async () => {
  const overlay = await readFile("infra/compose.apparmor.yaml", "utf8");
  const profile = await readFile(
    "infra/exec-boundary/apparmor/bakery-server",
    "utf8",
  );
  assertEquals([...serviceBlocks(overlay).keys()], ["server"]);
  assert(overlay.includes("- apparmor=bakery-server"));
  assert(profile.includes("profile bakery-server "));
  assert(/^\s*userns,$/m.test(profile));
  assert(!profile.includes("unconfined)"));
});
