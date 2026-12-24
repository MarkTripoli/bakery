import { z } from "zod";
import { fieldIssue, refuseFields } from "../../platform/refusal.ts";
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

function rejectDispute(
  index: number,
  field: "fingerprint" | "evidence",
  subReason: string,
  message: string,
): never {
  return refuseFields(
    [fieldIssue(["result", "disputes", index, field], message)],
    { reason: REPAIR_REPORT_INVALID_REASON, subReason },
  );
}

export function readRepairReport(
  jobInput: unknown,
  resultPayload: unknown,
): RepairReport {
  const input = RepairJobInputSchema.parse(jobInput);
  const claim = RepairClaimSchema.parse(resultPayload);
  const given = new Set(input.findings.map(({ fingerprint }) => fingerprint));
  const disputes = new Map<string, string>();
  for (
    const [index, { fingerprint, evidence }] of (claim.disputes ?? [])
      .entries()
  ) {
    if (!given.has(fingerprint)) {
      rejectDispute(
        index,
        "fingerprint",
        "dispute_unknown_finding",
        "must be a finding the repair was given",
      );
    }
    if (disputes.has(fingerprint)) {
      rejectDispute(
        index,
        "fingerprint",
        "dispute_duplicate",
        "must be disputed only once",
      );
    }
    if (!isReportText(evidence, REVIEW_FINDING_DETAIL_MAX_LENGTH)) {
      rejectDispute(
        index,
        "evidence",
        "dispute_evidence_invalid",
        `must be non-blank text of at most ${REVIEW_FINDING_DETAIL_MAX_LENGTH} characters`,
      );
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
