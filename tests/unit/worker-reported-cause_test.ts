import { test } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertEquals, assertStringIncludes } from "../helpers/assert.ts";
import {
  areaOf,
  changedFilesOf,
  readBriefs,
  reportedCausePaths,
  topLevelEntriesOf,
  UNFIXED_CAUSE_CATEGORY,
  UNFIXED_CAUSE_TITLE,
  unfixedCauseFindings,
} from "../../apps/worker/src/reported-cause.ts";
import {
  REPORTED_CAUSE_RULE,
  reviewPrompt,
  withUnfixedCauseFindings,
} from "../../apps/worker/src/reviewer.ts";
import { isBlockingSeverity } from "../../packages/contracts/src/review-evidence.ts";
import type { ContextDocument } from "../../apps/worker/src/context-document.ts";
import type { ReviewerFinding } from "../../apps/worker/src/review-report.ts";

const REPOSITORY_TOP_LEVEL: ReadonlySet<string> = new Set([
  "apps",
  "packages",
  "tests",
  "package.json",
]);

const WORKER_CAUSE_BRIEF = [
  "# Fix: the review passes a fix that misses the cause",
  "",
  "### Description",
  "",
  "A run handed over a change that left the bug in place, and/or failed CI.",
  "The root cause is in the worker: `apps/worker/src/reviewer.ts` never compares the change with the brief.",
  "",
  "### Technical details",
  "",
  "The preset step lists live in `apps/server/src/modules/work/`.",
  "",
  "### Acceptance criteria",
  "",
  "1. Given a fix that touches only the server, when the review runs, then it reports the cause as unfixed.",
].join("\n");

const CAUSE_SECTION_BRIEF = [
  "## Cause",
  "",
  "The lane list in packages/contracts/src/check-lanes.ts drops the rails lane.",
  "",
  "## Notes",
  "",
  "See apps/web/src/pages/runs.tsx for how it shows.",
].join("\n");

function diffOf(file: string): string {
  return [
    `diff --git a/${file} b/${file}`,
    "index 1111111..2222222 100644",
    `--- a/${file}`,
    `+++ b/${file}`,
    "@@ -1,2 +1,2 @@",
    " export const step = 1;",
    "-export const retry = false;",
    "+export const retry = true;",
  ].join("\n");
}

const SERVER_ONLY_DIFF = [
  diffOf("apps/server/src/modules/work/workflow-presets.ts"),
  diffOf("tests/unit/workflow-presets_test.ts"),
].join("\n");

const WORKER_DIFF = [
  diffOf("apps/server/src/modules/work/workflow-presets.ts"),
  diffOf("apps/worker/src/review-cause.ts"),
].join("\n");

const ENTRY = { digest: "d", sizeBytes: 1, mediaType: "text/markdown" };

function contextDocument(
  root: string,
  contextDir: string,
  inputs: ContextDocument["inputs"],
): ContextDocument {
  return {
    runId: "run",
    stepKey: "harness",
    goal: "Review.",
    outputs: [],
    contextDir,
    outputDir: root,
    inputs,
  };
}

test("the cause paths of a brief come from the sentences that report a cause", () => {
  assertEquals(
    reportedCausePaths(WORKER_CAUSE_BRIEF, REPOSITORY_TOP_LEVEL),
    ["apps/worker/src/reviewer.ts"],
  );
});

test("every path under a cause heading counts as the reported cause", () => {
  assertEquals(
    reportedCausePaths(CAUSE_SECTION_BRIEF, REPOSITORY_TOP_LEVEL),
    ["packages/contracts/src/check-lanes.ts"],
  );
});

test("a slash word that names no repository entry is no cause path", () => {
  assertEquals(
    reportedCausePaths(
      "The cause is a read/write race in the queue.",
      REPOSITORY_TOP_LEVEL,
    ),
    [],
  );
});

test("a path is grouped by its app or package", () => {
  assertEquals(areaOf("apps/worker/src/reviewer.ts"), "apps/worker");
  assertEquals(areaOf("packages/contracts/src/a.ts"), "packages/contracts");
  assertEquals(areaOf("tests/unit/a_test.ts"), "tests");
});

test("the changed files of a diff are read from its headers, not its hunks", () => {
  const diff = [
    diffOf("apps/server/src/a.ts"),
    "diff --git a/apps/old.ts b/apps/new.ts",
    "similarity index 100%",
    "rename from apps/old.ts",
    "rename to apps/new.ts",
  ].join("\n");
  assertEquals(changedFilesOf(diff).sort(), [
    "apps/new.ts",
    "apps/old.ts",
    "apps/server/src/a.ts",
  ]);
});

test("a server-only fix of a brief that reports a worker cause gets a blocking finding (#2292)", () => {
  const findings = unfixedCauseFindings({
    briefs: [WORKER_CAUSE_BRIEF],
    diff: SERVER_ONLY_DIFF,
    diffTruncated: false,
    topLevelEntries: REPOSITORY_TOP_LEVEL,
  });
  assertEquals(findings.length, 1);
  const [finding] = findings;
  assertEquals(finding!.severity, "major");
  assertEquals(isBlockingSeverity(finding!.severity), true);
  assertEquals(finding!.category, UNFIXED_CAUSE_CATEGORY);
  assertEquals(finding!.title, UNFIXED_CAUSE_TITLE);
  assertEquals(finding!.path, "apps/worker/src/reviewer.ts");
  assertEquals(finding!.line, null);
  assertStringIncludes(finding!.detail, "apps/worker");
  assertStringIncludes(finding!.detail, "apps/server, tests");
  assertStringIncludes(finding!.detail, "unfixed");
});

test("a fix that touches the area of the reported cause gets no cause finding", () => {
  assertEquals(
    unfixedCauseFindings({
      briefs: [WORKER_CAUSE_BRIEF],
      diff: WORKER_DIFF,
      diffTruncated: false,
      topLevelEntries: REPOSITORY_TOP_LEVEL,
    }),
    [],
  );
});

test("no cause finding without a reported cause, a complete diff or any change", () => {
  const base = {
    briefs: [WORKER_CAUSE_BRIEF],
    diff: SERVER_ONLY_DIFF,
    diffTruncated: false,
    topLevelEntries: REPOSITORY_TOP_LEVEL,
  };
  assertEquals(
    unfixedCauseFindings({ ...base, briefs: ["Add a button."] }),
    [],
  );
  assertEquals(unfixedCauseFindings({ ...base, briefs: [] }), []);
  assertEquals(unfixedCauseFindings({ ...base, diffTruncated: true }), []);
  assertEquals(unfixedCauseFindings({ ...base, diff: "" }), []);
});

test("the model's own cause finding replaces the deterministic one", () => {
  const deterministic = unfixedCauseFindings({
    briefs: [WORKER_CAUSE_BRIEF],
    diff: SERVER_ONLY_DIFF,
    diffTruncated: false,
    topLevelEntries: REPOSITORY_TOP_LEVEL,
  });
  const modelCopy: ReviewerFinding = {
    severity: "blocker",
    category: UNFIXED_CAUSE_CATEGORY,
    title: UNFIXED_CAUSE_TITLE,
    path: "apps/server/src/modules/work/workflow-presets.ts",
    line: null,
    detail: "The worker cause is not fixed.",
  };
  const other: ReviewerFinding = {
    severity: "minor",
    category: "correctness",
    title: "Retry flag",
    path: "apps/server/src/modules/work/workflow-presets.ts",
    line: 2,
    detail: "The retry flag changes without a test.",
  };
  assertEquals(
    withUnfixedCauseFindings([modelCopy, other], deterministic),
    [modelCopy, other],
  );
  assertEquals(
    withUnfixedCauseFindings([other], deterministic),
    [...deterministic, other],
  );
  assertEquals(withUnfixedCauseFindings([modelCopy, other], []), [
    modelCopy,
    other,
  ]);
});

test("the review prompt asks to compare the change with the reported cause", () => {
  const input = {
    revision: "b".repeat(40),
    baseSha: "a".repeat(40),
    evidence: [],
    rules: [],
    stat: "",
    diff: SERVER_ONLY_DIFF,
    diffTruncated: false,
    removedSymlinks: 0,
    boundary: "x",
  };
  const prompt = reviewPrompt(input);
  assertStringIncludes(prompt, REPORTED_CAUSE_RULE);
  assertStringIncludes(REPORTED_CAUSE_RULE, "report a blocker finding");
  assertEquals(prompt.includes("deterministic cause check"), false);
  const unfixedCause = unfixedCauseFindings({
    briefs: [WORKER_CAUSE_BRIEF],
    diff: SERVER_ONLY_DIFF,
    diffTruncated: false,
    topLevelEntries: REPOSITORY_TOP_LEVEL,
  });
  const promptWithCause = reviewPrompt({ ...input, unfixedCause });
  assertStringIncludes(promptWithCause, "blocking finding");
  assertStringIncludes(promptWithCause, unfixedCause[0]!.detail);
});

test("the briefs are read from the context inputs whose slot or kind names a brief", async () => {
  const root = await mkdtemp(join(tmpdir(), "reported-cause-"));
  try {
    const contextDir = join(root, "context");
    await mkdir(join(contextDir, "inputs"), { recursive: true });
    await writeFile(join(contextDir, "inputs", "brief.md"), WORKER_CAUSE_BRIEF);
    await writeFile(join(contextDir, "inputs", "plan.md"), "The plan.");
    await writeFile(join(contextDir, "inputs", "task.md"), CAUSE_SECTION_BRIEF);
    const document = contextDocument(root, contextDir, [
      { ...ENTRY, slot: "brief", path: "inputs/brief.md" },
      { ...ENTRY, slot: "plan", path: "inputs/plan.md", kind: "bakery.plan" },
      {
        ...ENTRY,
        slot: "task",
        path: "inputs/task.md",
        kind: "bakery.brief@1",
      },
    ]);
    assertEquals(await readBriefs(contextDir, document), [
      WORKER_CAUSE_BRIEF,
      CAUSE_SECTION_BRIEF,
    ]);
    assertEquals(await readBriefs(undefined, document), []);
    assertEquals(
      [...await topLevelEntriesOf(contextDir)].sort(),
      ["inputs"],
    );
    assertEquals(
      [...await topLevelEntriesOf(join(root, "missing"))],
      [],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an unreadable brief input is skipped and the readable ones are still read", async () => {
  const root = await mkdtemp(join(tmpdir(), "reported-cause-"));
  try {
    const contextDir = join(root, "context");
    await mkdir(join(contextDir, "inputs", "brief-dir.md"), {
      recursive: true,
    });
    await writeFile(join(contextDir, "inputs", "brief.md"), WORKER_CAUSE_BRIEF);
    const document = contextDocument(root, contextDir, [
      { ...ENTRY, slot: "brief-missing", path: "inputs/missing.md" },
      { ...ENTRY, slot: "brief-dir", path: "inputs/brief-dir.md" },
      { ...ENTRY, slot: "brief", path: "inputs/brief.md" },
    ]);
    assertEquals(await readBriefs(contextDir, document), [WORKER_CAUSE_BRIEF]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
