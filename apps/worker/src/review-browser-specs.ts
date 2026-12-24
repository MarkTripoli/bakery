import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { REVIEWED_CHECK_EVIDENCE_SLOT_PREFIX } from "../../../packages/contracts/src/check-evidence.ts";
import {
  type BrowserSpecStatus,
  type BrowserSpecVerdict,
  changedBrowserSpecs,
  reportedBrowserSpecVerdicts,
} from "./check-browser-specs.ts";
import type { ContextDocument } from "./context-document.ts";
import { readCheckEvidence } from "./repair-check-output.ts";
import type { ReviewerFinding } from "./review-report.ts";

export const BROWSER_SPEC_FINDING_CATEGORY = "checks";
export const BROWSER_SPEC_FAILED_TITLE = "Changed browser spec failed";
export const BROWSER_SPEC_NOT_RUN_TITLE = "Changed browser spec not run";
export const BROWSER_SPEC_REST_TITLE = "More changed browser specs not proven";
export const BROWSER_SPEC_OPERATOR_RUN_TITLE = "Browser spec is operator-run";
export const BROWSER_SPEC_OPERATOR_RUN_REST_TITLE =
  "More browser specs are operator-run";
export const BROWSER_SPEC_FINDINGS_MAX = 10;

const FINDING_DETAIL_MAX = 500;

const STATUS_RANK: Readonly<Record<BrowserSpecStatus, number>> = {
  failed: 0,
  "not run": 1,
  passed: 2,
  "operator run": 3,
};

export function reviewedBrowserSpecVerdicts(
  changedPaths: readonly string[],
  checkOutputs: readonly string[],
): readonly BrowserSpecVerdict[] {
  const reported = new Map<string, BrowserSpecStatus>();
  for (const output of checkOutputs) {
    for (const { spec, status } of reportedBrowserSpecVerdicts(output)) {
      const known = reported.get(spec);
      if (known === undefined || STATUS_RANK[status] < STATUS_RANK[known]) {
        reported.set(spec, status);
      }
    }
  }
  const specs = [
    ...new Set([...changedBrowserSpecs(changedPaths), ...reported.keys()]),
  ].sort();
  return specs.map((spec) => ({
    spec,
    status: reported.get(spec) ?? "operator run",
  }));
}

export async function reviewedCheckOutputs(
  contextDir: string | undefined,
  document: ContextDocument | undefined,
): Promise<readonly string[]> {
  if (contextDir === undefined || document === undefined) return [];
  const outputs: string[] = [];
  for (const input of document.inputs) {
    if (
      input.inFolder === true ||
      !input.slot.startsWith(REVIEWED_CHECK_EVIDENCE_SLOT_PREFIX)
    ) continue;
    const bytes = await readFile(join(contextDir, input.path)).catch(() =>
      undefined
    );
    const evidence = bytes === undefined ? null : readCheckEvidence(bytes);
    if (evidence !== null) outputs.push(evidence.stdout);
  }
  return outputs;
}

function clipped(text: string): string {
  return text.length <= FINDING_DETAIL_MAX
    ? text
    : `${text.slice(0, FINDING_DETAIL_MAX - 3)}...`;
}

function blocksReview({ status }: BrowserSpecVerdict): boolean {
  return status === "failed" || status === "not run";
}

function isOperatorRun({ status }: BrowserSpecVerdict): boolean {
  return status === "operator run";
}

function operatorRunFinding(verdict: BrowserSpecVerdict): ReviewerFinding {
  return {
    severity: "minor",
    category: BROWSER_SPEC_FINDING_CATEGORY,
    title: BROWSER_SPEC_OPERATOR_RUN_TITLE,
    path: verdict.spec,
    line: null,
    detail:
      "The run's checks cannot execute this Playwright spec, so an operator must run it. No code change is needed.",
  };
}

function blockingFinding(verdict: BrowserSpecVerdict): ReviewerFinding {
  const failed = verdict.status === "failed";
  return {
    severity: "major",
    category: BROWSER_SPEC_FINDING_CATEGORY,
    title: failed ? BROWSER_SPEC_FAILED_TITLE : BROWSER_SPEC_NOT_RUN_TITLE,
    path: verdict.spec,
    line: null,
    detail: failed
      ? "Bakery's checks ran this changed Playwright spec and it failed. Fix the spec or the code it covers so it passes in the run's checks."
      : "Bakery's checks did not run this changed Playwright spec, so nothing shows that it passes. The run's checks must run it against a browser stack and it must pass.",
  };
}

type FindingGroup = {
  readonly finding: (verdict: BrowserSpecVerdict) => ReviewerFinding;
  readonly severity: ReviewerFinding["severity"];
  readonly restTitle: string;
  readonly restSummary: string;
};

const BLOCKING_GROUP: FindingGroup = {
  finding: blockingFinding,
  severity: "major",
  restTitle: BROWSER_SPEC_REST_TITLE,
  restSummary:
    "more changed Playwright specs did not run or failed in Bakery's checks",
};

const OPERATOR_RUN_GROUP: FindingGroup = {
  finding: operatorRunFinding,
  severity: "minor",
  restTitle: BROWSER_SPEC_OPERATOR_RUN_REST_TITLE,
  restSummary: "more Playwright specs are operator-run and need no code change",
};

function foldedFindings(
  verdicts: readonly BrowserSpecVerdict[],
  group: FindingGroup,
): ReviewerFinding[] {
  const listed = verdicts.slice(0, BROWSER_SPEC_FINDINGS_MAX).map(
    group.finding,
  );
  const rest = verdicts.slice(BROWSER_SPEC_FINDINGS_MAX);
  if (rest.length === 0) return listed;
  return [...listed, {
    severity: group.severity,
    category: BROWSER_SPEC_FINDING_CATEGORY,
    title: group.restTitle,
    path: rest[0]!.spec,
    line: null,
    detail: clipped(
      `${rest.length} ${group.restSummary}: ${
        rest.map(({ spec }) => spec).join(", ")
      }`,
    ),
  }];
}

export function browserSpecFindings(
  verdicts: readonly BrowserSpecVerdict[],
): ReviewerFinding[] {
  return [
    ...foldedFindings(verdicts.filter(blocksReview), BLOCKING_GROUP),
    ...foldedFindings(verdicts.filter(isOperatorRun), OPERATOR_RUN_GROUP),
  ];
}

export function withBrowserSpecFindings(
  findings: readonly ReviewerFinding[],
  verdicts: readonly BrowserSpecVerdict[],
): ReviewerFinding[] {
  return [...browserSpecFindings(verdicts), ...findings];
}

export function browserSpecCheckPrompt(
  verdicts: readonly BrowserSpecVerdict[],
): string | undefined {
  if (verdicts.length === 0) return undefined;
  if (verdicts.every(({ status }) => status === "passed")) {
    return "Bakery's deterministic browser spec check passed: every changed Playwright spec ran and passed in the run's checks.";
  }
  const outcome = verdicts.some(blocksReview) ? "failed and" : "ran and";
  const operatorRunRule = verdicts.some(isOperatorRun)
    ? "\nThe run's checks cannot execute the specs marked operator run; an operator runs them. Do not raise any finding asking for them to be run."
    : "";
  return `Bakery's deterministic browser spec check ${outcome} reports these changed Playwright specs itself, so do not repeat them as findings:\n${
    verdicts.map(({ spec, status }) => `${status}: ${spec}`).join("\n")
  }${operatorRunRule}`;
}
