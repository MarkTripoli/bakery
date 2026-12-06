import type { RepairReport } from "./repair-report.ts";
import type { ReviewReport, ReviewReportFinding } from "./review-report.ts";

const SEVERITY_LABELS: Readonly<
  Record<ReviewReportFinding["severity"], string>
> = { blocker: "Blocker", major: "Major", minor: "Minor", note: "Note" };

function place(finding: ReviewReportFinding): string {
  return finding.line === null
    ? `\`${finding.path}\``
    : `\`${finding.path}\` line ${finding.line}`;
}

function findingSection(
  finding: ReviewReportFinding,
  position: number,
  answer: readonly string[] = [],
): string[] {
  return [
    `### ${position}. ${SEVERITY_LABELS[finding.severity]}: ${place(finding)}`,
    finding.detail,
    ...answer,
    `Finding id: \`${finding.fingerprint}\``,
  ];
}

function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function markdown(blocks: readonly string[]): string {
  return `${blocks.join("\n\n")}\n`;
}

export function renderReviewRecord(report: ReviewReport): string {
  const summary = report.findings.length === 0
    ? "No findings."
    : `${
      counted(report.findings.length, "finding")
    }, ${report.blockingFindings} blocking.`;
  return markdown([
    "## Review",
    `Verdict: ${report.blockingFindings === 0 ? "approve" : "changes"}`,
    `Reviewed commit \`${report.headSha}\`. ${summary}`,
    ...report.findings.flatMap((finding, index) =>
      findingSection(finding, index + 1)
    ),
  ]);
}

export function renderFixReport(repair: RepairReport): string {
  const change = repair.headSha === repair.revision
    ? "No new commit."
    : `New commit \`${repair.headSha}\`.`;
  const checks = repair.failedCheckIds.map((id) => `\`${id}\``).join(", ");
  return markdown([
    "## Fix report",
    `Repaired from commit \`${repair.revision}\`. ${change}`,
    ...(checks === ""
      ? []
      : [`Failed checks given to this repair: ${checks}.`]),
    ...(repair.findings.length === 0
      ? ["No review findings were given to this repair."]
      : repair.findings.flatMap((finding, index) =>
        findingSection(
          finding,
          index + 1,
          finding.disputedBecause === null
            ? ["**Fixed**"]
            : ["**Disputed**", finding.disputedBecause],
        )
      )),
  ]);
}
