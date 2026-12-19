import { git } from "./attempt-worktree.ts";

export type ChangedTestLane = {
  readonly checkId: string;
  readonly matches: (path: string) => boolean;
};

export const CHANGED_TEST_LANES: readonly ChangedTestLane[] = Object.freeze([
  Object.freeze({
    checkId: "test",
    matches: (path: string) =>
      /(?:_test|\.test)\.(?:ts|tsx|mts|js|mjs)$/.test(path),
  }),
  Object.freeze({
    checkId: "browser",
    matches: (path: string) => /\.spec\.(?:ts|tsx|mts|js|mjs)$/.test(path),
  }),
]);

export const CHANGED_TEST_FILE_LIMIT = 200;

const SAFE_PATH = /^[A-Za-z0-9_@+][A-Za-z0-9._@+/-]*$/;

export function changedTestLane(checkId: string): ChangedTestLane | undefined {
  return CHANGED_TEST_LANES.find((lane) => lane.checkId === checkId);
}

export function selectChangedTests(
  paths: readonly string[],
  lane: ChangedTestLane,
): string[] {
  return [
    ...new Set(
      paths.filter((path) =>
        SAFE_PATH.test(path) && !path.split("/").includes("..") &&
        lane.matches(path)
      ),
    ),
  ].sort().slice(0, CHANGED_TEST_FILE_LIMIT);
}

export async function changedPaths(
  worktree: string,
  baseSha: string,
  revision: string,
  gitMs: number,
  signal: AbortSignal,
): Promise<readonly string[] | "aborted" | "unavailable"> {
  const diff = await git(
    worktree,
    [
      "diff",
      "--name-only",
      "--no-renames",
      "--diff-filter=AM",
      baseSha,
      revision,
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

export function changedTestsPreamble(files: readonly string[]): string {
  return `[bakery] running ${files.length} changed test file${
    files.length === 1 ? "" : "s"
  }:\n${files.map((file) => `  ${file}\n`).join("")}`;
}

export function noChangedTestsNotice(checkId: string): string {
  return `[bakery] no test files were added or modified for ${checkId}; nothing to run.\n`;
}
