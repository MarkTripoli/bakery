import { git } from "./attempt-worktree.ts";

export type ChangedTestLane = {
  readonly checkId: string;
  readonly owns: (path: string) => boolean;
};

const TEST_FILE = /(?:_test|\.test|\.spec)\.(?:ts|tsx|mts|js|mjs)$/;

export const CHANGED_TEST_LANES: readonly ChangedTestLane[] = Object.freeze([
  Object.freeze({
    checkId: "test",
    owns: (path: string) =>
      path.startsWith("tests/unit/") &&
      /(?:_test|\.test)\.(?:ts|tsx|mts|js|mjs)$/.test(path),
  }),
]);

export const CHANGED_TEST_FILE_LIMIT = 200;

const SAFE_PATH = /^[A-Za-z0-9_@+][A-Za-z0-9._@+/-]*$/;

export type ChangedTestSelection = {
  readonly run: readonly string[];
  readonly unrouted: readonly string[];
  readonly unsafe: number;
  readonly overflow: number;
};

export function changedTestLane(checkId: string): ChangedTestLane | undefined {
  return CHANGED_TEST_LANES.find((lane) => lane.checkId === checkId);
}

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

export function changedTestsUnavailableNotice(): string {
  return "[bakery] the changed files could not be listed; running the full suite only.\n";
}
