import { test } from "node:test";
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "../helpers/assert.ts";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const O_NONBLOCK = 0o4000;
const repository = fileURLToPath(new URL("../../", import.meta.url));

test("a test process runs without the compilers that can deadlock its exit", () => {
  for (const flag of ["--no-maglev", "--no-concurrent-sparkplug"]) {
    assert(process.execArgv.includes(flag), process.execArgv.join(" "));
  }
});

test("a test declared after a top-level await still runs", async () => {
  const { stdout } = await promisify(execFile)("node", [
    "scripts/node-test/run.mjs",
    "tests/unit/fixtures/late-registration.fixture.ts",
  ], { cwd: repository });
  assertStringIncludes(stdout, "tests 3 | pass 2 | fail 0 | skipped 1");
});

test("a test process reports on a blocking stdout, so a forced exit drops no result", () => {
  const info = readFileSync("/proc/self/fdinfo/1", "utf8");
  const flags = parseInt(/^flags:\s+([0-7]+)$/m.exec(info)?.[1] ?? "", 8);
  assertEquals(flags & O_NONBLOCK, 0, info);
});
