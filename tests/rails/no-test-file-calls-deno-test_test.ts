import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";

const SOURCE_FILE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;
const ROOTS = ["tests/", "apps/"];
const SHIM_PROBE_FIXTURES = [
  "tests/unit/fixtures/late-registration.fixture.ts",
];
const REGEX_PRECEDERS = new Set("(,=:[!&|?{};+-*%<>~^");
const REGEX_AFTER_WORD =
  /(?:^|[^\w$.])(?:return|typeof|case|of|in|void|delete|throw|yield|await|else|do)\s*$/;
const DENO_TEST = /\bDeno\s*\??\.\s*test\b/g;

function blanked(text: string): string {
  return text.replace(/[^\n]/g, " ");
}

export function codeOnly(source: string): string {
  const out: string[] = [];
  const resumeAt: number[] = [];
  let braces = 0;
  let inTemplate = false;
  let previous = "";
  let index = 0;
  const emit = (text: string) => out.push(text);
  while (index < source.length) {
    const character = source[index]!;
    const next = source[index + 1];
    if (inTemplate) {
      if (character === "\\") {
        emit(blanked(source.slice(index, index + 2)));
        index += 2;
      } else if (character === "`") {
        emit(" ");
        inTemplate = false;
        previous = '"';
        index += 1;
      } else if (character === "$" && next === "{") {
        emit("  ");
        resumeAt.push(braces);
        inTemplate = false;
        previous = "{";
        index += 2;
      } else {
        emit(blanked(character));
        index += 1;
      }
      continue;
    }
    if (character === "/" && next === "/") {
      const end = source.indexOf("\n", index);
      const stop = end === -1 ? source.length : end;
      emit(blanked(source.slice(index, stop)));
      index = stop;
      continue;
    }
    if (character === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      const stop = end === -1 ? source.length : end + 2;
      emit(blanked(source.slice(index, stop)));
      index = stop;
      continue;
    }
    if (character === '"' || character === "'") {
      let stop = index + 1;
      while (
        stop < source.length && source[stop] !== character &&
        source[stop] !== "\n"
      ) stop += source[stop] === "\\" ? 2 : 1;
      emit(blanked(source.slice(index, stop + 1)));
      index = stop + 1;
      previous = '"';
      continue;
    }
    if (character === "`") {
      emit(" ");
      inTemplate = true;
      index += 1;
      continue;
    }
    if (character === "/") {
      const tail = out.slice(-24).join("");
      const startsRegex = previous === "" || REGEX_PRECEDERS.has(previous) ||
        REGEX_AFTER_WORD.test(tail);
      if (startsRegex) {
        let stop = index + 1;
        let inClass = false;
        while (stop < source.length && source[stop] !== "\n") {
          const current = source[stop];
          if (current === "\\") stop += 1;
          else if (current === "[") inClass = true;
          else if (current === "]") inClass = false;
          else if (current === "/" && !inClass) break;
          stop += 1;
        }
        if (source[stop] === "/") {
          emit(blanked(source.slice(index, stop + 1)));
          index = stop + 1;
          previous = '"';
          continue;
        }
      }
    }
    if (character === "{") braces += 1;
    if (character === "}") {
      if (resumeAt.length > 0 && resumeAt.at(-1) === braces) {
        resumeAt.pop();
        inTemplate = true;
        emit(" ");
        index += 1;
        continue;
      }
      braces -= 1;
    }
    emit(character);
    if (!/\s/.test(character)) previous = character;
    index += 1;
  }
  return out.join("");
}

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
  }).split("\0").filter((path) =>
    SOURCE_FILE.test(path) && !SHIM_PROBE_FIXTURES.includes(path)
  );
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
  assertEquals(denoTestCallLines("Deno.test.ignore('x', () => {});"), [1]);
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
