import type { GitHubActionsJob } from "./github-app.ts";

/**
 * Trims one GitHub Actions job log to the lines of its failing steps and says
 * plainly what was cut. A log that fits the budget is returned whole, so the
 * trim only changes what a reader sees when the log is too large.
 */

/**
 * Default budget, in bytes, for the log text of one job in a plan step's
 * input. The step input limit is not fixed in one place, so callers that know
 * the real limit pass it in; this default keeps a single job well inside it.
 */
export const DEFAULT_JOB_LOG_TRIM_BYTES = 64 * 1024;

export type JobLogTrimOptions = {
  /** Most bytes of log text to return, not counting the cut statement. */
  maxBytes?: number;
};

export type JobLogTrim = {
  /** The text to carry: the kept lines, led by the cut statement if any. */
  text: string;
  /** True when lines were left out and `text` says so. */
  cut: boolean;
  /** Names of the steps whose lines were kept as failing. */
  failingSteps: string[];
  /** Lines left out of the original log. */
  omittedLines: number;
  /** Bytes left out of the original log. */
  omittedBytes: number;
};

type Section = { title: string | null; lines: string[] };

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z /;
const GROUP = /^##\[group\](.*)$/;
const ERROR_LINE = /##\[error\]/;

function stripTimestamp(line: string): string {
  return line.replace(TIMESTAMP, "");
}

function bytes(text: string): number {
  return Buffer.byteLength(text);
}

/** Splits a log into sections that each start at a `##[group]` line. */
function sections(lines: string[]): Section[] {
  const out: Section[] = [{ title: null, lines: [] }];
  for (const line of lines) {
    const group = GROUP.exec(stripTimestamp(line));
    if (group) out.push({ title: group[1]!.trim(), lines: [line] });
    else out[out.length - 1]!.lines.push(line);
  }
  return out;
}

function normal(name: string): string {
  return name.trim().toLowerCase();
}

/** Whether a log group title belongs to a step that failed. */
function titleMatchesStep(title: string, stepName: string): boolean {
  const a = normal(title);
  const b = normal(stepName);
  if (a === b) return true;
  // A `run:` step is logged as "Run <command>", and named by its own `name:`
  // or by that same text; compare on the first line of the command.
  return a.startsWith("run ") && b.startsWith("run ") &&
    a.split("\n")[0] === b.split("\n")[0];
}

/** Names of the steps the jobs list says failed. */
export function failingStepNames(job: GitHubActionsJob): string[] {
  return job.steps
    .filter((step) => step.conclusion === "failure")
    .map((step) => step.name);
}

function failingLines(lines: string[], failing: string[]): {
  kept: string[];
  steps: string[];
} {
  const matched: Section[] = [];
  const steps = new Set<string>();
  for (const section of sections(lines)) {
    if (section.title === null) continue;
    const step = failing.find((name) => titleMatchesStep(section.title!, name));
    if (step !== undefined) {
      matched.push(section);
      steps.add(step);
    }
  }
  if (matched.length > 0) {
    return { kept: matched.flatMap((s) => s.lines), steps: [...steps] };
  }
  // No group names a failing step: fall back to the error lines themselves.
  const errors = lines.filter((line) => ERROR_LINE.test(line));
  return { kept: errors, steps: failing };
}

function statement(
  omittedLines: number,
  omittedBytes: number,
  keptLines: number,
  reason: string,
): string {
  return `[log cut: ${omittedLines} lines (${omittedBytes} bytes) ${reason}; ` +
    `${keptLines} lines kept]`;
}

export function trimJobLog(
  job: GitHubActionsJob,
  log: string,
  options: JobLogTrimOptions = {},
): JobLogTrim {
  const maxBytes = options.maxBytes ?? DEFAULT_JOB_LOG_TRIM_BYTES;
  const totalBytes = bytes(log);
  const failing = failingStepNames(job);

  if (totalBytes <= maxBytes) {
    return {
      text: log,
      cut: false,
      failingSteps: failing,
      omittedLines: 0,
      omittedBytes: 0,
    };
  }

  const lines = log.split("\n");
  if (failing.length === 0) {
    // Nothing says which step failed: keep the end of the log, where the
    // failure usually sits, and state the cut.
    const tail = takeTail(lines, maxBytes);
    const omittedLines = lines.length - tail.length;
    const omittedBytes = totalBytes - bytes(tail.join("\n"));
    return {
      text: statement(
        omittedLines,
        omittedBytes,
        tail.length,
        "from the start; no failing step was named, so the end of the log is kept",
      ) + "\n" + tail.join("\n"),
      cut: true,
      failingSteps: [],
      omittedLines,
      omittedBytes,
    };
  }

  const { kept, steps } = failingLines(lines, failing);
  const fitted = takeTail(kept, maxBytes);
  const keptBytes = bytes(fitted.join("\n"));
  const omittedLines = lines.length - fitted.length;
  const omittedBytes = totalBytes - keptBytes;
  const reason = fitted.length < kept.length
    ? "outside the failing steps or from the start of them, as the log is over the limit"
    : "outside the failing steps, as the log is over the limit";
  return {
    text: statement(omittedLines, omittedBytes, fitted.length, reason) + "\n" +
      fitted.join("\n"),
    cut: true,
    failingSteps: steps,
    omittedLines,
    omittedBytes,
  };
}

/** The last lines that fit in `maxBytes`, always at least the final line cut to fit. */
function takeTail(lines: string[], maxBytes: number): string[] {
  const out: string[] = [];
  let used = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const cost = bytes(lines[i]!) + 1;
    if (used + cost > maxBytes) break;
    used += cost;
    out.push(lines[i]!);
  }
  return out.reverse();
}
