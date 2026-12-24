const GIT_REF_FORBIDDEN = new Set(["~", "^", ":", "?", "*", "[", "\\"]);

function hasForbiddenRefCharacter(name: string): boolean {
  for (const character of name) {
    const code = character.codePointAt(0)!;
    if (code <= 0x20 || code === 0x7f || GIT_REF_FORBIDDEN.has(character)) {
      return true;
    }
  }
  return false;
}

export function isGitBranchName(name: string): boolean {
  if (name.length === 0 || name.length > 250 || name === "@") return false;
  if (name.startsWith("-")) return false;
  if (hasForbiddenRefCharacter(name)) return false;
  if (name.includes("..") || name.includes("@{") || name.includes("//")) {
    return false;
  }
  if (name.startsWith("/") || name.endsWith("/") || name.endsWith(".")) {
    return false;
  }
  return name.split("/").every((part) =>
    !part.startsWith(".") && !part.endsWith(".lock")
  );
}

export type ContinuedPullRequest = Readonly<{
  number: number;
  repositoryId: string;
  branch: string;
  headSha: string;
}>;

const FULL_SHA = /^[0-9a-f]{40}$/;

export function continuedPullRequestOf(
  value: unknown,
): ContinuedPullRequest | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const { number, repositoryId, branch, headSha } = record;
  if (
    typeof number !== "number" || !Number.isSafeInteger(number) ||
    number < 1 || typeof repositoryId !== "string" ||
    typeof branch !== "string" || !isGitBranchName(branch) ||
    typeof headSha !== "string" || !FULL_SHA.test(headSha)
  ) return null;
  return { number, repositoryId, branch, headSha };
}

export type ContinuedBranch = Readonly<{
  repositoryId: string;
  branch: string;
  headSha: string;
}>;

export function continuedBranchOf(value: unknown): ContinuedBranch | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const { repositoryId, branch, headSha } = value as Record<string, unknown>;
  if (
    typeof repositoryId !== "string" || typeof branch !== "string" ||
    !isGitBranchName(branch) || typeof headSha !== "string" ||
    !FULL_SHA.test(headSha)
  ) return null;
  return { repositoryId, branch, headSha };
}

export const RUN_START_POINTS = Object.freeze(
  [
    "continues_branch",
    "start_fresh",
    "no_earlier_run",
    "earlier_run_pushed_no_branch",
    "earlier_branch_delivered",
  ] as const,
);

export type RunStartPointCode = (typeof RUN_START_POINTS)[number];

export type StartFromBaseReason = Exclude<
  RunStartPointCode,
  "continues_branch"
>;

function isStartFromBaseReason(value: unknown): value is StartFromBaseReason {
  return value !== "continues_branch" &&
    (RUN_START_POINTS as readonly unknown[]).includes(value);
}

export function runStartPointOf(snapshot: unknown): RunStartPointCode | null {
  if (
    snapshot === null || typeof snapshot !== "object" || Array.isArray(snapshot)
  ) return null;
  if (runContinuesFrom(snapshot) !== null) return "continues_branch";
  const fromBase = (snapshot as Record<string, unknown>).startsFromBase;
  if (fromBase === null || typeof fromBase !== "object") return null;
  const reason = (fromBase as Record<string, unknown>).reason;
  return isStartFromBaseReason(reason) ? reason : null;
}

export type NamedStartBranch = Readonly<{ branch: string; pushes: boolean }>;

export function namedStartBranchOf(snapshot: unknown): NamedStartBranch | null {
  if (
    snapshot === null || typeof snapshot !== "object" || Array.isArray(snapshot)
  ) return null;
  const named = (snapshot as Record<string, unknown>).startBranch;
  if (named === null || typeof named !== "object") return null;
  const { branch, pushes } = named as Record<string, unknown>;
  return typeof branch === "string" && isGitBranchName(branch) &&
      typeof pushes === "boolean"
    ? { branch, pushes }
    : null;
}

export function namedStartRevision(snapshot: unknown): string | null {
  return namedStartBranchOf(snapshot) === null
    ? null
    : runContinuesFrom(snapshot);
}

export function takesStartRevision(action: string, input: object): boolean {
  const { repositoryId, revision } = input as Record<string, unknown>;
  return action === "agent.freeform" && repositoryId !== undefined &&
    (revision === undefined || revision === null);
}

export function runContinuesFrom(snapshot: unknown): string | null {
  if (
    snapshot === null || typeof snapshot !== "object" || Array.isArray(snapshot)
  ) return null;
  const record = snapshot as Record<string, unknown>;
  return continuedPullRequestOf(record.continuesPullRequest ?? null)?.headSha ??
    continuedBranchOf(record.continuesBranch ?? null)?.headSha ?? null;
}
