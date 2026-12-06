import { assert, assertEquals } from "@std/assert";

const runner = new URL("../../scripts/node-test/run.mjs", import.meta.url)
  .pathname;

async function withRedThenGreen(
  body: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.writeTextFile(
      `${dir}/a_test.mjs`,
      'import { test } from "node:test";\ntest("fails", () => { throw new Error("red"); });\n',
    );
    await Deno.writeTextFile(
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
    await Deno.remove(dir, { recursive: true });
  }
}

async function runIn(dir: string, args: string[]) {
  const result = await new Deno.Command("node", {
    args: [runner, "--concurrency=1", ...args, "*_test.mjs"],
    cwd: dir,
    stdout: "piped",
    stderr: "piped",
  }).output();
  return { code: result.code, text: new TextDecoder().decode(result.stdout) };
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
