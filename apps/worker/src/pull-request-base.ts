import { git } from "./attempt-worktree.ts";
import { CONTINUED_FORK_REFS } from "./harness-common.ts";

const FULL_SHA = /^[0-9a-f]{40}$/;

const NO_SHARED_HISTORY = 1;

export const PULL_REQUEST_BASE_UNKNOWN = "base_unknown";

type RecordedFork = { readonly continued: string; readonly fork: string };

async function isAncestor(
  worktree: string,
  ancestor: string,
  descendant: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<boolean | "aborted"> {
  const holds = await git(
    worktree,
    ["merge-base", "--is-ancestor", ancestor, descendant],
    timeoutMs,
    signal,
  );
  if (holds === "aborted") return holds;
  return holds.code === 0;
}

async function recordedForks(
  worktree: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<readonly RecordedFork[] | "aborted"> {
  const listed = await git(
    worktree,
    [
      "for-each-ref",
      "--format=%(refname:lstrip=3) %(objectname)",
      CONTINUED_FORK_REFS,
    ],
    timeoutMs,
    signal,
  );
  if (listed === "aborted") return listed;
  if (listed.code !== 0) return [];
  return listed.stdout.split("\n").flatMap((line) => {
    const [continued, fork] = line.trim().split(" ");
    return continued !== undefined && fork !== undefined &&
        FULL_SHA.test(continued) && FULL_SHA.test(fork)
      ? [{ continued, fork }]
      : [];
  });
}

async function newestForkOf(
  worktree: string,
  revision: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<string | null | "aborted"> {
  const forks = await recordedForks(worktree, timeoutMs, signal);
  if (forks === "aborted") return forks;
  let newest: RecordedFork | null = null;
  for (const candidate of forks) {
    const holds = await isAncestor(
      worktree,
      candidate.continued,
      revision,
      timeoutMs,
      signal,
    );
    if (holds === "aborted") return holds;
    if (!holds) continue;
    if (newest === null) {
      newest = candidate;
      continue;
    }
    const later = await isAncestor(
      worktree,
      newest.continued,
      candidate.continued,
      timeoutMs,
      signal,
    );
    if (later === "aborted") return later;
    if (later) newest = candidate;
  }
  return newest?.fork ?? null;
}

export async function pullRequestDiffRange(
  worktree: string,
  baseSha: string,
  revision: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<string | "aborted" | typeof PULL_REQUEST_BASE_UNKNOWN> {
  const shared = await git(
    worktree,
    ["merge-base", baseSha, revision],
    timeoutMs,
    signal,
  );
  if (shared === "aborted") return shared;
  if (shared.code !== NO_SHARED_HISTORY) return `${baseSha}...${revision}`;
  const fork = await newestForkOf(worktree, revision, timeoutMs, signal);
  if (fork === "aborted") return fork;
  return fork === null ? PULL_REQUEST_BASE_UNKNOWN : `${fork}..${revision}`;
}
