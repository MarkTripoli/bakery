import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { readRunPresetId } from "../../apps/server/src/modules/work/run-preset.ts";

function transactionReturning(rows: readonly { catalogKey: string | null }[]) {
  const seen: unknown[][] = [];
  return {
    seen,
    transaction: {
      query: (_sql: string, values?: unknown[]) => {
        seen.push(values ?? []);
        return Promise.resolve({ rows });
      },
    } as unknown as Parameters<typeof readRunPresetId>[0],
  };
}

const ids = { organizationId: "org-1", runId: "run-1" };

test("a run installed from a Deliver preset reads its preset id", async () => {
  const { transaction, seen } = transactionReturning([
    { catalogKey: "deliver-lean" },
  ]);
  assertEquals(await readRunPresetId(transaction, ids), "deliver-lean");
  assertEquals(seen, [["org-1", "run-1"]]);
});

test("a run on a person's own workflow reads no preset id", async () => {
  const { transaction } = transactionReturning([]);
  assertEquals(await readRunPresetId(transaction, ids), null);
});

test("a catalog key that names no preset reads no preset id", async () => {
  const { transaction } = transactionReturning([
    { catalogKey: "some-library-package" },
  ]);
  assertEquals(await readRunPresetId(transaction, ids), null);
});
