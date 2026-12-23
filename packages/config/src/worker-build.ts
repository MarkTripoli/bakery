export const DEVELOPMENT_WORKER_VERSION = "0.0.0-dev";

export const WORKER_BUILD_VERSION = /^0\.0\.0-build\.[0-9a-f]{12}$/;

const BUILD_COMMIT_PREFIX_LENGTH = 12;
const FULL_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export function isFullCommit(value: string): boolean {
  return FULL_COMMIT.test(value);
}

export function workerBuildVersionOf(commit: string): string {
  const prefix = commit.slice(0, BUILD_COMMIT_PREFIX_LENGTH).toLowerCase();
  return `0.0.0-build.${prefix}`;
}
