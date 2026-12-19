import { test } from "node:test";
import { assert } from "../helpers/assert.ts";
import { reviewPrompt } from "../../apps/worker/src/reviewer.ts";

test("the review prompt asks for a finding on an acceptance criterion with no test (#2015)", () => {
  const prompt = reviewPrompt({
    revision: "b".repeat(40),
    baseSha: "a".repeat(40),
    evidence: [],
    rules: [],
    stat: "",
    diff: "",
    diffTruncated: false,
    removedSymlinks: 0,
    boundary: "x",
  });
  assert(
    prompt.includes(
      "every acceptance criterion in the brief and the plan, the same criteria the final verification checks",
    ),
  );
  assert(
    prompt.includes(
      "Report as a major finding each acceptance criterion that no test in the change covers",
    ),
  );
});
