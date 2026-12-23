import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { defaultTaskAttachmentVersionIds } from "../../apps/server/src/modules/work/run-input-pins.ts";

const organizationId = "00000000-0000-4000-8000-000000000001";
const principalId = "00000000-0000-4000-8000-000000000002";
const taskId = "00000000-0000-4000-8000-000000000003";

type Call = { sql: string; params: readonly unknown[] };

function transactionReturning(rows: readonly Record<string, unknown>[]) {
  const calls: Call[] = [];
  const transaction = {
    query: (sql: string, params: readonly unknown[]) => {
      calls.push({ sql, params });
      const lists = sql.includes("artifact_versions") ? rows : [];
      return Promise.resolve({ rows: lists, rowCount: lists.length });
    },
  };
  return { calls, transaction: transaction as never };
}

const reader = {
  organizationId,
  principalId,
  taskId,
  context: { agentSession: undefined, sessionScopes: undefined },
} as never;

test("the default asks for the task's current attachments only (#2352)", async () => {
  const { calls, transaction } = transactionReturning([]);
  assertEquals(await defaultTaskAttachmentVersionIds(transaction, reader), []);
  assertEquals(calls.length, 1);
  assertEquals(calls[0].params, [organizationId, taskId]);
  assertEquals(calls[0].sql.includes("artifact_type = 'attachment'"), true);
  assertEquals(
    calls[0].sql.includes("publication_status = 'current'"),
    true,
  );
});

test("a file the caller cannot read is skipped by the default (#2352)", async () => {
  const { transaction } = transactionReturning([
    { id: "00000000-0000-4000-8000-0000000000a1", entry_id: "not-an-entry" },
  ]);
  assertEquals(await defaultTaskAttachmentVersionIds(transaction, reader), []);
});
