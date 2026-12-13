import { test } from "node:test";
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "../helpers/assert.ts";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const O_NONBLOCK = 0o4000;
const repository = fileURLToPath(new URL("../../", import.meta.url));
const LATE_REGISTRATION = `import { test } from "node:test";
test("registered before the await", () => {});
await new Promise((resolve) => setTimeout(resolve, 200));
test("registered after the await", () => {});
`;

test("a test process runs without the compilers that can deadlock its exit", () => {
  for (const flag of ["--no-maglev", "--no-concurrent-sparkplug"]) {
    assert(process.execArgv.includes(flag), process.execArgv.join(" "));
  }
});

test("the runner reports only the tests registered before a top-level await", async () => {
  const directory = await mkdtemp(join(tmpdir(), "late-registration-"));
  try {
    await writeFile(join(directory, "late.fixture.mjs"), LATE_REGISTRATION);
    const { stdout } = await promisify(execFile)("node", [
      join(repository, "scripts/node-test/run.mjs"),
      "late.fixture.mjs",
    ], { cwd: directory, env: { ...process.env, BAKERY_ROOT: repository } });
    assertStringIncludes(stdout, "tests 1 | pass 1 | fail 0 | skipped 0");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a test process reports on a blocking stdout, so a forced exit drops no result", () => {
  const info = readFileSync("/proc/self/fdinfo/1", "utf8");
  const flags = parseInt(/^flags:\s+([0-7]+)$/m.exec(info)?.[1] ?? "", 8);
  assertEquals(flags & O_NONBLOCK, 0, info);
});
