import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("the runner gives each file a collector only when asked to expose it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gc-probe-"));
  try {
    await writeFile(join(dir, "gc_test.mjs"), GC_PROBE);
    assert.equal(runProbe(dir, ["--expose-gc"]).status, 0);
    assert.equal(runProbe(dir, []).status, 1);
  } finally {
    await rm(dir, { recursive: true });
  }
});
