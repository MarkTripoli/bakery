export const CHECK_SETUP_FAILURE_CODE = "CHECK_WORKTREE_SETUP_FAILED";

const SETUP_FAILURE_SIGNATURES: readonly RegExp[] = Object.freeze([
  /DURABLE_CORE_PERMISSION_GRANT_FAILED/,
  /DURABLE_CORE_PERMISSION_RESTORE_(?:FAILED|INCOMPLETE)/,
  /ENOTEMPTY[^\n]*\brmdir\b/,
  /\brmdir\b[^\n]*ENOTEMPTY/,
]);

export function findSetupFailure(output: string): string | undefined {
  for (const signature of SETUP_FAILURE_SIGNATURES) {
    const found = signature.exec(output);
    if (found !== null) return found[0];
  }
  return undefined;
}
