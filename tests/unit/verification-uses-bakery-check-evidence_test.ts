import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  evidenceRefusal,
  evidenceTableRows,
  renderEvidenceTable,
} from "../../packages/contracts/src/evidence-table.ts";
import {
  evidenceInputOf,
  type VerificationEvidence,
  verificationEvidenceGaps,
  pullRequestEvidencePrompt,
  verificationEvidencePrompt,
} from "../../apps/server/src/modules/delivery/verification-evidence.ts";
import {
  overruledVerificationReason,
  recordsFromRows,
} from "../../apps/server/src/modules/workflow-adapter/plan-state.ts";
import { deliverTemplateDefinition } from "../../packages/contracts/src/deliver-templates.ts";
import { stepOutputKind } from "../../packages/contracts/src/workflow-compiler/mod.ts";
import { compileWorkflowDocumentDetailed } from "../../packages/contracts/src/workflow-compiler/compile.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";

const HEAD = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const TOOLS = ["Read", "Grep", "Glob"] as const;

function passing(revision = HEAD): VerificationEvidence {
  return {
    revision,
    candidateHeadSha: HEAD,
    checksBlocked: false,
    checks: ["install", "format", "lint", "typecheck"].map((checkId) => ({
      checkId,
      mode: "require",
      status: "passed",
      reason: "passed",
      exitCode: 0,
      blocking: false,
    })),
    review: {
      headSha: HEAD,
      status: "approved",
      blockingFindings: 0,
      notedFindings: 0,
    },
  };
}

test("a non-blocking finding is passed on and does not block verification", () => {
  const evidence: VerificationEvidence = {
    ...passing(),
    review: {
      headSha: HEAD,
      status: "approved",
      blockingFindings: 0,
      notedFindings: 1,
    },
  };
  assertEquals(verificationEvidenceGaps(evidence), []);
  assert(
    verificationEvidencePrompt(evidence, TOOLS).includes(
      `Independent review at ${HEAD}: approved, 0 blocking findings, 1 non-blocking findings`,
    ),
  );
});

test("passing Bakery checks and an approved review at the same head let verification pass without running them", () => {
  const evidence = passing();
  assertEquals(verificationEvidenceGaps(evidence), []);
  const prompt = verificationEvidencePrompt(evidence, TOOLS);
  assert(prompt.includes("You have only these tools: Read, Grep, Glob."));
  assert(prompt.includes(`Bakery already ran its checks`));
  assert(
    prompt.includes(
      "- typecheck (require): passed, reason passed, exit code 0",
    ),
  );
  assert(
    prompt.includes(
      `Independent review at ${HEAD}: approved, 0 blocking findings`,
    ),
  );
  assert(prompt.includes("counts as met"));
  assert(!prompt.includes("must be changes"));
});

test("evidence recorded for another head is not met and the verdict must be changes", () => {
  const evidence = passing(OTHER);
  const gaps = verificationEvidenceGaps(evidence);
  assert(
    gaps.some((gap) =>
      gap.includes(`not the head you are checking (${OTHER})`)
    ),
  );
  assert(gaps.some((gap) => gap.includes(`no independent review of ${OTHER}`)));
  const prompt = verificationEvidencePrompt(evidence, TOOLS);
  assert(prompt.includes("So your verdict must be changes"));
  assert(!prompt.includes("counts as met"));
});

test("a required check that failed at the head is not met and the verdict must be changes", () => {
  const base = passing();
  const evidence: VerificationEvidence = {
    ...base,
    checksBlocked: true,
    checks: base.checks.map((check) =>
      check.checkId === "lint"
        ? {
          ...check,
          status: "failed",
          reason: "failed",
          exitCode: 1,
          blocking: true,
        }
        : check
    ),
  };
  assertEquals(verificationEvidenceGaps(evidence), [
    "The required check lint is failed.",
  ]);
  const prompt = verificationEvidencePrompt(evidence, TOOLS);
  assert(
    prompt.includes("- lint (require): failed, reason failed, exit code 1"),
  );
  assert(prompt.includes("So your verdict must be changes"));
});

test("no recorded checks or a review asking for changes is not met", () => {
  assert(
    verificationEvidenceGaps({ ...passing(), checks: [] })
      .length > 0,
  );
  assert(
    verificationEvidenceGaps({
      ...passing(),
      review: {
        headSha: HEAD,
        status: "changes_requested",
        blockingFindings: 2,
        notedFindings: 0,
      },
    }).length > 0,
  );
});

test("the Deliver verification step is found by its output kind", async () => {
  const { result } = await compileWorkflowDocumentDetailed(
    deliverTemplateDefinition("deliver-oneshot"),
    { catalog: defaultWorkflowCompilerCatalog() },
  );
  assert(result.ok);
  assertEquals(
    stepOutputKind(result.document, "verification"),
    "bakery-verification",
  );
  assertEquals(
    stepOutputKind(result.document, "pr_description"),
    "bakery-pr-description-repository-rules",
  );
});

function verificationStatus(gaps: unknown): unknown {
  const record = recordsFromRows([{
    stepKey: "verification",
    iteration: 0,
    status: "completed",
    output: { artifacts: [{ versionId: "v" }] },
    documentVerdict: "approve",
    verificationGaps: gaps,
  }], new Map([["verification", "verification"]])).get("verification");
  assert(record?.status === "completed");
  return (record.output as {
    outputs: { verification: { facts: { status: unknown } } };
  }).outputs.verification.facts.status;
}

test("the server records changes when the agent approves despite a failed required check", () => {
  const base = passing();
  const gaps = verificationEvidenceGaps({
    ...base,
    checksBlocked: true,
    checks: base.checks.map((check) =>
      check.checkId === "lint"
        ? { ...check, status: "failed", reason: "failed", exitCode: 1 }
        : check
    ),
  });
  assertEquals(verificationStatus(gaps), "changes");
});

test("the agent's approval stands when Bakery's evidence for the head has no gaps", () => {
  assertEquals(
    verificationStatus(verificationEvidenceGaps(passing())),
    "approve",
  );
  assertEquals(verificationStatus(undefined), "approve");
});

test("a server overrule stops the run naming each saved gap", () => {
  const gaps = verificationEvidenceGaps({
    ...passing(),
    checksBlocked: true,
    checks: passing().checks.map((check) =>
      check.checkId === "lint"
        ? { ...check, status: "failed", reason: "failed", exitCode: 1 }
        : check
    ),
    review: {
      headSha: HEAD,
      status: "changes_requested",
      blockingFindings: 1,
      notedFindings: 0,
    },
  });
  assertEquals(
    overruledVerificationReason(gaps),
    "Verification approved, but Bakery's evidence doesn't support it: The required check lint is failed; The independent review of this head asked for changes, with 1 blocking findings.",
  );
});

test("the pull request writer's evidence leaves out the routine checks its rules forbid naming", () => {
  const evidence = passing();
  const prompt = pullRequestEvidencePrompt({
    ...evidence,
    checks: [
      ...evidence.checks,
      { ...evidence.checks[0], checkId: "unit-tests" },
    ],
  });
  assert(prompt.includes("- unit-tests (require): passed"));
  for (const routine of ["install (", "format (", "lint (", "typecheck ("]) {
    assert(!prompt.includes(routine), routine);
  }
  assert(prompt.includes("out of the Evidence section"));
  assert(!prompt.includes("| install |"));
});

test("the pull request writer's input carries each shown check's command, exit code and result and the review link", () => {
  const evidence: VerificationEvidence = {
    ...passing(),
    checks: [
      {
        checkId: "unit-tests",
        command: "deno task test",
        mode: "require",
        status: "passed",
        reason: "passed",
        exitCode: 0,
        blocking: false,
      },
    ],
    review: {
      headSha: HEAD,
      status: "approved",
      blockingFindings: 0,
      notedFindings: 0,
      link: "/v1/runs/run-1/reviews#cycle-1",
    },
  };
  assertEquals(evidenceInputOf(evidence), {
    checks: [
      {
        checkId: "unit-tests",
        command: "deno task test",
        exitCode: 0,
        result: "passed",
      },
    ],
    review: {
      verdict: "approved",
      link: "/v1/runs/run-1/reviews#cycle-1",
    },
  });
  const prompt = pullRequestEvidencePrompt(evidence);
  assert(
    prompt.includes(
      "| unit-tests | `deno task test` | 0 | passed |",
    ),
  );
  assert(
    prompt.includes(
      "| independent review | none | none | [approved](/v1/runs/run-1/reviews#cycle-1) |",
    ),
  );
});

test("the evidence table has one row per check with the values copied exactly", () => {
  const input = {
    checks: [
      { checkId: "a", command: "deno task a", exitCode: 0, result: "passed" },
      { checkId: "b", command: "deno task b", exitCode: 1, result: "failed" },
    ],
    review: { verdict: "approved", link: "/v1/runs/r/reviews#c" },
  };
  assertEquals(evidenceTableRows(input), [
    "| a | `deno task a` | 0 | passed |",
    "| b | `deno task b` | 1 | failed |",
    "| independent review | none | none | [approved](/v1/runs/r/reviews#c) |",
  ]);
});

test("a body whose evidence table is the recorded table is accepted", () => {
  const input = {
    checks: [
      { checkId: "a", command: "deno task a", exitCode: 0, result: "passed" },
    ],
    review: { verdict: "approved", link: "/v1/runs/r/reviews#c" },
  };
  const body = `## Purpose\n\nx\n\n## Evidence @ abcdef1\n\n${
    renderEvidenceTable(input)
  }\n\nPreview check pending.\n\n## Verification\n\n- [ ] x`;
  assertEquals(evidenceRefusal(body, input), null);
});

test("a body that edits a row of the evidence table is refused", () => {
  const input = {
    checks: [
      { checkId: "a", command: "deno task a", exitCode: 1, result: "failed" },
    ],
    review: null,
  };
  const body = `## Evidence @ abcdef1\n\n${
    renderEvidenceTable(input).replace("failed", "passed")
  }`;
  assertEquals(
    evidenceRefusal(body, input)?.reason,
    "description_evidence_table_mismatch",
  );
});

test("a body that claims a pass with no matching result is refused", () => {
  const none = { checks: [], review: null };
  assertEquals(
    evidenceRefusal("## Evidence @ abcdef1\n\nRequired checks passed.", none)
      ?.reason,
    "description_claims_pass_without_result",
  );
  assertEquals(
    evidenceRefusal(
      "## Evidence @ abcdef1\n\nThe independent review approved.",
      none,
    )?.reason,
    "description_claims_pass_without_result",
  );
});

test("a pass claim followed by a negative word is still refused", () => {
  const input = {
    checks: [
      { checkId: "a", command: "deno task a", exitCode: 1, result: "failed" },
    ],
    review: null,
  };
  const body = `## Evidence @ abcdef1\n\n${
    renderEvidenceTable(input)
  }\n\nAll checks passed with no failures.`;
  assertEquals(
    evidenceRefusal(body, input)?.reason,
    "description_claims_pass_without_result",
  );
});

test("a body that drops the recorded evidence table is refused", () => {
  const input = {
    checks: [
      { checkId: "a", command: "deno task a", exitCode: 0, result: "passed" },
    ],
    review: null,
  };
  assertEquals(
    evidenceRefusal("## Evidence @ abcdef1\n\nNothing to show.", input)
      ?.reason,
    "description_evidence_table_mismatch",
  );
});

test("a run whose only checks are routine shows only the review row and is refused without it", () => {
  const evidence: VerificationEvidence = {
    ...passing(),
    checks: ["install", "format", "lint", "typecheck"].map((checkId) => ({
      ...passing().checks[0],
      checkId,
    })),
  };
  const input = evidenceInputOf(evidence);
  assertEquals(input.checks, []);
  assert(input.review !== null);
  assertEquals(evidenceTableRows(input).length, 1);
  assert(evidenceTableRows(input)[0].startsWith("| independent review |"));
  assertEquals(
    evidenceRefusal(
      "## Evidence @ abcdef1\n\nNothing to show.",
      input,
    )?.reason,
    "description_evidence_table_mismatch",
  );
  assertEquals(
    evidenceRefusal(
      `## Evidence @ abcdef1\n\n${renderEvidenceTable(input)}`,
      input,
    ),
    null,
  );
});

test("honest pending text is not a pass claim", () => {
  const none = { checks: [], review: null };
  assertEquals(
    evidenceRefusal("## Evidence @ abcdef1\n\nPreview check pending.", none),
    null,
  );
});

function withBaseRun(result: "failed" | "passed"): VerificationEvidence {
  return {
    ...passing(),
    checks: [{
      checkId: "unit-tests",
      mode: "require",
      status: "passed",
      reason: "verified",
      exitCode: 0,
      blocking: false,
      command: "pnpm test tests/unit/",
      baseTestRun: {
        exitCode: result === "failed" ? 1 : 0,
        result,
      },
    }],
  };
}

test("the evidence table shows the head run and the base run of the changed tests", () => {
  const input = evidenceInputOf(withBaseRun("failed"));
  assertEquals(input.checks, [
    {
      checkId: "unit-tests",
      command: "pnpm test tests/unit/",
      exitCode: 0,
      result: "passed",
    },
    {
      checkId: "unit-tests on the base commit",
      command: "pnpm test tests/unit/ <changed test files>",
      exitCode: 1,
      result: "failed on base: the changed tests prove the change",
    },
  ]);
  assert(
    !pullRequestEvidencePrompt(withBaseRun("failed")).includes("Flagged"),
  );
});

test("a changed test that passes on the base commit is flagged in the table and both prompts", () => {
  const evidence = withBaseRun("passed");
  const rows = evidenceTableRows(evidenceInputOf(evidence));
  assert(
    rows[1]!.includes(
      "| 0 | FLAGGED: passed on base, so the changed tests do not prove the change |",
    ),
  );
  const flag =
    `- Flagged: The changed tests of unit-tests pass on the base commit, so they do not prove the change.`;
  assert(pullRequestEvidencePrompt(evidence).includes(flag));
  assert(verificationEvidencePrompt(evidence, TOOLS).includes(flag));
});
