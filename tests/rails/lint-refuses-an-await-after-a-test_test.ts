import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { assertEquals, assertStringIncludes } from "../helpers/assert.ts";

function lint(lines: readonly string[]) {
  return spawnSync(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "packages/lint/node_modules/eslint/bin/eslint.js",
    "--config",
    "packages/lint/eslint.config.mjs",
    "--stdin",
    "--stdin-filename",
    "tests/unit/probe_test.ts",
  ], {
    input: ['import { test } from "node:test";', ...lines, ""].join("\n"),
    encoding: "utf8",
  });
}

test("lint refuses a module-level await that follows a test", () => {
  for (
    const registration of [
      'test("first", () => {});',
      'test.only("first", () => {});',
      '["first"].forEach((name) => test(name, () => {}));',
      'for (const name of ["first"]) test(name, () => {});',
    ]
  ) {
    const late = lint([
      registration,
      "await Promise.resolve();",
      'test("second", () => {});',
    ]);
    assertEquals(late.status, 1, late.stdout);
    assertStringIncludes(late.stdout, "node-tests/no-await-after-test");
  }
  const early = lint([
    "await Promise.resolve();",
    'test("only", async () => {',
    "  await Promise.resolve();",
    "});",
  ]);
  assertEquals(early.status, 0, early.stdout);
});
