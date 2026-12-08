import { assert, assertEquals } from "../helpers/assert.ts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { text } from "node:stream/consumers";
import { writeFile, rm } from "node:fs/promises";
import { makeTempDir } from "../helpers/temp.ts";
import { test } from "node:test";

const runner = new URL("../../scripts/node-test/run.mjs", import.meta.url)
  .pathname;

async function runIn(dir: string, args: string[]) {
  const child = spawn("node", [runner, ...args, "*_test.mjs"], {
    cwd: dir,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const [[code], output] = await Promise.all([
    once(child, "exit"),
    text(child.stdout),
  ]);
  return { code, text: output };
}

async function withTwoFiles(
  body: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = await makeTempDir();
  try {
    for (const name of ["a_test.mjs", "b_test.mjs"]) {
      await writeFile(
        `${dir}/${name}`,
        'import { test } from "node:test";\ntest("passes", () => {});\n',
      );
    }
    await body(dir);
  } finally {
    await rm(dir, { recursive: true });
  }
}

test("a stop file present before a file starts leaves every file unstarted and fails the run", async () => {
  await withTwoFiles(async (dir) => {
    await writeFile(`${dir}/stop`, "");
    const { code, text } = await runIn(dir, [
      `--stop-file=${dir}/stop`,
      "--concurrency=1",
    ]);
    assertEquals(code, 1, text);
    assert(text.includes("not started: a_test.mjs"), text);
    assert(text.includes("not started: b_test.mjs"), text);
    assert(text.includes("files 2 | tests 0"), text);
  });
});

test("progress prints one line per finished file and a run without a stop file passes", async () => {
  await withTwoFiles(async (dir) => {
    const { code, text } = await runIn(dir, [
      `--stop-file=${dir}/stop`,
      "--progress",
      "--concurrency=1",
    ]);
    assertEquals(code, 0, text);
    assert(text.includes("done a_test.mjs exit 0"), text);
    assert(text.includes("done b_test.mjs exit 0"), text);
    assert(!text.includes("not started"), text);
  });
});
