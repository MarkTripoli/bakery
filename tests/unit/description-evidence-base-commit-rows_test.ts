import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  BASE_COMMIT_CHECK_SUFFIX,
  type EvidenceInput,
  renderEvidenceTable,
} from "../../packages/contracts/src/evidence-table.ts";
import { descriptionEvidenceRefusalOf } from "../../apps/server/src/modules/delivery/description-evidence-gate.ts";

const recorded: EvidenceInput = {
  checks: [
    { checkId: "unit", command: "pnpm test", exitCode: 0, result: "passed" },
    {
      checkId: `unit${BASE_COMMIT_CHECK_SUFFIX}`,
      command: "pnpm test <changed test files>",
      exitCode: 1,
      result: "failed on base: the changed tests prove the change",
    },
  ],
  review: { verdict: "approved", link: "/v1/runs/r/reviews#c" },
};

function description(prose: string): string {
  return [
    "Title: fix: publish the description",
    "## Summary @",
    "",
    prose,
    "",
    "## Evidence @",
    "",
    renderEvidenceTable(recorded),
  ].join("\n");
}

test("a true pass claim is not refused because of the base commit row", () => {
  assertEquals(
    descriptionEvidenceRefusalOf(
      description("The unit tests pass and the review approved."),
      recorded,
    ),
    null,
  );
});

test("a pass claim is still refused when a head check failed", () => {
  const failing: EvidenceInput = {
    ...recorded,
    checks: [{ ...recorded.checks[0], result: "failed" }, recorded.checks[1]],
  };
  const refusal = descriptionEvidenceRefusalOf(
    description("The unit tests pass."),
    failing,
  );
  assertEquals(
    refusal?.startsWith("description_claims_pass_without_result"),
    true,
  );
});
