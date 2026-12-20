import {
  dprintCheckIndex,
  FORMAT_SCRIPT_CHECK,
  isFormatCheck,
  isPrettier,
  PACKAGE_MANAGERS,
} from "./harness-common.ts";
import { plainCheckOutput } from "./repair-check-output.ts";

const LIST_FLAG = "--list-different";
const NOISE_LINE =
  /^\s*(?:compiling\b|downloading\b|\[[^\]]*\]|>\s|warning\b|error\b)/i;
const MAX_LISTED_FILES = 200;

export function formatListArgv(
  checkId: string,
  argv: readonly string[],
): readonly string[] | undefined {
  if (!isFormatCheck({ checkId }) || argv.includes(LIST_FLAG)) {
    return undefined;
  }
  if (dprintCheckIndex(argv) >= 0) return [...argv, LIST_FLAG];
  if (isPrettier(argv) && argv.includes("--check")) {
    return argv.map((argument) =>
      argument === "--check" ? LIST_FLAG : argument
    );
  }
  if (
    PACKAGE_MANAGERS.has(argv[0] ?? "") &&
    argv.some((argument) => FORMAT_SCRIPT_CHECK.test(argument))
  ) {
    return [...argv, LIST_FLAG];
  }
  return undefined;
}

export function listedFormatFiles(stdout: string): readonly string[] {
  const files: string[] = [];
  for (const line of plainCheckOutput(stdout).split("\n")) {
    const path = line.trim();
    if (path === "" || NOISE_LINE.test(path) || /\s{2,}/.test(path)) continue;
    if (!files.includes(path)) files.push(path);
  }
  return files.slice(0, MAX_LISTED_FILES);
}

export function formatFilesReport(files: readonly string[]): string {
  if (files.length === 0) return "";
  return `\n[bakery] Files that need formatting (${files.length}):\n${
    files.join("\n")
  }\n`;
}
