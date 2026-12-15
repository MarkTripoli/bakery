import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { assertEquals, assertStringIncludes } from "../helpers/assert.ts";

const LITERAL_TRUE = "true";

function lint(filename: string, lines: readonly string[]) {
  return spawnSync(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "packages/lint/node_modules/eslint/bin/eslint.js",
    "--config",
    "packages/lint/eslint.config.mjs",
    "--stdin",
    "--stdin-filename",
    filename,
  ], {
    input: [...lines, ""].join("\n"),
    encoding: "utf8",
  });
}

test("lint refuses an assert or expect on a literal true in a test and names the file", () => {
  for (
    const [filename, line] of [
      ["tests/unit/probe_test.ts", `assert(${LITERAL_TRUE});`],
      ["tests/security/probe_test.ts", `assert(${LITERAL_TRUE}, "always");`],
      ["apps/web/tests/probe.spec.ts", `expect(${LITERAL_TRUE}).toBe(true);`],
      [
        "packages/ui/tests/probe.test.ts",
        `expect(${LITERAL_TRUE}).toBeTruthy();`,
      ],
    ]
  ) {
    const hollow = lint(filename!, [
      "declare const assert: (value: unknown, message?: string) => void;",
      "declare const expect: (value: unknown) => { toBe(v: unknown): void; toBeTruthy(): void };",
      line!,
    ]);
    assertEquals(hollow.status, 1, hollow.stdout);
    assertStringIncludes(hollow.stdout, filename!);
    assertStringIncludes(hollow.stdout, "can never fail");
  }
  const real = lint("tests/unit/probe_test.ts", [
    "declare const assert: (value: unknown) => void;",
    "declare const ready: boolean;",
    "assert(ready);",
  ]);
  assertEquals(real.status, 0, real.stdout);
});

test("lint refuses a fixed sleep in a web spec and names the file", () => {
  const filename = "apps/web/tests/probe.spec.ts";
  const sleeping = lint(filename, [
    "declare const page: { waitForTimeout(ms: number): Promise<void> };",
    "await page.waitForTimeout(500);",
  ]);
  assertEquals(sleeping.status, 1, sleeping.stdout);
  assertStringIncludes(sleeping.stdout, filename);
  assertStringIncludes(sleeping.stdout, "fixed sleep");
});
