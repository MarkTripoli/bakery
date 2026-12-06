import { assert, assertEquals } from "@std/assert";

const runner = new URL("../../scripts/node-test/run.mjs", import.meta.url)
  .pathname;

async function runIn(dir: string, args: string[]) {
  const result = await new Deno.Command("node", {
    args: [runner, ...args, "*_test.mjs"],
    cwd: dir,
    stdout: "piped",
    stderr: "piped",
  }).output();
  return { code: result.code, text: new TextDecoder().decode(result.stdout) };
}

async function withTwoFiles(
  body: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = await Deno.makeTempDir();
  try {
    for (const name of ["a_test.mjs", "b_test.mjs"]) {
      await Deno.writeTextFile(
        `${dir}/${name}`,
        'import { test } from "node:test";\ntest("passes", () => {});\n',
      );
    }
    await body(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("a stop file present before a file starts leaves every file unstarted and fails the run", async () => {
  await withTwoFiles(async (dir) => {
    await Deno.writeTextFile(`${dir}/stop`, "");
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

Deno.test("progress prints one line per finished file and a run without a stop file passes", async () => {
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
