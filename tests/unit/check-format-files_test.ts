import { assertEquals } from "../helpers/assert.ts";
import {
  formatFilesReport,
  formatListArgv,
  listedFormatFiles,
} from "../../apps/worker/src/check-format-files.ts";
import { test } from "node:test";

test("the list command asks the formatter for the files it would change", () => {
  assertEquals(formatListArgv("format", ["dprint", "check"]), [
    "dprint",
    "check",
    "--list-different",
  ]);
  assertEquals(formatListArgv("fmt", ["npx", "prettier", "--check", "."]), [
    "npx",
    "prettier",
    "--list-different",
    ".",
  ]);
  assertEquals(formatListArgv("format", ["pnpm", "fmt:check"]), [
    "pnpm",
    "fmt:check",
    "--list-different",
  ]);
});

test("only a format check with a known formatter gets a list command", () => {
  assertEquals(formatListArgv("lint", ["dprint", "check"]), undefined);
  assertEquals(formatListArgv("format", ["make", "fmt:check"]), undefined);
  assertEquals(
    formatListArgv("format", ["dprint", "check", "--list-different"]),
    undefined,
  );
});

test("the listed files drop plugin compile lines and repeats", () => {
  const stdout = [
    "Compiling https://plugins.dprint.dev/typescript-0.96.1.wasm",
    "Compiling https://plugins.dprint.dev/json-0.22.1.wasm",
    "apps/worker/src/a.ts",
    "\u001b[1mpackages/b.json\u001b[0m",
    "apps/worker/src/a.ts",
    "[error] Cannot use --check and --list-different together.",
    "",
  ].join("\n");
  assertEquals(listedFormatFiles(stdout), [
    "apps/worker/src/a.ts",
    "packages/b.json",
  ]);
});

test("the report names every file and is empty when there are none", () => {
  const report = formatFilesReport(["a.ts", "b.ts"]);
  assertEquals(
    report.includes("Files that need formatting (2):\na.ts\nb.ts"),
    true,
  );
  assertEquals(formatFilesReport([]), "");
});
