import { git } from "./attempt-worktree.ts";
import { CONTINUED_FORK_REFS } from "./harness-common.ts";

const FULL_SHA = /^[0-9a-f]{40}$/;

async function recordedForkOf(
  worktree: string,
  revision: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<string | null | "aborted"> {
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
  if (listed.code !== 0) return null;
  for (const line of listed.stdout.split("\n")) {
    const [continued, fork] = line.trim().split(" ");
    if (
      continued === undefined || fork === undefined ||
      !FULL_SHA.test(continued) || !FULL_SHA.test(fork)
    ) continue;
    const holds = await git(
      worktree,
      [
        "merge-base",
        "--is-ancestor",
        continued,
        revision,
      ],
      timeoutMs,
      signal,
    );
    if (holds === "aborted") return holds;
    if (holds.code === 0) return fork;
  }
  return null;
}

export async function pullRequestDiffRange(
  worktree: string,
  baseSha: string,
  revision: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<string | "aborted"> {
  const shared = await git(
    worktree,
    ["merge-base", baseSha, revision],
    timeoutMs,
    signal,
  );
  if (shared === "aborted") return shared;
  if (shared.code === 0) return `${baseSha}...${revision}`;
  const fork = await recordedForkOf(worktree, revision, timeoutMs, signal);
  if (fork === "aborted") return fork;
  return `${fork ?? baseSha}..${revision}`;
}
