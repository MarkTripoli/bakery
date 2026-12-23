export const REPOSITORY_CHECK_IN_PROGRESS = "repository_check_in_progress";

export const REPOSITORY_CHECK_REFUSALS = [
  "repository_check_no_machine",
  "repository_check_machine_offline",
  "repository_check_source_unreadable",
  "repository_check_refused",
] as const;

export type RepositoryCheckRefusal = typeof REPOSITORY_CHECK_REFUSALS[number];

export const REPOSITORY_CHECK_REFUSAL_REASONS: ReadonlySet<string> = new Set(
  REPOSITORY_CHECK_REFUSALS,
);

export function isRepositoryCheckRefusal(
  reason: string | undefined,
): reason is RepositoryCheckRefusal {
  return reason !== undefined && REPOSITORY_CHECK_REFUSAL_REASONS.has(reason);
}

export const SOURCE_UNAVAILABLE_REASONS: ReadonlySet<string> = new Set([
  "SOURCE_HOST_NOT_FOUND",
  "SOURCE_INVALID",
  "SOURCE_LIMIT_EXCEEDED",
  "SOURCE_ORIGIN_REJECTED",
  "SOURCE_REVISION_MISMATCH",
  "SOURCE_REVISION_NOT_FOUND",
  "SOURCE_TIMEOUT",
  "SOURCE_UNAVAILABLE",
]);
