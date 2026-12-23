import { z } from "zod";

export const EvidenceCheckSchema = z.object({
  checkId: z.string().min(1).describe("Identifier of the fixed check."),
  command: z.string().min(1).describe(
    "The command the check ran, as one line.",
  ),
  exitCode: z.number().int().nullable().describe(
    "Process exit code, or null when the check produced none.",
  ),
  result: z.string().min(1).describe(
    "Recorded outcome of the check, such as passed, failed or unavailable.",
  ),
}).strict().describe(
  "One check of the run with its command, exit code and result.",
);

export const EvidenceReviewSchema = z.object({
  verdict: z.string().min(1).describe(
    "Recorded verdict of the independent review: approved or changes requested.",
  ),
  link: z.string().min(1).describe("Link to the recorded review verdict."),
}).strict().describe("The independent review verdict of the run and its link.");

export const EvidenceInputSchema = z.object({
  checks: z.array(EvidenceCheckSchema).describe(
    "Every check result of the run, in policy order.",
  ),
  review: EvidenceReviewSchema.nullable().describe(
    "The review verdict, or null when no review was recorded.",
  ),
}).strict().describe(
  "The check and review results the description step builds its Evidence table from.",
);

export type EvidenceCheck = z.output<typeof EvidenceCheckSchema>;
export type EvidenceInput = z.output<typeof EvidenceInputSchema>;

export const BASE_COMMIT_CHECK_SUFFIX = " on the base commit";

export const EVIDENCE_TABLE_HEADER = "| Check | Command | Exit code | Result |";
export const EVIDENCE_TABLE_DIVIDER = "| --- | --- | --- | --- |";

const EVIDENCE_SECTION_HEADING = /^##[ \t]+Evidence[ \t]+@/;
const ANY_SECTION_HEADING = /^##[ \t]/;
const NEGATED = /\b(?:not|no|never|pending|unavailable)\b|n't/i;
const CHECK_PASS_CLAIM =
  /\b(?:checks?|tests?|typecheck|lint|format|ci)\b[^\n]*?\b(?:pass(?:ed|es|ing)?|green|succe(?:ss|eded|eds))\b/i;
const REVIEW_APPROVAL_CLAIM =
  /\b(?:reviews?|reviewer)\b[^\n]*?\bapprov(?:ed|es|al)\b/i;

function claims(pattern: RegExp, line: string): boolean {
  const match = pattern.exec(line);
  if (match === null) return false;
  return !NEGATED.test(line.slice(0, match.index + match[0].length));
}

function cell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

export function evidenceTableRows(input: EvidenceInput): readonly string[] {
  const checkRows = input.checks.map((check) =>
    `| ${cell(check.checkId)} | \`${cell(check.command)}\` | ${
      check.exitCode === null ? "none" : String(check.exitCode)
    } | ${cell(check.result)} |`
  );
  if (input.checks.length === 0 && input.review === null) return [];
  const review = input.review === null
    ? "none recorded"
    : `[${cell(input.review.verdict)}](${input.review.link})`;
  return [...checkRows, `| independent review | none | none | ${review} |`];
}

export function renderEvidenceTable(input: EvidenceInput): string {
  return [
    EVIDENCE_TABLE_HEADER,
    EVIDENCE_TABLE_DIVIDER,
    ...evidenceTableRows(input),
  ].join("\n");
}

function ranChecksSentence(ranCheckIds: readonly string[]): string {
  if (ranCheckIds.length === 0) return "";
  return `Checks that ran at this head: ${
    ranCheckIds.join(", ")
  }. Claim no pass for any check not named here.`;
}

export function evidenceInputPrompt(
  input: EvidenceInput,
  ranCheckIds: readonly string[] = [],
): string {
  const ran = ranChecksSentence(ranCheckIds);
  if (input.checks.length === 0 && input.review === null) {
    const none =
      "Bakery recorded no check or review result for this head. Claim no pass and no approval.";
    return ran === "" ? none : `${none} ${ran}`;
  }
  return [
    "Bakery recorded these check and review results. Put this table, copied exactly and unchanged, in the Evidence section under its heading. Do not add, remove or edit a row, and claim no pass or approval it does not show:",
    "",
    renderEvidenceTable(input),
    ...(ran === "" ? [] : ["", ran]),
  ].join("\n");
}

function evidenceSection(lines: readonly string[]): readonly string[] {
  const start = lines.findIndex((line) => EVIDENCE_SECTION_HEADING.test(line));
  if (start === -1) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => ANY_SECTION_HEADING.test(line));
  return end === -1 ? rest : rest.slice(0, end);
}

function tableLines(lines: readonly string[]): readonly string[] {
  return lines.map((line) => line.trim()).filter((line) =>
    line.startsWith("|")
  );
}

export type EvidenceRefusal =
  | "description_evidence_table_mismatch"
  | "description_claims_pass_without_result";

export function evidenceRefusal(
  body: string,
  input: EvidenceInput,
): { reason: EvidenceRefusal; message: string } | null {
  const lines = body.split(/\r?\n/);
  const section = evidenceSection(lines);
  const outside = lines.filter((line) => !line.trim().startsWith("|"));
  const headChecks = input.checks.filter((check) =>
    !check.checkId.endsWith(BASE_COMMIT_CHECK_SUFFIX)
  );
  const everyCheckPassed = headChecks.length > 0 &&
    headChecks.every((check) => check.result === "passed");
  const approved = input.review !== null &&
    input.review.verdict.toLowerCase() === "approved";
  for (const line of outside) {
    if (claims(CHECK_PASS_CLAIM, line) && !everyCheckPassed) {
      return {
        reason: "description_claims_pass_without_result",
        message:
          `The description claims a check passed, but Bakery's results do not show every check passing: "${line.trim()}".`,
      };
    }
    if (claims(REVIEW_APPROVAL_CLAIM, line) && !approved) {
      return {
        reason: "description_claims_pass_without_result",
        message:
          `The description claims the review approved, but Bakery recorded no approving verdict: "${line.trim()}".`,
      };
    }
  }
  if (input.checks.length === 0 && input.review === null) return null;
  const expected = [
    EVIDENCE_TABLE_HEADER,
    EVIDENCE_TABLE_DIVIDER,
    ...evidenceTableRows(input),
  ];
  const actual = tableLines(section);
  if (
    actual.length !== expected.length ||
    actual.some((line, index) => line !== expected[index])
  ) {
    return {
      reason: "description_evidence_table_mismatch",
      message:
        "The Evidence table does not match Bakery's check and review results. Copy the table the step gave you exactly.",
    };
  }
  return null;
}
