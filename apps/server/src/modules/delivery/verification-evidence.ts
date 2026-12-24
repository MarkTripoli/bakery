import {
  ROUTINE_CHECK_WORDS,
  routineCheckPattern,
} from "@bakery/contracts/description-policy";
import {
  BASE_COMMIT_CHECK_SUFFIX,
  type EvidenceCheck,
  type EvidenceInput,
  evidenceInputPrompt,
} from "@bakery/contracts/evidence-table";
import type { PgTransactionClient } from "../../platform/database.ts";
import { type BaseTestRun, baseTestRunOf } from "./check-report.ts";
import {
  evaluateDeliveryCandidate,
  evaluateReviewedChecks,
  pinsOfDecision,
} from "./candidate.ts";
import type { StoredCycle } from "./review-store.ts";
import type { CandidateChecksVerdict } from "./verdict.ts";

const ROUTINE_EVIDENCE_CHECK = routineCheckPattern([
  ...ROUTINE_CHECK_WORDS,
  "install",
  "format",
]);

export type VerificationCheck = Readonly<{
  checkId: string;
  mode: string;
  status: string;
  reason: string;
  exitCode: number | null;
  blocking: boolean;
  command?: string;
  baseTestRun?: BaseTestRun;
}>;

export type VerificationReview = Readonly<{
  headSha: string;
  status: string;
  blockingFindings: number;
  notedFindings: number;
  link: string;
}>;

function reviewVerdictOf(review: VerificationReview): string {
  return review.status === "approved" && review.blockingFindings === 0
    ? "approved"
    : "changes requested";
}

const BASE_RESULT_WORDS: Readonly<Record<BaseTestRun["result"], string>> = {
  failed: "failed on base: the changed tests prove the change",
  passed:
    "FLAGGED: passed on base, so the changed tests do not prove the change",
  unavailable: "unavailable on base: the base run could not finish",
};

function toEvidenceChecks(check: VerificationCheck): EvidenceCheck[] {
  const head: EvidenceCheck = {
    checkId: check.checkId,
    command: check.command ?? check.checkId,
    exitCode: check.exitCode,
    result: check.status,
  };
  const run = check.baseTestRun;
  if (run === undefined) return [head];
  return [head, {
    checkId: `${check.checkId}${BASE_COMMIT_CHECK_SUFFIX}`,
    command: `${head.command} <changed test files>`,
    exitCode: run.exitCode,
    result: BASE_RESULT_WORDS[run.result],
  }];
}

export function flaggedBaseTestRuns(
  checks: readonly VerificationCheck[],
): readonly string[] {
  return checks.flatMap((check) =>
    check.baseTestRun?.result === "passed"
      ? [
        `The changed tests of ${check.checkId} pass on the base commit, so they do not prove the change.`,
      ]
      : []
  );
}

export function evidenceInputOf(
  evidence: VerificationEvidence,
): EvidenceInput {
  const review = evidence.review;
  return {
    checks: evidence.checks.filter((check) =>
      !ROUTINE_EVIDENCE_CHECK.test(check.checkId)
    ).flatMap(toEvidenceChecks),
    review: review === null ? null : {
      verdict: reviewVerdictOf(review),
      link: review.link,
    },
  };
}

export type VerificationEvidence = Readonly<{
  revision: string;
  candidateHeadSha: string | null;
  checksBlocked: boolean;
  checks: readonly VerificationCheck[];
  review: VerificationReview | null;
}>;

export function verificationEvidenceGaps(
  evidence: VerificationEvidence,
): readonly string[] {
  const { revision } = evidence;
  const gaps: string[] = [];
  if (evidence.candidateHeadSha !== revision) {
    gaps.push(
      `Bakery's latest candidate is ${
        evidence.candidateHeadSha ?? "unknown"
      }, not the head you are checking (${revision}).`,
    );
  }
  const required = evidence.checks.filter((check) => check.mode === "require");
  if (required.length === 0) {
    gaps.push("Bakery recorded no required check for this head.");
  }
  for (const check of required) {
    if (check.status !== "passed") {
      gaps.push(`The required check ${check.checkId} is ${check.status}.`);
    }
  }
  if (evidence.checksBlocked && gaps.length === 0) {
    gaps.push("Bakery's checks for this head are blocked.");
  }
  const review = evidence.review;
  if (review === null || review.headSha !== revision) {
    gaps.push(`Bakery has no independent review of ${revision}.`);
  } else if (review.status !== "approved" || review.blockingFindings > 0) {
    gaps.push(
      `The independent review of this head asked for changes, with ${review.blockingFindings} blocking findings.`,
    );
  }
  return gaps;
}

function checkLine(check: VerificationCheck): string {
  const exit = check.exitCode === null ? "none" : String(check.exitCode);
  const line =
    `- ${check.checkId} (${check.mode}): ${check.status}, reason ${check.reason}, exit code ${exit}`;
  const run = check.baseTestRun;
  if (run === undefined) return line;
  const baseExit = run.exitCode === null ? "none" : String(run.exitCode);
  return `${line}\n  - its changed test files on the base commit: exit code ${baseExit}, ${
    BASE_RESULT_WORDS[run.result]
  }`;
}

function flagLines(checks: readonly VerificationCheck[]): string[] {
  return flaggedBaseTestRuns(checks).map((flag) => `- Flagged: ${flag}`);
}

function reviewLine(review: VerificationReview | null): string {
  if (review === null) return "- Independent review: none recorded";
  const verdict = review.status === "approved"
    ? "approved"
    : "changes requested";
  return `- Independent review at ${review.headSha}: ${verdict}, ${review.blockingFindings} blocking findings, ${review.notedFindings} non-blocking findings`;
}

export function pullRequestEvidencePrompt(
  evidence: VerificationEvidence,
): string {
  const shown = evidence.checks.filter((check) =>
    !ROUTINE_EVIDENCE_CHECK.test(check.checkId)
  );
  return [
    `Bakery's evidence for the head commit ${evidence.revision}:`,
    ...(shown.length === 0
      ? ["- No check results beyond the routine ones"]
      : shown.map(checkLine)),
    ...flagLines(shown),
    reviewLine(evidence.review),
    "Leave routine checks such as install, format, lint and typecheck out of the Evidence section; CI shows them. Show the tests and the review that prove the change.",
    evidenceInputPrompt(
      evidenceInputOf(evidence),
      evidence.checks.map((check) => check.checkId),
    ),
  ].join("\n");
}

export function verificationEvidencePrompt(
  evidence: VerificationEvidence,
  tools: readonly string[],
): string {
  const gaps = verificationEvidenceGaps(evidence);
  const toolList = tools.length === 0 ? "none" : tools.join(", ");
  const ruling = gaps.length === 0
    ? [
      "Every required check passed and the independent review approved this exact head.",
      "A check you could not run yourself but Bakery passed at this head counts as met: record it as met from this evidence and do not ask for changes because you did not run it.",
    ]
    : [
      "This evidence does not show a passing head:",
      ...gaps.map((gap) => `- ${gap}`),
      "So your verdict must be changes, whatever you find in the code.",
    ];
  return [
    `Bakery's evidence for the head you are checking (${evidence.revision}):`,
    `You have only these tools: ${toolList}. You cannot run commands, so you cannot run checks yourself.`,
    `Bakery already ran its checks and the independent review itself, and these are its results for commit ${evidence.revision}:`,
    ...(evidence.checks.length === 0
      ? ["- No check results recorded"]
      : evidence.checks.map(checkLine)),
    ...flagLines(evidence.checks),
    reviewLine(evidence.review),
    ...ruling,
    "Judge the brief's acceptance items by reading the code, and cite this evidence for the checks.",
  ].join("\n");
}

function checksOf(
  verdict: CandidateChecksVerdict,
  exitCodes: ReadonlyMap<string, number | null>,
  commands: ReadonlyMap<string, string>,
  baseRuns: ReadonlyMap<string, BaseTestRun>,
): VerificationCheck[] {
  return verdict.evaluations.map((evaluation) => {
    const baseTestRun = evaluation.rowId === null
      ? undefined
      : baseRuns.get(evaluation.rowId);
    return {
      ...checkOf(evaluation, exitCodes, commands),
      ...(baseTestRun === undefined ? {} : { baseTestRun }),
    };
  });
}

function checkOf(
  evaluation: CandidateChecksVerdict["evaluations"][number],
  exitCodes: ReadonlyMap<string, number | null>,
  commands: ReadonlyMap<string, string>,
): VerificationCheck {
  return {
    checkId: evaluation.requirement.checkId,
    command: commands.get(evaluation.requirement.checkId) ??
      evaluation.requirement.checkId,
    mode: evaluation.requirement.mode,
    status: evaluation.status,
    reason: evaluation.reason,
    exitCode: evaluation.rowId === null
      ? null
      : exitCodes.get(evaluation.rowId) ?? null,
    blocking: evaluation.blocking,
  };
}

export async function readBaseTestRuns(
  transaction: PgTransactionClient,
  organizationId: string,
  rowIds: readonly string[],
): Promise<ReadonlyMap<string, BaseTestRun>> {
  if (rowIds.length === 0) return new Map();
  const result = await transaction.query<
    { id: string; base_test_exit_code: number | null }
  >(
    `select id, base_test_exit_code from bakery.check_runs
      where organization_id = $1 and id = any($2::uuid[])
        and base_test_ran`,
    [organizationId, rowIds],
  );
  return new Map(
    result.rows.map((row) => [row.id, baseTestRunOf(row.base_test_exit_code)]),
  );
}

function reviewOf(
  cycle: StoredCycle | null,
  runId: string,
): VerificationReview | null {
  return cycle === null ? null : {
    link: `/v1/runs/${runId}/reviews#${cycle.id}`,
    headSha: cycle.headSha,
    status: cycle.status,
    blockingFindings: cycle.blockingCount,
    notedFindings: cycle.findingCount - cycle.blockingCount,
  };
}

export async function readVerificationEvidence(
  transaction: PgTransactionClient,
  input: {
    readonly organizationId: string;
    readonly runId: string;
    readonly revision: string;
  },
): Promise<VerificationEvidence> {
  const { organizationId, runId, revision } = input;
  const evaluation = await evaluateDeliveryCandidate(transaction, {
    organizationId,
    runId,
  });
  const pins = evaluation.decision === null
    ? null
    : await pinsOfDecision(transaction, {
      organizationId,
      reviewCycleId: evaluation.decision.reviewCycleId,
    });
  const judged = pins === null
    ? null
    : await evaluateReviewedChecks(transaction, {
      organizationId,
      runId,
      pins: { ...pins, headSha: revision },
    });
  const exitCodes = new Map(
    (judged?.facts ?? []).map((fact) => [fact.checkRunId, fact.exitCode]),
  );
  const commands = new Map(
    (pins?.commands ?? []).map((
      command,
    ) => [command.checkId, command.argv.join(" ")]),
  );
  const baseRuns = await readBaseTestRuns(
    transaction,
    organizationId,
    (judged?.facts ?? []).map((fact) => fact.checkRunId),
  );
  return {
    revision,
    candidateHeadSha: evaluation.candidate?.headSha ?? null,
    checksBlocked: judged?.verdict.blocked ?? true,
    checks: judged === null
      ? []
      : checksOf(judged.verdict, exitCodes, commands, baseRuns),
    review: reviewOf(evaluation.review, runId),
  };
}

export async function readVerificationBrief(
  transaction: PgTransactionClient,
  input: {
    readonly organizationId: string;
    readonly runId: string;
    readonly revision: string;
    readonly tools: readonly string[];
  },
): Promise<
  { prompt: string; description: string; gaps: readonly string[] }
> {
  const evidence = await readVerificationEvidence(transaction, input);
  return {
    prompt: verificationEvidencePrompt(evidence, input.tools),
    description: pullRequestEvidencePrompt(evidence),
    gaps: verificationEvidenceGaps(evidence),
  };
}
