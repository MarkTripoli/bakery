import { appendFileSync } from "node:fs";
import process from "node:process";

export const HOST_PROFILE_SKIP_REASON = "host lacks the bakery-server profile";

export class HostProfileMissing extends Error {
  constructor() {
    super(HOST_PROFILE_SKIP_REASON);
  }
}

export function isHostProfileMissing(
  exitCode: number,
  output: string,
): boolean {
  return exitCode === 70 &&
    output.includes("EXEC_BOUNDARY_UNAVAILABLE:") &&
    output.includes("this host restricts user namespaces");
}

export function skipReport(reason: string): readonly string[] {
  return [
    `NATIVE_WORKER_SMOKE_SKIPPED: ${reason}`,
    `::warning title=Native worker smoke skipped::Nothing was tested on this runner: ${reason}`,
  ];
}

export function reportSkip(
  reason: string,
  summaryPath: string | undefined = process.env.GITHUB_STEP_SUMMARY,
): void {
  for (const line of skipReport(reason)) console.log(line);
  if (summaryPath) {
    appendFileSync(
      summaryPath,
      `### Native worker smoke skipped\n\nNothing was tested on this runner: ${reason}.\n`,
    );
  }
}
