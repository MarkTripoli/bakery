import { test } from "node:test";
import { assert } from "../helpers/assert.ts";
import { workerActionOutputSchema } from "../../packages/contracts/src/contracts.ts";
import {
  assembleReviewReport,
  PLAN_QUESTION_CATEGORY,
  PLAN_QUESTION_TITLE,
  type ReviewerFinding,
  withPlanQuestionsNonBlocking,
} from "../../apps/worker/src/review-report.ts";
import { reviewPrompt } from "../../apps/worker/src/reviewer.ts";
import {
  answer,
  modelFinding,
  withReview,
} from "../helpers/review-repair/worker-reviewer-cases.ts";
import {
  completed,
  reviewAssignment,
} from "../helpers/review-repair/worker-fixtures.ts";

const identity = {
  sessionId: "11111111-1111-4111-8111-111111111111",
  headSha: "b".repeat(40),
  baseSha: "a".repeat(40),
  policyDigest: "c".repeat(64),
};

function finding(
  severity: ReviewerFinding["severity"],
  category: string,
  title: string,
): ReviewerFinding {
  return {
    severity,
    category,
    title,
    path: "apps/web/src/page.ts",
    line: 3,
    detail: "The plan places the fix in the worker, not in apps/web.",
  };
}

const planQuestion = (severity: ReviewerFinding["severity"]) =>
  finding(severity, PLAN_QUESTION_CATEGORY, PLAN_QUESTION_TITLE);

const inPlan = (severity: ReviewerFinding["severity"]) =>
  finding(severity, "correctness", "Missing error handling");

async function assembled(findings: readonly ReviewerFinding[]) {
  const result = await assembleReviewReport(
    identity,
    withPlanQuestionsNonBlocking(findings),
  );
  assert(result.status === "ok");
  return result.report;
}

test("the review prompt tells the reviewer to mark plan-contradicting findings as plan questions (#2392)", () => {
  const prompt = reviewPrompt({
    revision: identity.headSha,
    baseSha: identity.baseSha,
    evidence: [],
    rules: [],
    stat: "",
    diff: "",
    diffTruncated: false,
    removedSymlinks: 0,
    boundary: "x",
  });
  assert(prompt.includes(`"${PLAN_QUESTION_CATEGORY}"`));
  assert(prompt.includes(`"${PLAN_QUESTION_TITLE}"`));
  assert(
    prompt.includes(
      "every acceptance criterion in the brief and the plan, the same criteria the final verification checks",
    ),
  );
});

test("a blocker or major plan question is non-blocking and does not send the run to repair (#2392)", async () => {
  for (const severity of ["blocker", "major"] as const) {
    const report = await assembled([planQuestion(severity)]);
    assert(report.findings.length === 1);
    assert(report.findings[0]?.severity === "note");
    assert(report.findings[0]?.blocking === false);
    assert(report.blockingFindings === 0);
  }
});

test("the reviewer executor reports a blocker plan question as a non-blocking note (#2392)", () =>
  withReview(
    answer([
      modelFinding({
        severity: "blocker",
        category: PLAN_QUESTION_CATEGORY,
        title: PLAN_QUESTION_TITLE,
      }),
    ]),
    async ({ rig, review }) => {
      const report = completed(
        await review.execute(
          reviewAssignment(rig.repository, rig.profile),
          new AbortController().signal,
        ),
      );
      const findings = report.findings as Array<Record<string, unknown>>;
      assert(findings.length === 1);
      assert(findings[0]?.severity === "note");
      assert(findings[0]?.blocking === false);
      assert(report.blockingFindings === 0);
    },
  ));

test("a finding inside the plan stays blocking (#2392)", async () => {
  const report = await assembled([inPlan("major")]);
  assert(report.findings[0]?.severity === "major");
  assert(report.findings[0]?.blocking === true);
  assert(report.blockingFindings === 1);
});

test("a plan question next to an in-plan blocker leaves only the blocker blocking (#2392)", async () => {
  const report = await assembled([planQuestion("blocker"), inPlan("blocker")]);
  assert(report.findings.length === 2);
  assert(report.blockingFindings === 1);
  assert(report.findings.filter((entry) => entry.blocking).length === 1);
});

test("a report with a plan question passes the review.independent output contract (#2392)", async () => {
  const report = await assembled([planQuestion("blocker")]);
  assert(
    workerActionOutputSchema("review.independent").safeParse(report).success,
  );
});
