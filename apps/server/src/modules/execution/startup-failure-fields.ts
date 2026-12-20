import { iso } from "./shared.ts";

const isControlCode = (code: number): boolean =>
  code <= 0x1f || (code >= 0x7f && code <= 0x9f);

const replaceControlCharacters = (value: string): string =>
  Array.from(value, (char) => isControlCode(char.charCodeAt(0)) ? " " : char)
    .join("");

export type StartupFailureColumns = {
  startup_failure_code: string | null;
  startup_failure_path: string | null;
  startup_failure_message: string | null;
  startup_failure_fix_step: string | null;
  startup_failure_reported_at: Date | string | null;
};

export const STARTUP_FAILURE_COLUMNS =
  `startup_failure_code, startup_failure_path, startup_failure_message,
   startup_failure_fix_step, startup_failure_reported_at`;

export function cleanReportedText(value: string): string {
  return replaceControlCharacters(value).trim();
}

export function startupFixStep(code: string, path: string | null): string {
  if (code === "NATIVE_RUNTIME_CLOSURE_UNAVAILABLE" && path !== null) {
    return `Install Node at ${path}, or fix the path, then restart the worker.`;
  }
  if (path !== null) {
    return `Restore ${path}, then restart the worker.`;
  }
  return "Fix the problem named above, then restart the worker.";
}

export function startupFailureProjection(row: StartupFailureColumns) {
  if (
    row.startup_failure_code === null ||
    row.startup_failure_message === null ||
    row.startup_failure_fix_step === null ||
    row.startup_failure_reported_at === null
  ) return null;
  return {
    code: row.startup_failure_code,
    path: row.startup_failure_path,
    message: row.startup_failure_message,
    fixStep: row.startup_failure_fix_step,
    reportedAt: iso(row.startup_failure_reported_at),
  };
}
