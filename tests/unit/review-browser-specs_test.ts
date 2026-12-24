import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PgTransactionClient } from "@bakery/persistence";
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "../helpers/assert.ts";
import {
  BROWSER_SPEC_FILE_LIMIT,
  type BrowserSpecRun,
  type BrowserSpecRunner,
  browserSpecStatusReport,
  browserSpecVerdicts,
  reportedBrowserSpecVerdicts,
} from "../../apps/worker/src/check-browser-specs.ts";
import {
  BROWSER_SPEC_FAILED_TITLE,
  BROWSER_SPEC_FINDINGS_MAX,
  BROWSER_SPEC_NOT_RUN_TITLE,
  BROWSER_SPEC_OPERATOR_RUN_REST_TITLE,
  BROWSER_SPEC_OPERATOR_RUN_TITLE,
  BROWSER_SPEC_REST_TITLE,
  browserSpecCheckPrompt,
  browserSpecFindings,
  reviewedBrowserSpecVerdicts,
  reviewedCheckOutputs,
  withBrowserSpecFindings,
} from "../../apps/worker/src/review-browser-specs.ts";
import { assembleReviewReport } from "../../apps/worker/src/review-report.ts";
import { withReviewedCheckEvidenceSlots } from "../../apps/server/src/modules/workflow-adapter/step-context-inputs.ts";
import {
  CHECK_EVIDENCE_SCHEMA,
  REVIEWED_CHECK_EVIDENCE_SLOT_PREFIX,
} from "../../packages/contracts/src/check-evidence.ts";
import {
  committedScratch,
  disposeRun,
  evidenceOf,
  runCheckExecutor,
  sh,
} from "../helpers/deterministic-checks/runner-fixture.ts";

const REVIEWED = REVIEWED_CHECK_EVIDENCE_SLOT_PREFIX;
const TASKS = "apps/web/tests/tasks.spec.ts";
const MENU = "apps/web/tests/menu.spec.ts";
const SUITE = [...sh('echo "suite ran"'), "tests/unit/"];
const IDENTITY = {
  sessionId: "00000000-0000-4000-8000-0000000000c3",
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
  policyDigest: "c".repeat(64),
};

function browserRun(overrides: Partial<BrowserSpecRun>): BrowserSpecRun {
  return {
    outcome: "passed",
    exitCode: 0,
    timedOut: false,
    failing: [],
    report: "",
    durationMs: 0,
    ...overrides,
  };
}

function fixedRunner(run: BrowserSpecRun): BrowserSpecRunner {
  return { run: () => Promise.resolve(run) };
}

test("each changed spec gets the status its browser run gave it", () => {
  const changed = [MENU, TASKS, "apps/web/src/pages/Tasks.tsx"];
  assertEquals(browserSpecVerdicts(changed, null, true), [
    { spec: MENU, status: "not run" },
    { spec: TASKS, status: "not run" },
  ]);
  assertEquals(browserSpecVerdicts(changed, null, false), [
    { spec: MENU, status: "operator run" },
    { spec: TASKS, status: "operator run" },
  ]);
  assertEquals(browserSpecVerdicts(changed, browserRun({}), true), [
    { spec: MENU, status: "passed" },
    { spec: TASKS, status: "passed" },
  ]);
  assertEquals(
    browserSpecVerdicts(
      changed,
      browserRun({ outcome: "failed", exitCode: 1, failing: [TASKS] }),
      true,
    ),
    [{ spec: MENU, status: "passed" }, { spec: TASKS, status: "failed" }],
  );
  assertEquals(
    browserSpecVerdicts(
      changed,
      browserRun({ outcome: "failed", exitCode: 7, failing: [] }),
      true,
    ),
    [{ spec: MENU, status: "failed" }, { spec: TASKS, status: "failed" }],
  );
  assertEquals(
    browserSpecVerdicts(
      changed,
      browserRun({ outcome: "stack_unavailable" }),
      true,
    ),
    [
      { spec: MENU, status: "operator run" },
      { spec: TASKS, status: "operator run" },
    ],
  );
});

test("specs past the run limit are reported as operator-run", () => {
  const many = Array.from(
    { length: BROWSER_SPEC_FILE_LIMIT + 1 },
    (_, index) => `apps/web/tests/s${String(index).padStart(3, "0")}.spec.ts`,
  );
  const verdicts = browserSpecVerdicts(many, browserRun({}), true);
  assertEquals(verdicts.length, BROWSER_SPEC_FILE_LIMIT + 1);
  assertEquals(verdicts.at(-1)!.status, "operator run");
  assert(verdicts.slice(0, -1).every(({ status }) => status === "passed"));
});

test("the status lines read back as the verdicts, the last line for a spec winning", () => {
  const report = browserSpecStatusReport([
    { spec: TASKS, status: "passed" },
    { spec: MENU, status: "not run" },
  ]);
  assertEquals(
    report,
    `[bakery] changed browser spec passed: ${TASKS}\n[bakery] changed browser spec not run: ${MENU}\n`,
  );
  assertEquals(
    reportedBrowserSpecVerdicts(
      `[bakery] changed browser spec passed: ${MENU}\n[bakery] 1 changed browser spec not run: this worker has no browser stack\n[bakery] changed browser spec passed: apps/web/tests/../x.spec.ts\n${report}`,
    ),
    [{ spec: TASKS, status: "passed" }, { spec: MENU, status: "not run" }],
  );
});

test("a pass from any check overrides an operator-run mark", () => {
  const marked = browserSpecStatusReport([
    { spec: TASKS, status: "operator run" },
  ]);
  const passed = browserSpecStatusReport([{ spec: TASKS, status: "passed" }]);
  for (const outputs of [[marked, passed], [passed, marked]]) {
    assertEquals(reviewedBrowserSpecVerdicts([TASKS], outputs), [
      { spec: TASKS, status: "passed" },
    ]);
  }
});

test("operator-run specs fold apart from blocking specs and stay minor", () => {
  const verdicts = Array.from(
    { length: BROWSER_SPEC_FINDINGS_MAX + 2 },
    (_, index) => ({
      spec: `apps/web/tests/s${String(index).padStart(3, "0")}.spec.ts`,
      status: "operator run" as const,
    }),
  );
  const findings = browserSpecFindings([
    ...verdicts,
    { spec: TASKS, status: "failed" },
  ]);
  assertEquals(findings.length, BROWSER_SPEC_FINDINGS_MAX + 2);
  assertEquals(findings[0]!.severity, "major");
  assert(findings.slice(1).every(({ severity }) => severity === "minor"));
  assertEquals(findings.at(-1)!.title, BROWSER_SPEC_OPERATOR_RUN_REST_TITLE);
  assertStringIncludes(findings.at(-1)!.detail, "2 more Playwright specs");
});

test("the review counts a changed spec no check reported as operator-run and the worst report wins", () => {
  const verdicts = reviewedBrowserSpecVerdicts(
    [TASKS, MENU, "apps/web/tests/new.spec.ts", "src/code.ts"],
    [
      browserSpecStatusReport([
        { spec: TASKS, status: "passed" },
        { spec: MENU, status: "passed" },
      ]),
      browserSpecStatusReport([{ spec: MENU, status: "failed" }]),
    ],
  );
  assertEquals(verdicts, [
    { spec: MENU, status: "failed" },
    { spec: "apps/web/tests/new.spec.ts", status: "operator run" },
    { spec: TASKS, status: "passed" },
  ]);
});

test("a covering spec a check reported failed is a checks finding although the spec is unchanged", () => {
  const verdicts = reviewedBrowserSpecVerdicts(
    ["apps/web/src/pages/Tasks.tsx"],
    [browserSpecStatusReport([{ spec: TASKS, status: "failed" }])],
  );
  assertEquals(verdicts, [{ spec: TASKS, status: "failed" }]);
  assertEquals(
    browserSpecFindings(verdicts).map(({ category, title, path }) => ({
      category,
      title,
      path,
    })),
    [{
      category: "checks",
      title: BROWSER_SPEC_FAILED_TITLE,
      path: TASKS,
    }],
  );
});

test("a changed spec that did not run or failed is a blocking finding and fails the review", async () => {
  const verdicts = [
    { spec: MENU, status: "failed" },
    { spec: TASKS, status: "not run" },
    { spec: "apps/web/tests/ok.spec.ts", status: "passed" },
  ] as const;
  const findings = browserSpecFindings(verdicts);
  assertEquals(
    findings.map(({ path, title, severity, line }) => ({
      path,
      title,
      severity,
      line,
    })),
    [
      {
        path: MENU,
        title: BROWSER_SPEC_FAILED_TITLE,
        severity: "major",
        line: null,
      },
      {
        path: TASKS,
        title: BROWSER_SPEC_NOT_RUN_TITLE,
        severity: "major",
        line: null,
      },
    ],
  );
  const assembled = await assembleReviewReport(
    IDENTITY,
    withBrowserSpecFindings([], verdicts),
  );
  assert(assembled.status === "ok");
  assertEquals(assembled.report.blockingFindings, 2);
  assertStringIncludes(
    browserSpecCheckPrompt(verdicts)!,
    `not run: ${TASKS}`,
  );
});

test("specs that all passed add no finding and say so in the prompt", async () => {
  const verdicts = [{ spec: TASKS, status: "passed" }] as const;
  assertEquals(browserSpecFindings(verdicts), []);
  assertStringIncludes(browserSpecCheckPrompt(verdicts)!, "passed");
  assertEquals(browserSpecCheckPrompt([]), undefined);
  const assembled = await assembleReviewReport(
    IDENTITY,
    withBrowserSpecFindings([], verdicts),
  );
  assert(assembled.status === "ok");
  assertEquals(assembled.report.blockingFindings, 0);
});

test("many unproven specs fold into one more finding so the report still fits", async () => {
  const verdicts = Array.from(
    { length: BROWSER_SPEC_FINDINGS_MAX + 5 },
    (_, index) => ({
      spec: `apps/web/tests/s${String(index).padStart(3, "0")}.spec.ts`,
      status: "not run" as const,
    }),
  );
  const findings = browserSpecFindings(verdicts);
  assertEquals(findings.length, BROWSER_SPEC_FINDINGS_MAX + 1);
  assertEquals(findings.at(-1)!.title, BROWSER_SPEC_REST_TITLE);
  assertStringIncludes(findings.at(-1)!.detail, "5 more changed");
  assert(findings.every(({ detail }) => detail.length <= 500));
  const assembled = await assembleReviewReport(IDENTITY, findings);
  assertEquals(assembled.status, "ok");
});

test("the reviewer reads check output only from its reviewed-check inputs", async () => {
  const contextDir = await mkdtemp(join(tmpdir(), "bakery-review-specs-"));
  try {
    await mkdir(join(contextDir, "inputs"), { recursive: true });
    const evidence = (stdout: string) =>
      JSON.stringify({
        schema: CHECK_EVIDENCE_SCHEMA,
        checkId: "test",
        stdout,
        stderr: "",
      });
    await writeFile(
      join(contextDir, "inputs", "reviewed.json"),
      evidence("reviewed output"),
    );
    await writeFile(
      join(contextDir, "inputs", "brief.json"),
      evidence("brief output"),
    );
    await writeFile(join(contextDir, "inputs", "broken.json"), "{");
    const entry = (slot: string, path: string) => ({
      slot,
      path,
      digest: "0".repeat(64),
      sizeBytes: 1,
      mediaType: "application/json",
    });
    const outputs = await reviewedCheckOutputs(contextDir, {
      runId: "job",
      stepKey: "harness",
      goal: "Review.",
      outputs: [],
      contextDir,
      outputDir: contextDir,
      inputs: [
        entry(`${REVIEWED}1`, "inputs/reviewed.json"),
        entry("brief", "inputs/brief.json"),
        entry(`${REVIEWED}2`, "inputs/broken.json"),
        entry(`${REVIEWED}3`, "inputs/missing.json"),
      ],
    });
    assertEquals(outputs, ["reviewed output"]);
    assertEquals(await reviewedCheckOutputs(undefined, undefined), []);
  } finally {
    await rm(contextDir, { recursive: true, force: true });
  }
});

test("a review step pins the evidence of the checks it reviews", async () => {
  const organizationId = "00000000-0000-4000-8000-000000000001";
  const runId = "00000000-0000-4000-8000-000000000002";
  const checkRunId = "00000000-0000-4000-8000-000000000003";
  const evidenceVersionId = "00000000-0000-4000-8000-000000000004";
  const calls: unknown[][] = [];
  const transaction = {
    query: (_sql: string, values: unknown[]) => {
      calls.push(values);
      return Promise.resolve({
        rows: [{
          id: checkRunId,
          check_id: "test",
          evidence_version_id: evidenceVersionId,
        }],
      });
    },
  } as unknown as PgTransactionClient;
  const declared = [{ slot: "brief", value: "x" }];
  assertEquals(
    await withReviewedCheckEvidenceSlots(transaction, {
      organizationId,
      runId,
      action: "review.independent",
      input: { evidence: [checkRunId, "not-a-uuid"] },
      declared,
    }),
    [...declared, {
      slot: `${REVIEWED_CHECK_EVIDENCE_SLOT_PREFIX}1`,
      value: evidenceVersionId,
      fileName: "test.json",
    }],
  );
  assertEquals(calls, [[organizationId, runId, [checkRunId]]]);
  assertEquals(
    await withReviewedCheckEvidenceSlots(transaction, {
      organizationId,
      runId,
      action: "harness.repair",
      input: { evidence: [checkRunId] },
      declared,
    }),
    declared,
  );
  assertEquals(calls.length, 1);
});

async function assertMarkedOperatorRun(stdout: string): Promise<void> {
  assertStringIncludes(
    stdout,
    `[bakery] changed browser spec operator run: ${TASKS}`,
  );
  for (let round = 0; round < 2; round += 1) {
    const verdicts = reviewedBrowserSpecVerdicts([TASKS], [stdout]);
    assertEquals(verdicts, [{ spec: TASKS, status: "operator run" }]);
    const findings = browserSpecFindings(verdicts);
    assertEquals(
      findings.map(({ title, severity }) => ({ title, severity })),
      [{ title: BROWSER_SPEC_OPERATOR_RUN_TITLE, severity: "minor" }],
    );
    const assembled = await assembleReviewReport(IDENTITY, findings);
    assert(assembled.status === "ok");
    assertEquals(assembled.report.blockingFindings, 0);
    const prompt = browserSpecCheckPrompt(verdicts)!;
    assertStringIncludes(prompt, `operator run: ${TASKS}`);
    assertStringIncludes(prompt, "Do not raise any finding");
    assert(!prompt.includes("check failed"));
  }
}

test("a web spec change checked without a browser stack is marked operator-run and never blocks", async () => {
  const scratchRepo = await committedScratch({ [TASKS]: "spec\n" });
  const run = await runCheckExecutor({
    scratch: scratchRepo,
    commands: [{ id: "test", argv: SUITE }],
  });
  try {
    await assertMarkedOperatorRun(evidenceOf(run.publications, "test").stdout);
  } finally {
    await disposeRun(run);
  }
});

test("a check whose browser stack was unavailable marks the spec operator-run", async () => {
  const scratchRepo = await committedScratch({ [TASKS]: "spec\n" });
  const run = await runCheckExecutor({
    scratch: scratchRepo,
    commands: [{ id: "test", argv: SUITE }],
    browserSpecs: fixedRunner(
      browserRun({ outcome: "stack_unavailable", exitCode: null }),
    ),
  });
  try {
    await assertMarkedOperatorRun(evidenceOf(run.publications, "test").stdout);
  } finally {
    await disposeRun(run);
  }
});

test("a spec skipped because the test lane failed still blocks the review", async () => {
  const scratchRepo = await committedScratch({ [TASKS]: "spec\n" });
  const run = await runCheckExecutor({
    scratch: scratchRepo,
    commands: [{ id: "test", argv: [...sh("exit 1"), "tests/unit/"] }],
    browserSpecs: fixedRunner(browserRun({})),
  });
  try {
    const stdout = evidenceOf(run.publications, "test").stdout;
    const verdicts = reviewedBrowserSpecVerdicts([TASKS], [stdout]);
    assertEquals(verdicts, [{ spec: TASKS, status: "not run" }]);
    assertEquals(
      browserSpecFindings(verdicts).map(({ severity }) => severity),
      ["major"],
    );
  } finally {
    await disposeRun(run);
  }
});

test("a check whose browser run failed a spec names it failed and passes the others", async () => {
  const scratchRepo = await committedScratch({
    [TASKS]: "spec\n",
    [MENU]: "spec\n",
  });
  const run = await runCheckExecutor({
    scratch: scratchRepo,
    commands: [{ id: "test", argv: SUITE }],
    browserSpecs: fixedRunner(
      browserRun({ outcome: "failed", exitCode: 1, failing: [TASKS] }),
    ),
  });
  try {
    const stdout = evidenceOf(run.publications, "test").stdout;
    assertStringIncludes(
      stdout,
      `[bakery] changed browser spec failed: ${TASKS}`,
    );
    assertStringIncludes(
      stdout,
      `[bakery] changed browser spec passed: ${MENU}`,
    );
  } finally {
    await disposeRun(run);
  }
});

test("a check whose browser run passed lets the review pass the specs", async () => {
  const scratchRepo = await committedScratch({ [TASKS]: "spec\n" });
  const run = await runCheckExecutor({
    scratch: scratchRepo,
    commands: [{ id: "test", argv: SUITE }],
    browserSpecs: fixedRunner(browserRun({})),
  });
  try {
    const stdout = evidenceOf(run.publications, "test").stdout;
    assertEquals(
      browserSpecFindings(reviewedBrowserSpecVerdicts([TASKS], [stdout])),
      [],
    );
  } finally {
    await disposeRun(run);
  }
});
