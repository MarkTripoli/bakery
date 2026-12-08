import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { makeTempFile } from "../helpers/temp.ts";

const repository = fileURLToPath(new URL("../../", import.meta.url));

test("temp paths are removed when the test process exits, and files are owner only", async () => {
  const out = await makeTempFile({ prefix: "temp-helper-seen-" });
  await promisify(execFile)("node", [
    "scripts/node-test/run.mjs",
    "tests/unit/fixtures/temp-helper.fixture.ts",
  ], {
    cwd: repository,
    env: { ...process.env, BAKERY_FIXTURE_OUT: out },
  });
  const seen = JSON.parse(await readFile(out, "utf8")) as {
    paths: string[];
    fileModes: number[];
  };
  assertEquals(seen.paths.length, 4);
  assert(seen.paths[2].startsWith(`${seen.paths[1]}/`));
  assert(seen.paths[2].endsWith(".zip"));
  assertEquals(seen.fileModes, [0o600, 0o600]);
  assertEquals(seen.paths.filter(existsSync), []);
});
