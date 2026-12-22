import type { GitHubPullRequest } from "../integrations/github-app.ts";

export type PullRequestField = keyof GitHubPullRequest;

export type PullRequestChange = Readonly<{
  field: PullRequestField;
  before: string | number | boolean | null;
  after: string | number | boolean | null;
}>;

export type PullRequestReread =
  | { kind: "same" }
  | { kind: "settling"; towardPushedHead: boolean }
  | { kind: "changed"; changes: readonly PullRequestChange[] };

const SET_BY_GITHUB: ReadonlySet<PullRequestField> = new Set([
  "updatedAt",
  "baseSha",
]);

const DIFF_TOTALS: ReadonlySet<PullRequestField> = new Set([
  "additions",
  "deletions",
  "changedFiles",
]);

const FIELDS: readonly PullRequestField[] = [
  "number",
  "state",
  "merged",
  "headSha",
  "baseSha",
  "baseRef",
  "mergedSha",
  "updatedAt",
  "url",
  "openedAt",
  "closedAt",
  "mergedAt",
  "additions",
  "deletions",
  "changedFiles",
];

export function pullRequestChanges(
  initial: GitHubPullRequest,
  confirmed: GitHubPullRequest,
): PullRequestChange[] {
  return FIELDS.filter((field) => initial[field] !== confirmed[field]).map((
    field,
  ) => ({
    field,
    before: initial[field] ?? null,
    after: confirmed[field] ?? null,
  }));
}

export function describeChanges(changes: readonly PullRequestChange[]): string {
  return changes.map((change) =>
    `${change.field} ${String(change.before)} -> ${String(change.after)}`
  ).join(", ");
}

function sameHead(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

export function classifyReread(
  initial: GitHubPullRequest,
  confirmed: GitHubPullRequest,
  pushedHead: string | null,
): PullRequestReread {
  const changes = pullRequestChanges(initial, confirmed);
  const outsideGitHub = changes.filter((change) =>
    !SET_BY_GITHUB.has(change.field)
  );
  if (outsideGitHub.length === 0) return { kind: "same" };
  const others = outsideGitHub.filter((change) =>
    change.field !== "headSha" && !DIFF_TOTALS.has(change.field)
  );
  if (others.length > 0) return { kind: "changed", changes };
  if (sameHead(initial.headSha, confirmed.headSha)) {
    return { kind: "settling", towardPushedHead: false };
  }
  if (pushedHead === null) return { kind: "changed", changes };
  if (sameHead(confirmed.headSha, pushedHead)) {
    return { kind: "settling", towardPushedHead: true };
  }
  const olderCopyAfterOurPush = sameHead(initial.headSha, pushedHead) &&
    Date.parse(confirmed.updatedAt) <= Date.parse(initial.updatedAt);
  return olderCopyAfterOurPush
    ? { kind: "settling", towardPushedHead: true }
    : { kind: "changed", changes };
}
