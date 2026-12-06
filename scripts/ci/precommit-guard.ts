import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { findSuppressionViolations } from "./check-suppressions.ts";
import { runCommand } from "./run-command.ts";

const CODE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);

function isCodePath(path: string): boolean {
  const match = /\.([A-Za-z0-9]+)$/.exec(path);
  return match !== null && CODE_EXTENSIONS.has(`.${match[1].toLowerCase()}`);
}

async function stagedCodeFiles(): Promise<string[]> {
  const output = await runCommand("git", [
    "diff",
    "--cached",
    "--name-only",
    "--diff-filter=ACM",
    "-z",
  ]);
  if (output.code !== 0) {
    const message = new TextDecoder().decode(output.stderr).trim();
    console.error(`[bakery] could not list staged files: ${message}`);
    process.exit(1);
  }
  return new TextDecoder()
    .decode(output.stdout)
    .split("\0")
    .filter(Boolean)
    .filter(isCodePath)
    .filter((path) => {
      try {
        return statSync(path).isFile();
      } catch {
        return false;
      }
    });
}

function normalise(path: string): string {
  return path.replace(/^(\.\/)+/, "");
}

/** True when `path` falls under an exclude entry. An entry ending in
 *  `/` matches that directory and everything below it; any other entry
 *  matches the exact path or a directory of that name. Entries are literal:
 *  `*` is not expanded. */
export function isExcluded(path: string, excludes: Iterable<string>): boolean {
  const target = normalise(path);
  for (const raw of excludes) {
    const entry = normalise(raw);
    if (entry === "") continue;
    const directory = entry.endsWith("/") ? entry : `${entry}/`;
    if (target === entry || target.startsWith(directory)) return true;
  }
  return false;
}

async function run(command: string, args: string[]): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "inherit", "inherit"],
    });
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });
}

async function main(): Promise<void> {
  const files = await stagedCodeFiles();
  if (files.length === 0) return;

  const fmtCode = await run("node_modules/.bin/dprint", [
    "check",
    "--allow-no-files",
    ...files,
  ]);
  if (fmtCode !== 0) {
    console.error(
      "[bakery] dprint check failed. Run `pnpm fmt` on these files, then re-stage.",
    );
    process.exit(1);
  }

  const lintCode = await run(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "packages/lint/node_modules/eslint/bin/eslint.js",
    "--quiet",
    "--no-warn-ignored",
    "--config",
    "packages/lint/eslint.config.mjs",
    ...files,
  ]);
  if (lintCode !== 0) {
    console.error(
      "[bakery] eslint failed. Fix the issues before committing.",
    );
    process.exit(1);
  }

  const violations = [];
  for (const file of files) {
    const text = await readFile(file, "utf8");
    violations.push(...findSuppressionViolations(file, text));
  }
  if (violations.length > 0) {
    console.error("[bakery] suppression guard failed:");
    for (const violation of violations) {
      console.error(
        `  ${violation.path}:${violation.line}: ${violation.reason}`,
      );
      console.error(`    ${violation.text}`);
    }
    console.error(
      'See docs/engineering-rules.md "Local validation contract" for the allowed forms.',
    );
    process.exit(1);
  }
}

if (import.meta.main) {
  await main();
}
