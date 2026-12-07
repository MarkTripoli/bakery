import { assertEquals } from "@std/assert";
import { rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";

const GC_PROBE = [
  'import { test } from "node:test";',
  'import assert from "node:assert";',
  'test("gc", () => assert.equal(typeof globalThis.gc, "function"));',
  "",
].join("\n");

function runProbe(dir: string, extra: readonly string[]) {
  const runner = new URL("../../scripts/node-test/run.mjs", import.meta.url)
    .pathname;
  return spawnSync("node", [runner, ...extra, "*_test.mjs"], {
    cwd: dir,
    encoding: "utf8",
  });
}

Deno.test("the runner gives each file a collector only when asked to expose it", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await writeFile(`${dir}/gc_test.mjs`, GC_PROBE);
    assertEquals(runProbe(dir, ["--expose-gc"]).status, 0);
    assertEquals(runProbe(dir, []).status, 1);
  } finally {
    await rm(dir, { recursive: true });
  }
});
