import { assert, assertEquals } from "../helpers/assert.ts";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { makeTempFile } from "../helpers/temp.ts";
import { test } from "node:test";

const repository = fileURLToPath(new URL("../../", import.meta.url));

test("the runner gives its test processes one compile cache and removes it", async () => {
  const out = await makeTempFile({ prefix: "bakery-compile-cache-seen-" });
  await promisify(execFile)("node", [
    "scripts/node-test/run.mjs",
    "--compile-cache",
    "tests/unit/fixtures/compile-cache.fixture.ts",
  ], {
    cwd: repository,
    env: {
      ...process.env,
      NODE_COMPILE_CACHE: undefined,
      BAKERY_FIXTURE_OUT: out,
    },
  });
  const cache = await readFile(out, "utf8");
  assert(cache !== "", "the test process had no compile cache");
  assertEquals(existsSync(cache), false, "the runner left its cache behind");
});
