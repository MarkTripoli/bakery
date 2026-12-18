import { test } from "node:test";
import { assertEquals, assertStringIncludes } from "../helpers/assert.ts";
import type { PgTransactionClient } from "@bakery/persistence";
import { withFailedCheckEvidenceSlots } from "../../apps/server/src/modules/workflow-adapter/step-context-inputs.ts";

const ORGANIZATION = "00000000-0000-4000-8000-000000000001";
const RUN = "00000000-0000-4000-8000-000000000002";
const FORMAT_RUN = "00000000-0000-4000-8000-000000000003";
const UNIT_RUN = "00000000-0000-4000-8000-000000000004";
const FORMAT_EVIDENCE = "00000000-0000-4000-8000-000000000005";

function recordingTransaction(
  rows: readonly Record<string, unknown>[],
): {
  transaction: PgTransactionClient;
  calls: { sql: string; values: unknown[] }[];
} {
  const calls: { sql: string; values: unknown[] }[] = [];
  const transaction = {
    query: (sql: string, values: unknown[]) => {
      calls.push({ sql, values });
      return Promise.resolve({ rows });
    },
  } as unknown as PgTransactionClient;
  return { transaction, calls };
}

test("a repair step pins the evidence of each failed check it was handed", async () => {
  const { transaction, calls } = recordingTransaction([
    {
      id: FORMAT_RUN,
      check_id: "format",
      evidence_version_id: FORMAT_EVIDENCE,
    },
  ]);
  const slots = await withFailedCheckEvidenceSlots(transaction, {
    organizationId: ORGANIZATION,
    runId: RUN,
    action: "harness.repair",
    input: {
      failedChecks: [
        { checkRunId: FORMAT_RUN, checkId: "format" },
        { checkRunId: UNIT_RUN, checkId: "unit" },
        { checkRunId: "not-a-uuid", checkId: "lint" },
      ],
    },
    declared: [{ slot: "plan", value: "x" }],
  });
  assertEquals(slots, [
    { slot: "plan", value: "x" },
    {
      slot: "failed-check-1",
      value: FORMAT_EVIDENCE,
      fileName: "format.json",
    },
  ]);
  assertEquals(calls.length, 1);
  assertEquals(calls[0]!.values, [ORGANIZATION, RUN, [FORMAT_RUN, UNIT_RUN]]);
  assertStringIncludes(calls[0]!.sql, "publication_status = 'current'");
});

test("other steps and repairs without failed checks pin nothing extra", async () => {
  const { transaction, calls } = recordingTransaction([]);
  const declared = [{ slot: "plan", value: "x" }];
  for (
    const [action, input] of [
      ["harness.implement", { failedChecks: [{ checkRunId: FORMAT_RUN }] }],
      ["harness.repair", { failedChecks: [] }],
      ["harness.repair", {}],
    ] as const
  ) {
    assertEquals(
      await withFailedCheckEvidenceSlots(transaction, {
        organizationId: ORGANIZATION,
        runId: RUN,
        action,
        input,
        declared,
      }),
      declared,
    );
  }
  assertEquals(calls.length, 0);
});
