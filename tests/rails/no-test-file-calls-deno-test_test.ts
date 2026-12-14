import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { codeOnly } from "../helpers/code-only.ts";

const SOURCE_FILE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;
const ROOTS = ["tests/", "apps/"];
const DENO_TEST = /\bDeno\s*\??\.\s*test\b/g;

export function denoTestCallLines(source: string): number[] {
  const code = codeOnly(source);
  return [...code.matchAll(DENO_TEST)].map((match) =>
    code.slice(0, match.index).split("\n").length
  );
}

function trackedSources(): string[] {
  return execFileSync("git", ["ls-files", "-z", ...ROOTS], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).split("\0").filter((path) => SOURCE_FILE.test(path));
}

test("no test file under tests or apps calls Deno.test", () => {
  const calling = trackedSources().flatMap((path) =>
    denoTestCallLines(readFileSync(path, "utf8")).map((line) =>
      `${path}:${line}`
    )
  );
  assertEquals(calling, []);
});

test("a call, an options call, an alias and an optional chain are all found", () => {
  assertEquals(denoTestCallLines('Deno.test("x", () => {});'), [1]);
  assertEquals(denoTestCallLines("\n\nDeno.test({ name: 'x', fn() {} });"), [
    3,
  ]);
  assertEquals(denoTestCallLines("const t = Deno.test;"), [1]);
  const ignoreWord = "ign" + "ore";
  assertEquals(denoTestCallLines(`Deno.test.${ignoreWord}('x', () => {});`), [
    1,
  ]);
  assertEquals(denoTestCallLines("Deno\n  .test('x', () => {});"), [1]);
  assertEquals(denoTestCallLines("globalThis.Deno?.test('x', fn);"), [1]);
  assertEquals(denoTestCallLines("`${Deno.test('x', fn)}`;"), [1]);
});

test("the same words in a string, a comment, a template or a regex are not a call", () => {
  for (
    const source of [
      "const a = \"Deno.test('x')\";",
      "const a = 'Deno.test';",
      "// Deno.test('x', fn)",
      "/* Deno.test('x', fn) */",
      "const a = `Deno.test('x', fn)`;",
      "const a = `${1} Deno.test ${2}`;",
      "const a = /Deno\\.test/.test(source);",
      "const a = /\"/.test(source); const b = 'Deno.test';",
      "const a = x / 2; const b = 'Deno.test'; // Deno.test",
      "const a = Deno.testing;",
      "const a = Denotest;",
    ]
  ) assertEquals(denoTestCallLines(source), [], source);
});

test("code after a literal that holds quotes is still read as code", () => {
  assertEquals(
    denoTestCallLines('const a = "it\'s";\nDeno.test("x", () => {});'),
    [2],
  );
  assertEquals(
    denoTestCallLines(
      "const a = `line ${nested({ a: `inner` })} end`;\nDeno.test('x', fn);",
    ),
    [2],
  );
});

test("the tree has test files for the rail to read", () => {
  const paths = trackedSources();
  assertEquals(paths.some((path) => path.startsWith("tests/unit/")), true);
  assertEquals(paths.some((path) => path.startsWith("apps/")), true);
});
