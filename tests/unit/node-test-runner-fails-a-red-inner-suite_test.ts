import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const runner = new URL("../../scripts/node-test/run.mjs", import.meta.url)
  .pathname;

const INNER_SUITE = [
  'import { test } from "node:test";',
  'test("inner", () => { throw new Error("planted inner failure"); });',
  "",
].join("\n");

const WRAPPER = [
  'import { test } from "node:test";',
  'import assert from "node:assert";',
  'import { spawnSync } from "node:child_process";',
  'const run = (env) => spawnSync("node", ["--test", "inner.mjs"], { env }).status;',
  'test("inherited environment", () => assert.equal(run(undefined), 0));',
  'test("copied environment", () => assert.equal(run({ ...process.env }), 0));',
  "",
].join("\n");

test("a failing inner node suite fails the test that wraps it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bakery-inner-suite-"));
  try {
    await writeFile(join(dir, "inner.mjs"), INNER_SUITE);
    await writeFile(join(dir, "wrapper_test.mjs"), WRAPPER);
    const result = spawnSync("node", [runner, "wrapper_test.mjs"], {
      cwd: dir,
      encoding: "utf8",
    });
    assertEquals(result.status, 1, result.stdout);
    assert(result.stdout.includes("tests 2 | pass 0 | fail 2"), result.stdout);
  } finally {
    await rm(dir, { recursive: true });
  }
});
