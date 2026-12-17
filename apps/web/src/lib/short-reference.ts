const COMMIT_LENGTH = 7;

export function shortCommit(sha: string): string {
  return sha.slice(0, COMMIT_LENGTH);
}
