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

export function runContinuesFrom(snapshot: unknown): string | null {
  if (
    snapshot === null || typeof snapshot !== "object" || Array.isArray(snapshot)
  ) return null;
  const record = snapshot as Record<string, unknown>;
  return continuedPullRequestOf(record.continuesPullRequest ?? null)?.headSha ??
    continuedBranchOf(record.continuesBranch ?? null)?.headSha ?? null;
}
