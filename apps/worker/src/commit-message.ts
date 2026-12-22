const MAX_SUBJECT_LENGTH = 72;

const SUBJECT_LINE =
  /^(?:commit (?:subject|message)\s*:\s*)?`?((?:feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\([A-Za-z0-9][A-Za-z0-9._/-]*\))?!?: \S.*?)`?$/i;

const QUOTED_TRAILER_INSTRUCTION =
  /\btrailers?\s*:?\s*["`]([A-Za-z][A-Za-z0-9-]*: [^"`\n]+)["`]/gi;

const UNQUOTED_TRAILER_INSTRUCTION =
  /^\s*(?:[-*]\s*)?trailers?\s*:\s*([A-Za-z][A-Za-z0-9-]*: \S.*?)\s*$/i;

const TASK_TITLE_LINE = /^Task:\s*(.+)$/m;

const ISSUE_PREFIX = /^(?:fix|implement|resolve)\s+(?:#\d+\s*:\s*)?/i;

export function briefInstructions(
  input: Readonly<Record<string, unknown>> | null | undefined,
): string | undefined {
  const instructions = input?.instructions;
  return typeof instructions === "string" ? instructions : undefined;
}

function briefLines(instructions: string | undefined): readonly string[] {
  return (instructions ?? "").replace(/\r\n/g, "\n").split("\n").map((line) =>
    line.trim().replace(/^(?:[-*]|\d+\.)\s+/, "")
  );
}

function fitSubject(subject: string): string {
  const single = subject.replace(/\s+/g, " ").trim();
  if (single.length <= MAX_SUBJECT_LENGTH) return single;
  const cut = single.slice(0, MAX_SUBJECT_LENGTH);
  const boundary = cut.lastIndexOf(" ");
  const colon = cut.indexOf(": ");
  const trimmed = boundary > colon + 2 ? cut.slice(0, boundary) : cut;
  return trimmed.replace(/[\s.,;:-]+$/, "");
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function explicitSubject(lines: readonly string[]): string | undefined {
  for (const line of lines) {
    const found = SUBJECT_LINE.exec(line)?.[1];
    if (found !== undefined && !found.endsWith("...")) return found;
  }
  return undefined;
}

function titledSubject(instructions: string | undefined): string | undefined {
  const title = TASK_TITLE_LINE.exec(instructions ?? "")?.[1]?.trim();
  if (title === undefined || title.length === 0) return undefined;
  const type = /^fix\b/i.test(title)
    ? "fix"
    : /^implement\b/i.test(title)
    ? "feat"
    : "chore";
  const summary = title.replace(ISSUE_PREFIX, "");
  return summary.length === 0 ? undefined : `${type}: ${lowerFirst(summary)}`;
}

export function briefTrailers(instructions: string | undefined): string[] {
  const found: string[] = [];
  for (const line of briefLines(instructions)) {
    for (const match of line.matchAll(QUOTED_TRAILER_INSTRUCTION)) {
      found.push(match[1].trim());
    }
    const unquoted = UNQUOTED_TRAILER_INSTRUCTION.exec(line)?.[1];
    if (unquoted !== undefined) found.push(unquoted);
  }
  return [...new Set(found)];
}

export function withBriefTrailers(
  subject: string,
  instructions: string | undefined,
): string {
  const trailers = briefTrailers(instructions);
  return trailers.length === 0
    ? subject
    : `${subject}\n\n${trailers.join("\n")}`;
}

export function implementCommitMessage(
  planArtifact: unknown,
  instructions: string | undefined,
): string {
  const subject = explicitSubject(briefLines(instructions)) ??
    titledSubject(instructions) ??
    `chore: apply bakery plan ${String(planArtifact)}`;
  return withBriefTrailers(fitSubject(subject), instructions);
}

export type RepairCommitSource = {
  readonly findings: readonly {
    readonly blocking: boolean;
    readonly detail: string;
  }[];
  readonly failedChecks: readonly { readonly checkId: string }[];
};

function findingSummary(detail: string): string | undefined {
  const firstSentence = detail.trim().split(/\n|(?<=[.!?])\s/, 1)[0] ?? "";
  const cleaned = firstSentence.replace(/[`*_]/g, "").replace(/[.!?:]+$/, "")
    .trim();
  return cleaned.length === 0 ? undefined : lowerFirst(cleaned);
}

function repairSummary(repair: RepairCommitSource): string {
  const finding = repair.findings.find(({ blocking }) => blocking) ??
    repair.findings[0];
  const fromFinding = finding === undefined
    ? undefined
    : findingSummary(finding.detail);
  if (fromFinding !== undefined) return fromFinding;
  const checks = [
    ...new Set(repair.failedChecks.map(({ checkId }) => checkId)),
  ];
  return checks.length === 0
    ? "address review findings"
    : `make the ${checks.join(", ")} check pass`;
}

export function repairCommitMessage(
  repair: RepairCommitSource,
  instructions?: string,
): string {
  return withBriefTrailers(
    fitSubject(`fix: ${repairSummary(repair)}`),
    instructions,
  );
}
