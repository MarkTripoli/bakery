import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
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

export function failWhenAwaited(check: Promise<void>): () => Promise<void> {
  const outcome = check.then(
    () => undefined,
    (error: unknown) => ({ error }),
  );
  return async () => {
    const failed = await outcome;
    if (failed) throw failed.error;
  };
}

export type SkippedCheck = Readonly<{ title: string; untested: string }>;

export const SMOKE_SKIPPED: SkippedCheck = {
  title: "Native worker smoke skipped",
  untested: "Nothing was tested on this runner",
};

export const LAUNCH_TESTS_SKIPPED: SkippedCheck = {
  title: "Native run-worker launch tests skipped",
  untested:
    "The two run-worker.sh launch tests did not run on this runner; the other native tests still ran",
};

export function skipReport(
  reason: string,
  check: SkippedCheck = SMOKE_SKIPPED,
): readonly string[] {
  return [
    `NATIVE_WORKER_SMOKE_SKIPPED: ${reason}`,
    `::warning title=${check.title}::${check.untested}: ${reason}`,
  ];
}

export function reportSkip(
  reason: string,
  options: Readonly<{
    check?: SkippedCheck;
    summaryPath?: string;
    write?: (line: string) => void;
  }> = {},
): void {
  const check = options.check ?? SMOKE_SKIPPED;
  const write = options.write ?? ((line: string) => console.log(line));
  const summaryPath = options.summaryPath ?? process.env.GITHUB_STEP_SUMMARY;
  for (const line of skipReport(reason, check)) write(line);
  if (summaryPath) {
    appendFileSync(
      summaryPath,
      `### ${check.title}\n\n${check.untested}: ${reason}.\n`,
    );
  }
}

const LAUNCHER = fileURLToPath(
  new URL("../../infra/exec-boundary/launch.sh", import.meta.url),
);

export function launcherReportsMissingProfile(): boolean {
  const trial = spawnSync(
    "/usr/bin/bash",
    [LAUNCHER, "--ro-root", "--", "/usr/bin/true"],
    { encoding: "utf8", env: { PATH: "/usr/bin:/bin" }, timeout: 30_000 },
  );
  return isHostProfileMissing(
    trial.status ?? -1,
    `${trial.stdout}\n${trial.stderr}`,
  );
}
