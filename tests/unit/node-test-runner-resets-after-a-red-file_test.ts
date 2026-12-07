import { assert, assertEquals } from "@std/assert";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { text } from "node:stream/consumers";
import { writeFile, rm } from "node:fs/promises";

const runner = new URL("../../scripts/node-test/run.mjs", import.meta.url)
  .pathname;

async function withRedThenGreen(
  body: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = await Deno.makeTempDir();
  try {
    await writeFile(
      `${dir}/a_test.mjs`,
      'import { test } from "node:test";\ntest("fails", () => { throw new Error("red"); });\n',
    );
    await writeFile(
      `${dir}/b_test.mjs`,
      [
        'import { test } from "node:test";',
        'import { existsSync } from "node:fs";',
        'import assert from "node:assert";',
        `test("starts after the reset", () => assert(existsSync("${dir}/reset-marker")));`,
        "",
      ].join("\n"),
    );
    await body(dir);
  } finally {
    await rm(dir, { recursive: true });
  }
}

async function runIn(dir: string, args: string[]) {
  const child = spawn("node", [
    runner,
    "--concurrency=1",
    ...args,
    "*_test.mjs",
  ], {
    cwd: dir,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const [[code], output] = await Promise.all([
    once(child, "exit"),
    text(child.stdout),
  ]);
  return { code, text: output };
}

Deno.test("the reset command runs after a red file and before the next file starts", async () => {
  await withRedThenGreen(async (dir) => {
    const { text } = await runIn(dir, [
      `--after-red=touch ${dir}/reset-marker`,
    ]);
    assert(text.includes("reset after a_test.mjs exit 0"), text);
    assert(text.includes("failed file: a_test.mjs"), text);
    assert(!text.includes("failed file: b_test.mjs"), text);
  });
});

Deno.test("without a reset command the next file does not see the marker", async () => {
  await withRedThenGreen(async (dir) => {
    const { text } = await runIn(dir, []);
    assert(text.includes("failed file: b_test.mjs"), text);
  });
});

Deno.test("a failing reset command fails the run after a red file", async () => {
  await withRedThenGreen(async (dir) => {
    const { code, text } = await runIn(dir, ["--after-red=exit 3"]);
    assertEquals(code, 1, text);
    assert(text.includes("reset after a_test.mjs exit 3"), text);
  });
});
