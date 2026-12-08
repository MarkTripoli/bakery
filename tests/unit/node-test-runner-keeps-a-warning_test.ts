import { assert, assertEquals } from "../helpers/assert.ts";
import { rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../helpers/temp.ts";
import { test } from "node:test";

test("a warning from a passing file reaches the log at the start of a line", async () => {
  const dir = await makeTempDir();
  try {
    await writeFile(
      `${dir}/warns_test.mjs`,
      [
        'import { test } from "node:test";',
        'console.log("::warning title=Skipped::why");',
        'test("passes", () => {});',
        "",
      ].join("\n"),
    );
    const runner = new URL("../../scripts/node-test/run.mjs", import.meta.url)
      .pathname;
    const result = spawnSync("node", [runner, "*_test.mjs"], {
      cwd: dir,
      encoding: "utf8",
    });
    assertEquals(result.status, 0, result.stdout);
    assert(
      result.stdout.split("\n").includes("::warning title=Skipped::why"),
      result.stdout,
    );
  } finally {
    await rm(dir, { recursive: true });
  }
});
