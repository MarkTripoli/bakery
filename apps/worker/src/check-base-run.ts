import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { git } from "./attempt-worktree.ts";
import {
  PULL_REQUEST_BASE_UNKNOWN,
  pullRequestDiffRange,
} from "./pull-request-base.ts";

export const BASE_SOURCE_CHANGE_LIMIT = 2000;

const TEST_FILE = /(?:_test|\.test|\.spec)\.(?:ts|tsx|mts|js|mjs)$/;
const TEST_DIRECTORY = /(?:^|\/)(?:tests?|__tests__)\//;
const SAFE_PATH = /^[A-Za-z0-9_@+][A-Za-z0-9._@+/-]*$/;
const FULL_SHA = /^[0-9a-f]{40}$/;

export type BaseTestRunResult = "failed" | "passed" | "unavailable";

export type BaseTestRunRecord = {
  readonly exitCode: number | null;
  readonly result: BaseTestRunResult;
  readonly baseSha: string;
  readonly command: string;
};

export type SourceChange = {
  readonly path: string;
  readonly added: boolean;
  readonly deleted: boolean;
};

export type BaseSource = {
  readonly baseSha: string;
  readonly changes: readonly SourceChange[];
};

type GitStep = "ok" | "aborted" | "failed";

function isSafePath(path: string): boolean {
  return SAFE_PATH.test(path) && !path.split("/").includes("..");
}

export function sourceChangesOf(nameStatus: string): SourceChange[] | null {
  const changes: SourceChange[] = [];
  for (const line of nameStatus.split("\n")) {
    if (line.length === 0) continue;
    const [status, path, extra] = line.split("\t");
    if (status === undefined || path === undefined || extra !== undefined) {
      return null;
    }
    if (TEST_FILE.test(path) || TEST_DIRECTORY.test(path)) continue;
    if (!isSafePath(path)) return null;
    changes.push({
      path,
      added: status === "A",
      deleted: status === "D",
    });
  }
  return changes;
}

async function baseCommitOf(
  worktree: string,
  range: string,
  gitMs: number,
  signal: AbortSignal,
): Promise<string | "aborted" | "unavailable"> {
  const symmetric = range.split("...");
  if (symmetric.length === 2) {
    const shared = await git(
      worktree,
      ["merge-base", symmetric[0]!, symmetric[1]!],
      gitMs,
      signal,
    );
    if (shared === "aborted") return shared;
    const sha = shared.stdout.trim();
    return shared.code === 0 && FULL_SHA.test(sha) ? sha : "unavailable";
  }
  const left = range.split("..")[0]!;
  return FULL_SHA.test(left) ? left : "unavailable";
}

export async function planBaseSource(
  worktree: string,
  baseSha: string,
  revision: string,
  gitMs: number,
  signal: AbortSignal,
): Promise<BaseSource | "aborted" | "unavailable"> {
  const range = await pullRequestDiffRange(
    worktree,
    baseSha,
    revision,
    gitMs,
    signal,
  );
  if (range === "aborted") return range;
  if (range === PULL_REQUEST_BASE_UNKNOWN) return "unavailable";
  const base = await baseCommitOf(worktree, range, gitMs, signal);
  if (base === "aborted" || base === "unavailable") return base;
  const diff = await git(
    worktree,
    ["diff", "--name-status", "--no-renames", range, "--"],
    gitMs,
    signal,
  );
  if (diff === "aborted") return diff;
  if (diff.code !== 0) return "unavailable";
  const changes = sourceChangesOf(diff.stdout);
  if (changes === null || changes.length > BASE_SOURCE_CHANGE_LIMIT) {
    return "unavailable";
  }
  return { baseSha: base, changes };
}

async function checkoutPaths(
  worktree: string,
  commit: string,
  paths: readonly string[],
  gitMs: number,
  signal: AbortSignal,
): Promise<GitStep> {
  if (paths.length === 0) return "ok";
  const result = await git(
    worktree,
    ["checkout", commit, "--", ...paths],
    gitMs,
    signal,
  );
  if (result === "aborted") return result;
  return result.code === 0 ? "ok" : "failed";
}

async function removePaths(
  worktree: string,
  paths: readonly string[],
): Promise<GitStep> {
  try {
    for (const path of paths) {
      await rm(resolve(worktree, path), { force: true });
    }
    return "ok";
  } catch {
    return "failed";
  }
}

export async function putBaseSource(
  worktree: string,
  source: BaseSource,
  gitMs: number,
  signal: AbortSignal,
): Promise<GitStep> {
  const restored = await checkoutPaths(
    worktree,
    source.baseSha,
    source.changes.filter((change) => !change.added).map(({ path }) => path),
    gitMs,
    signal,
  );
  if (restored !== "ok") return restored;
  return await removePaths(
    worktree,
    source.changes.filter((change) => change.added).map(({ path }) => path),
  );
}

export async function putHeadSource(
  worktree: string,
  source: BaseSource,
  revision: string,
  gitMs: number,
): Promise<GitStep> {
  const restored = await checkoutPaths(
    worktree,
    revision,
    source.changes.filter((change) => !change.deleted).map(({ path }) => path),
    gitMs,
    new AbortController().signal,
  );
  if (restored !== "ok") return restored;
  const deleted = source.changes.filter((change) => change.deleted).map((
    { path },
  ) => path);
  const unstaged = await unstagePaths(worktree, revision, deleted, gitMs);
  if (unstaged !== "ok") return unstaged;
  return await removePaths(worktree, deleted);
}

async function unstagePaths(
  worktree: string,
  revision: string,
  paths: readonly string[],
  gitMs: number,
): Promise<GitStep> {
  if (paths.length === 0) return "ok";
  const result = await git(
    worktree,
    ["reset", "-q", revision, "--", ...paths],
    gitMs,
    new AbortController().signal,
  );
  if (result === "aborted") return result;
  return result.code === 0 ? "ok" : "failed";
}

export function baseTestRunPreamble(
  baseSha: string,
  files: readonly string[],
  sourceCount: number,
): string {
  return [
    `[bakery] base run: running ${files.length} changed test file${
      files.length === 1 ? "" : "s"
    } on the base commit ${baseSha} with ${sourceCount} changed source file${
      sourceCount === 1 ? "" : "s"
    } put back to the base:`,
    ...files.map((file) => `  ${file}`),
  ].join("\n") + "\n";
}

export function baseTestRunReport(run: BaseTestRunRecord): string {
  const exit = run.exitCode === null ? "none" : String(run.exitCode);
  const summary =
    `[bakery] base run on ${run.baseSha}: \`${run.command}\` exit ${exit}`;
  if (run.result === "failed") {
    return `\n${summary}: the changed tests fail without the change, so they prove it.\n`;
  }
  if (run.result === "passed") {
    return `\n${summary}: FLAGGED: the changed tests pass on the base commit, so they do not prove the change.\n`;
  }
  return `\n${summary}: the base run could not finish, so it proves nothing either way.\n`;
}
