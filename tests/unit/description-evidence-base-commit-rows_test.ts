import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  BASE_COMMIT_CHECK_SUFFIX,
  type EvidenceInput,
  renderEvidenceTable,
} from "../../packages/contracts/src/evidence-table.ts";
import {
  assertDescriptionEvidence,
  descriptionEvidenceRefusalOf,
} from "../../apps/server/src/modules/delivery/description-evidence-gate.ts";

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

const ORGANIZATION = "22222222-2222-4222-8222-222222222222";

function publication(runStepId: string | null) {
  return {
    organizationId: ORGANIZATION,
    runStepId,
    kindKey: "bakery-pr-description-repository-rules",
    kindRevision: 1,
    content: new TextEncoder().encode(description("The unit tests pass.")),
  };
}

function transactionFinding(rows: unknown[]) {
  const queries: string[] = [];
  const transaction = {
    query: (sql: string) => {
      queries.push(sql);
      return Promise.resolve({ rows });
    },
  };
  return {
    transaction: transaction as unknown as Parameters<
      typeof assertDescriptionEvidence
    >[0],
    queries,
  };
}

test("a description is published without a run step to judge it against", async () => {
  const { transaction, queries } = transactionFinding([]);
  await assertDescriptionEvidence(transaction, publication(null));
  assertEquals(queries, []);
});

const STEP = "33333333-3333-4333-8333-333333333333";

test("a description is published when its step has no judged revision", async () => {
  const { transaction, queries } = transactionFinding([]);
  await assertDescriptionEvidence(transaction, publication(STEP));
  assertEquals(queries.length, 1);
});

test("a description is published when the step's newest job names no revision", async () => {
  for (const revision of [null, ""]) {
    const { transaction, queries } = transactionFinding([
      { runId: "run", revision },
    ]);
    await assertDescriptionEvidence(transaction, publication(STEP));
    assertEquals(queries.length, 1);
  }
});

test("a description whose table differs from the recorded evidence is refused", () => {
  const refusal = descriptionEvidenceRefusalOf(
    description("Nothing is claimed here."),
    {
      ...recorded,
      checks: [{ ...recorded.checks[0], exitCode: 2, result: "failed" }],
    },
  );
  assertEquals(
    refusal?.startsWith("description_evidence_table_mismatch"),
    true,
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
