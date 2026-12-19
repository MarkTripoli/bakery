import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { git } from "./attempt-worktree.ts";
import { pnpmScriptCall } from "./check-script-presence.ts";
import {
  PULL_REQUEST_BASE_UNKNOWN,
  pullRequestDiffRange,
} from "./pull-request-base.ts";

export type ChangedTestLane = {
  readonly prefixes: readonly string[];
  readonly owns: (path: string) => boolean;
};

const TEST_FILE = /(?:_test|\.test|\.spec)\.(?:ts|tsx|mts|js|mjs)$/;

const DIRECTORY_TOKEN =
  /^[A-Za-z0-9_@+][A-Za-z0-9_@+.-]*(?:\/[A-Za-z0-9_@+.-]+)+\/?$/;

const RUNNER_SCRIPT =
  /(?:^|\/)[A-Za-z0-9_.-]*test[A-Za-z0-9_.-]*\.(?:ts|mts|js|mjs)$/;

const SUITE_WORD = /^[A-Za-z][A-Za-z0-9_-]*$/;

export const CHANGED_TEST_FILE_LIMIT = 200;

function lanePrefixes(tokens: readonly string[]): string[] {
  const found = new Set<string>();
  tokens.forEach((token, index) => {
    if (
      DIRECTORY_TOKEN.test(token) && !token.split("/").includes("..") &&
      !/\.[A-Za-z0-9]+$/.test(token.replace(/\/$/, "").split("/").pop()!)
    ) {
      found.add(token.endsWith("/") ? token : `${token}/`);
    }
    const next = tokens[index + 1];
    if (
      RUNNER_SCRIPT.test(token) && next !== undefined && SUITE_WORD.test(next)
    ) {
      found.add(`tests/${next}/`);
    }
  });
  return [...found];
}

async function scriptBody(
  worktree: string,
  script: string,
): Promise<string | undefined> {
  try {
    const parsed = JSON.parse(
      await readFile(resolve(worktree, "package.json"), "utf8"),
    ) as { scripts?: Record<string, unknown> } | null;
    const body = parsed?.scripts?.[script];
    return typeof body === "string" ? body : undefined;
  } catch {
    return undefined;
  }
}

const TEST_CHECK_ID = /(?:^|[-_:.])(?:tests?|specs?)(?:$|[-_:.])/i;

const TEST_SCRIPT_NAME = /^(?:tests?|specs?)(?:$|[-_:.])/i;

const TEST_RUNNER_TOKEN =
  /^(?:vitest|jest|mocha|ava|playwright|bun-test|node:test)$/;

function namesTestRunner(tokens: readonly string[]): boolean {
  return tokens.some((token, index) =>
    TEST_RUNNER_TOKEN.test(token.split("/").pop()!) ||
    RUNNER_SCRIPT.test(token) ||
    (token === "test" && tokens[index - 1]?.split("/").pop() === "deno") ||
    (token === "--test" && tokens[index - 1]?.split("/").pop() === "node")
  );
}

export async function changedTestLane(
  checkId: string,
  argv: readonly string[],
  worktree: string,
): Promise<ChangedTestLane | undefined> {
  const call = pnpmScriptCall(argv);
  const body = call === null
    ? undefined
    : await scriptBody(worktree, call.script);
  const tokens = [
    ...argv,
    ...(body === undefined ? [] : body.split(/\s+/)),
  ];
  const testScript = call !== null && TEST_SCRIPT_NAME.test(call.script);
  if (
    !TEST_CHECK_ID.test(checkId) && !testScript && !namesTestRunner(tokens)
  ) {
    return undefined;
  }
  const prefixes = lanePrefixes(tokens);
  if (prefixes.length === 0) return undefined;
  return {
    prefixes,
    owns: (path) =>
      TEST_FILE.test(path) &&
      prefixes.some((prefix) => path.startsWith(prefix)),
  };
}

const SAFE_PATH = /^[A-Za-z0-9_@+][A-Za-z0-9._@+/-]*$/;

export type ChangedTestSelection = {
  readonly run: readonly string[];
  readonly unrouted: readonly string[];
  readonly unsafe: number;
  readonly overflow: number;
};

export function selectChangedTests(
  paths: readonly string[],
  lane: ChangedTestLane,
): ChangedTestSelection {
  const candidates = [...new Set(paths.filter((path) => TEST_FILE.test(path)))]
    .sort();
  const safe = candidates.filter((path) =>
    SAFE_PATH.test(path) && !path.split("/").includes("..")
  );
  const owned = safe.filter((path) => lane.owns(path));
  return {
    run: owned.slice(0, CHANGED_TEST_FILE_LIMIT),
    unrouted: safe.filter((path) => !lane.owns(path)),
    unsafe: candidates.length - safe.length,
    overflow: Math.max(0, owned.length - CHANGED_TEST_FILE_LIMIT),
  };
}

export async function changedPaths(
  worktree: string,
  baseSha: string,
  revision: string,
  gitMs: number,
  signal: AbortSignal,
): Promise<readonly string[] | "aborted" | "unavailable"> {
  const range = await pullRequestDiffRange(
    worktree,
    baseSha,
    revision,
    gitMs,
    signal,
  );
  if (range === "aborted") return range;
  if (range === PULL_REQUEST_BASE_UNKNOWN) return "unavailable";
  const diff = await git(
    worktree,
    [
      "diff",
      "--name-only",
      "--no-renames",
      "--diff-filter=AM",
      range,
      "--",
    ],
    gitMs,
    signal,
  );
  if (diff === "aborted") return "aborted";
  if (diff.code !== 0) return "unavailable";
  return diff.stdout.split("\n").filter((line) => line.length > 0);
}

export function withChangedTests(
  argv: readonly string[],
  files: readonly string[],
): string[] {
  return [...argv, ...files];
}

export function changedTestsReport(
  selection: ChangedTestSelection,
): string | undefined {
  const lines: string[] = [];
  if (selection.run.length > 0) {
    lines.push(
      `[bakery] running ${selection.run.length} changed test file${
        selection.run.length === 1 ? "" : "s"
      } after the full suite:`,
      ...selection.run.map((file) => `  ${file}`),
    );
  }
  if (selection.unrouted.length > 0) {
    lines.push(
      `[bakery] ${selection.unrouted.length} changed test file${
        selection.unrouted.length === 1 ? "" : "s"
      } not run separately because this command does not own them:`,
      ...selection.unrouted.slice(0, CHANGED_TEST_FILE_LIMIT).map((file) =>
        `  ${file}`
      ),
    );
  }
  if (selection.unsafe > 0) {
    lines.push(
      `[bakery] ${selection.unsafe} changed test path${
        selection.unsafe === 1 ? "" : "s"
      } skipped because the name is not a safe path.`,
    );
  }
  if (selection.overflow > 0) {
    lines.push(
      `[bakery] ${selection.overflow} changed test file${
        selection.overflow === 1 ? "" : "s"
      } not run separately because the limit is ${CHANGED_TEST_FILE_LIMIT}.`,
    );
  }
  return lines.length === 0 ? undefined : `${lines.join("\n")}\n`;
}

export function changedTestsSkippedNotice(count: number): string {
  return `\n[bakery] the changed-test pass was skipped for ${count} changed test file${
    count === 1 ? "" : "s"
  } because the attempt time ran out after the full suite.\n`;
}

export function changedTestsUnavailableNotice(): string {
  return "[bakery] the changed files could not be listed; running the full suite only.\n";
}
