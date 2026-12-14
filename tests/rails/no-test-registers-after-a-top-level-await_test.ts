import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { codeOnly } from "../helpers/code-only.ts";

const SOURCE_FILE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;
const ROOTS = ["tests/", "apps/"];
const REGISTRATION =
  /(?<![\w$.])(?:test|nodeTest|it|describe|suite)(?:\.\w+)*\s*\(/g;
const IDENTIFIER_CHARACTER = /[\w$]/;
const ARROW_BEFORE = /=>\s*$/;

function topLevelAwaitOffsets(code: string): number[] {
  const offsets: number[] = [];
  let depth = 0;
  for (let index = 0; index < code.length; index += 1) {
    const character = code[index]!;
    if ("{([".includes(character)) depth += 1;
    else if ("})]".includes(character)) depth -= 1;
    else if (
      depth === 0 && code.startsWith("await", index) &&
      !IDENTIFIER_CHARACTER.test(code[index - 1] ?? " ") &&
      !IDENTIFIER_CHARACTER.test(code[index + 5] ?? " ") &&
      !ARROW_BEFORE.test(code.slice(Math.max(0, index - 12), index))
    ) offsets.push(index);
  }
  return offsets;
}

export function lateRegistrationLines(source: string): number[] {
  const code = codeOnly(source);
  const registrations = [...code.matchAll(REGISTRATION)].map((match) =>
    match.index
  );
  return topLevelAwaitOffsets(code)
    .filter((offset) =>
      registrations.some((at) => at < offset) &&
      registrations.some((at) => at > offset)
    )
    .map((offset) => code.slice(0, offset).split("\n").length);
}

function trackedTestSources(): string[] {
  return execFileSync("git", ["ls-files", "-z", ...ROOTS], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).split("\0").filter((path) => SOURCE_FILE.test(path));
}

test("no test file registers a test after a top-level await that follows another", () => {
  const late = trackedTestSources().flatMap((path) => {
    const source = readFileSync(path, "utf8");
    return source.includes("node:test")
      ? lateRegistrationLines(source).map((line) => `${path}:${line}`)
      : [];
  });
  assertEquals(late, []);
});

test("an await between two registrations is found, however the test is spelled", () => {
  assertEquals(
    lateRegistrationLines(
      'test("a", () => {});\nawait setup();\ntest("b", () => {});',
    ),
    [2],
  );
  assertEquals(
    lateRegistrationLines(
      'it("a", () => {});\nconst x = await load();\ndescribe("b", () => {});',
    ),
    [2],
  );
  const skipWord = "sk" + "ip";
  assertEquals(
    lateRegistrationLines(
      `nodeTest.${skipWord}("a", () => {});\nfor await (const x of xs) {}\nnodeTest("b", () => {});`,
    ),
    [2],
  );
});

test("an await before every registration, after every one, or inside a function is fine", () => {
  for (
    const source of [
      'const x = await load();\ntest("a", () => {});\ntest("b", () => {});',
      'test("a", () => {});\ntest("b", () => {});\nawait cleanup();',
      'test("a", async () => { await run(); });\ntest("b", () => {});',
      'test("a", () => {});\nconst read = async () =>\n  await load();\ntest("b", () => {});',
      'test("a", () => {});\nasync function load() { await x; }\ntest("b", () => {});',
      'test("a", () => {});\nconst awaiting = 1;\ntest("b", () => {});',
      'test("a", () => {});\n// await later\ntest("b", () => {});',
      'test("a", () => {});\nconst a = "await";\ntest("b", () => {});',
    ]
  ) assertEquals(lateRegistrationLines(source), [], source);
});

test("the tree has test files for the rail to read", () => {
  const paths = trackedTestSources();
  assertEquals(paths.some((path) => path.startsWith("tests/unit/")), true);
  assertEquals(paths.some((path) => path.startsWith("apps/")), true);
});
