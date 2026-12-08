import { assert, assertEquals } from "../helpers/assert.ts";
import { writeFile, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../helpers/temp.ts";
import { test } from "node:test";

test("a skipped test in a passing file is printed with its name and file", async () => {
  const dir = await makeTempDir();
  try {
    await writeFile(
      `${dir}/skips_test.mjs`,
      [
        'import { test } from "node:test";',
        'test("passes", () => {});',
        'test("not run, HOST_LACKS_THING (the probe said no)", { skip: true }, () => {});',
        "",
      ].join("\n"),
    );
    const runner = new URL("../../scripts/node-test/run.mjs", import.meta.url)
      .pathname;
    const result = spawnSync("node", [runner, "*_test.mjs"], {
      cwd: dir,
      encoding: "utf8",
    });
    const text = result.stdout;
    assertEquals(result.status, 0, text);
    assert(
      /skipped in skips_test\.mjs: .*not run, HOST_LACKS_THING \(the probe said no\).*# SKIP/
        .test(text),
      text,
    );
    assert(text.includes("skipped 1"), text);
  } finally {
    await rm(dir, { recursive: true });
  }
});
