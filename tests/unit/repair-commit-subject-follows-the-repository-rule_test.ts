import { test } from "node:test";
import { assert } from "../helpers/assert.ts";
import { repairCommitMessage } from "../../apps/worker/src/harness-common.ts";
import { isSemanticCommitSubject } from "../../scripts/ci/validate-semantic.ts";

const REVISION = "0123456789abcdef0123456789abcdef01234567";

test("the subject of a repair commit passes the repository commit rule", () => {
  assert(isSemanticCommitSubject(repairCommitMessage(REVISION)));
});
