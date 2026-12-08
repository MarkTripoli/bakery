import { assert, assertEquals } from "../helpers/assert.ts";
import { writeFile, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../helpers/temp.ts";
import { test } from "node:test";

test("a test file whose process never exits is reported by name and the run fails", async () => {
  const dir = await makeTempDir();
  try {
    await writeFile(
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
    await writeFile(
      `${dir}/fine_test.mjs`,
      'import { test } from "node:test";\ntest("passes", () => {});\n',
    );
    const runner = new URL("../../scripts/node-test/run.mjs", import.meta.url)
      .pathname;
    const result = spawnSync("node", [
      runner,
      "--idle-ms=2000",
      "--concurrency=2",
      "*_test.mjs",
    ], { cwd: dir, encoding: "utf8" });
    const text = result.stdout;
    assertEquals(result.status, 1, text);
    assert(text.includes("hung file: stalls_test.mjs"), text);
    assert(
      text.includes(
        "stalls_test.mjs did not exit: printed nothing for 2000 ms",
      ),
      text,
    );
    assert(!text.includes("hung file: fine_test.mjs"), text);
  } finally {
    await rm(dir, { recursive: true });
  }
});
