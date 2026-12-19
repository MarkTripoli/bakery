import { test } from "node:test";
import { assert } from "../helpers/assert.ts";
import {
  type RepairRequest,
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

test("a repair without failed checks has no no-change detail", () => {
  assert(repairNoChangesDetail(undefined, "x") === undefined);
});
