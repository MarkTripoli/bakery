import { test } from "node:test";
import { assert } from "../helpers/assert.ts";
import { repairCommitMessage } from "../../apps/worker/src/harness-common.ts";
import { isSemanticCommitSubject } from "../../scripts/ci/validate-semantic.ts";

const REPAIR = {
  findings: [{
    blocking: true,
    detail: "The feature returns a constant instead of the computed value.",
  }],
  failedChecks: [{ checkId: "unit" }],
};

test("the subject of a repair commit passes the repository commit rule", () => {
  assert(isSemanticCommitSubject(repairCommitMessage(REPAIR)));
});
