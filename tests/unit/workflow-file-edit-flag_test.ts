import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  BUILT_IN_ARTIFACT_KINDS,
  MAX_WORKFLOW_FILES,
  withDocumentReadings,
} from "../../packages/contracts/src/artifact-kinds.ts";
import { bakeryReasonKey } from "../../apps/web/src/pages/step-reason.ts";

const encoder = new TextEncoder();
const CI = ".github/workflows/ci.yml";

function patchOf(before: string, after = before): string {
  return [
    `diff --git a/${before} b/${after}`,
    `--- a/${before}`,
    `+++ b/${after}`,
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");
}

function candidateFlag(
  patch: string,
  metadata: Readonly<Record<string, unknown>> = {},
): unknown {
  return withDocumentReadings(
    metadata,
    undefined,
    encoder.encode(patch),
    "text/x-diff",
  ).workflowFiles;
}

function planReading(
  text: string,
  metadata: Readonly<Record<string, unknown>> = {},
) {
  return withDocumentReadings(
    metadata,
    BUILT_IN_ARTIFACT_KINDS.get("bakery-plan"),
    encoder.encode(text),
    "text/markdown",
  );
}

test("a candidate that edits a workflow file is flagged (#2403)", () => {
  assertEquals(candidateFlag(patchOf("src/a.ts") + patchOf(CI)), [CI]);
});

test("a deleted, renamed or omitted workflow file is flagged (#2403)", () => {
  assertEquals(
    candidateFlag(`diff --git a/${CI} b/${CI}\ndeleted file mode 100644\n`),
    [CI],
  );
  assertEquals(candidateFlag(patchOf(CI, "scripts/ci.yml")), [CI]);
  assertEquals(
    candidateFlag(patchOf("src/a.ts"), {
      omittedPaths: [CI, "dist/big.bin"],
    }),
    [CI],
  );
});

test("a workflow path git quotes or that holds spaces is read whole (#2403)", () => {
  assertEquals(
    candidateFlag(
      'diff --git "a/.github/workflows/caf\\303\\251.yml" "b/.github/workflows/caf\\303\\251.yml"\n',
    ),
    [".github/workflows/café.yml"],
  );
  assertEquals(candidateFlag(patchOf(".github/workflows/my ci.yml")), [
    ".github/workflows/my ci.yml",
  ]);
});

test("the flag lists a bounded number of files (#2403)", () => {
  const patch = Array.from(
    { length: MAX_WORKFLOW_FILES + 1 },
    (_, at) => patchOf(`.github/workflows/${at}.yml`),
  ).join("");
  assertEquals(
    (candidateFlag(patch) as string[]).length,
    MAX_WORKFLOW_FILES,
  );
});

test("a plan that names a workflow file is flagged (#2403)", () => {
  assertEquals(
    planReading(
      `## Phase 1: Pin the runner\n\nEdit \`${CI}\`, then check ${CI}.`,
    ).workflowFiles,
    [CI],
  );
  assertEquals(
    planReading("## Phase 1: Add a job\n\nEdit .github/workflows/*.yml.")
      .workflowFiles,
    [".github/workflows"],
  );
});

test("an ordinary change is not flagged and a claimed flag is dropped (#2403)", () => {
  const claimed = { workflowFiles: [CI] };
  assertEquals(candidateFlag(patchOf("src/a.ts"), claimed), undefined);
  assertEquals(
    candidateFlag(`${patchOf("docs/ci.md")}+see ${CI}\n`),
    undefined,
  );
  assertEquals(
    "workflowFiles" in planReading("## Phase 1: Edit src/a.ts", claimed),
    false,
  );
});

test("the workflows permission failure has its own sentence (#2403)", () => {
  assertEquals(
    bakeryReasonKey("RUN_BRANCH_WORKFLOWS_PERMISSION_MISSING", false),
    "tasks.run.stepReason.pushWorkflowsPermission",
  );
});
