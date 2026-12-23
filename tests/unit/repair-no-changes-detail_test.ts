import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  firstFailingCheckLines,
  type RepairRequest,
  repairMustChangeFiles,
  repairNoChangesDetail,
} from "../../apps/worker/src/harness-common.ts";

const repair: RepairRequest = {
  revision: "a".repeat(40),
  findings: [],
  failedChecks: [{
    checkRunId: "run-1",
    checkId: "typecheck",
    result: "failed",
    reason: "exit_nonzero",
    exitCode: 2,
    argv: null,
    output:
      "[stderr]\nChecking 12 files\nsrc/a.ts(3,1): error TS2304: Cannot find name 'x'.",
  }],
};

test("a no-change repair names the agent message and the failing lines", () => {
  const detail = repairNoChangesDetail(
    repair,
    "I could not find node_modules, so I changed nothing.",
  )!;
  assert(detail.includes("changed no file"));
  assert(detail.includes("I could not find node_modules"));
  assert(detail.includes("error TS2304"));
  assert(!detail.includes("Checking 12 files"));
});

test("a no-change repair says so when the agent gave no message", () => {
  assert(repairNoChangesDetail(repair, "")!.includes("last message was empty"));
});

test("a summary line does not crowd out the real error lines", () => {
  const noisy: RepairRequest = {
    ...repair,
    failedChecks: [{
      ...repair.failedChecks[0]!,
      output: [
        "1 failed",
        "Found 2 errors.",
        "src/a.ts(3,1): error TS2304: Cannot find name 'x'.",
        "src/b.ts(4,2): error TS2322: Type 'a' is not assignable.",
      ].join("\n"),
    }],
  };
  const lines = firstFailingCheckLines(noisy.failedChecks[0]!.output);
  assertEquals(lines.length, 2);
  assert(lines[0]!.includes("TS2304"));
  assert(lines[1]!.includes("TS2322"));
});

test("a secret is redacted from the agent message and the check lines", () => {
  const secret = "sk-live-0123456789abcdef";
  const leaky: RepairRequest = {
    ...repair,
    failedChecks: [{
      ...repair.failedChecks[0]!,
      output: `src/a.ts(3,1): error TS2304: token ${secret} leaked`,
    }],
  };
  const detail = repairNoChangesDetail(
    leaky,
    `I saw ${secret} in the environment and stopped.`,
    [secret],
  )!;
  assert(!detail.includes(secret));
  assertEquals(detail.split("[redacted]").length - 1, 2);
});

test("a build step has no repair-specific no-change detail", () => {
  assert(repairNoChangesDetail(undefined, "x") === undefined);
});

test("a repair without failed checks fails with the plain reason", () => {
  assertEquals(
    repairNoChangesDetail({ ...repair, failedChecks: [] }, "x"),
    "no change made",
  );
});

test("every build or check-fix step must change files", () => {
  assert(repairMustChangeFiles(undefined, { phase: "build" }));
  assert(repairMustChangeFiles(repair, null));
});

test("a findings-only repair may answer or dispute without a change", () => {
  assert(!repairMustChangeFiles({ ...repair, failedChecks: [] }, null));
});
