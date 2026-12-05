import { z } from "zod";
import { StandardError } from "@bakery/contracts/http";
import { REVIEW_FINDING_DETAIL_MAX_LENGTH } from "@bakery/contracts/review-evidence";
import { isReportText, ReportFindingSchema } from "../review-loop/findings.ts";

export const REPAIR_REPORT_INVALID_REASON = "repair_report_invalid";

const RepairJobInputSchema = z.object({
  revision: z.string().describe("Commit the repair started from."),
  findings: z.array(ReportFindingSchema).describe(
    "Blocking review findings the repair was given.",
  ),
  failedChecks: z.array(
    z.object({
      checkId: z.string().describe("Required check that did not pass."),
    }).describe("One failed check the repair was given."),
  ).describe("Required checks that did not pass on the repaired commit."),
}).describe("The admitted repair input, as far as its fix report reads it.");

const RepairClaimSchema = z.object({
  headSha: z.string().describe("Commit the repair left behind."),
  disputes: z.array(
    z.object({
      fingerprint: z.string().describe("Finding the repair disputes."),
      evidence: z.string().describe("Why the repair says it is not a problem."),
    }).strict().describe("One finding the repair disputes."),
  ).optional().describe("Findings disputed; every other one is claimed fixed."),
}).describe("What a completed repair claims about its findings.");

export type RepairReport = Readonly<{
  revision: string;
  headSha: string;
  findings: readonly Readonly<
    z.output<typeof ReportFindingSchema> & { disputedBecause: string | null }
  >[];
  failedCheckIds: readonly string[];
}>;

function reject(subReason: string): never {
  throw new StandardError({
    code: "VALIDATION_FAILED",
    params: { reason: REPAIR_REPORT_INVALID_REASON, subReason },
  });
}

export function readRepairReport(
  jobInput: unknown,
  resultPayload: unknown,
): RepairReport {
  const input = RepairJobInputSchema.parse(jobInput);
  const claim = RepairClaimSchema.parse(resultPayload);
  const given = new Set(input.findings.map(({ fingerprint }) => fingerprint));
  const disputes = new Map<string, string>();
  for (const { fingerprint, evidence } of claim.disputes ?? []) {
    if (!given.has(fingerprint)) reject("dispute_unknown_finding");
    if (disputes.has(fingerprint)) reject("dispute_duplicate");
    if (!isReportText(evidence, REVIEW_FINDING_DETAIL_MAX_LENGTH)) {
      reject("dispute_evidence_invalid");
    }
    disputes.set(fingerprint, evidence);
  }
  return {
    revision: input.revision,
    headSha: claim.headSha,
    findings: input.findings.map((finding) => ({
      ...finding,
      disputedBecause: disputes.get(finding.fingerprint) ?? null,
    })),
    failedCheckIds: input.failedChecks.map(({ checkId }) => checkId),
  };
}
