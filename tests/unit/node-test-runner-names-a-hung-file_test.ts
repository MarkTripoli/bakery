import { assert, assertEquals } from "@std/assert";

Deno.test("a test file whose process never exits is reported by name and the run fails", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.writeTextFile(
      `${dir}/stalls_test.mjs`,
      [
        'import { test } from "node:test";',
        'test("passes", () => {});',
        'process.on("exit", () => {',
        "  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);",
        "});",
        "",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/fine_test.mjs`,
      'import { test } from "node:test";\ntest("passes", () => {});\n',
    );
    const runner = new URL("../../scripts/node-test/run.mjs", import.meta.url)
      .pathname;
    const result = await new Deno.Command("node", {
      args: [
        runner,
        "--idle-ms=2000",
        "--concurrency=2",
        "*_test.mjs",
      ],
      cwd: dir,
      stdout: "piped",
      stderr: "piped",
    }).output();
    const text = new TextDecoder().decode(result.stdout);
    assertEquals(result.code, 1, text);
    assert(text.includes("hung file: stalls_test.mjs"), text);
    assert(
      text.includes(
        "stalls_test.mjs did not exit: printed nothing for 2000 ms",
      ),
      text,
    );
    assert(!text.includes("hung file: fine_test.mjs"), text);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
