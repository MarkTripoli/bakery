import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import { readRunPresetId } from "../../apps/server/src/modules/work/run-query.ts";

const organizationId = "00000000-0000-4000-8000-000000000001";
const versionId = "00000000-0000-4000-8000-000000000002";

function catalogTransaction(catalogKey: string | null | undefined) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const transaction = {
    query: (sql: string, params: unknown[]) => {
      calls.push({ sql, params });
      return Promise.resolve({
        rows: catalogKey === undefined ? [] : [{ catalogKey }],
        rowCount: catalogKey === undefined ? 0 : 1,
      });
    },
  } as unknown as PgTransactionClient;
  return { transaction, calls };
}

test("a run started from a preset names that preset", async () => {
  const { transaction, calls } = catalogTransaction("fixed-coding-reviewed");
  assertEquals(
    await readRunPresetId(transaction, organizationId, versionId),
    "fixed-coding-reviewed",
  );
  assertEquals(calls[0]?.params, [organizationId, versionId]);
  assertEquals(calls[0]?.sql.includes("origin_kind = 'catalog'"), true);
});

test("a run of an authored workflow or an unknown catalog key names no preset", async () => {
  assertEquals(
    await readRunPresetId(
      catalogTransaction(undefined).transaction,
      organizationId,
      versionId,
    ),
    undefined,
  );
  assertEquals(
    await readRunPresetId(
      catalogTransaction("retired-preset").transaction,
      organizationId,
      versionId,
    ),
    undefined,
  );
});

test("a run with no workflow version reads nothing", async () => {
  const { transaction, calls } = catalogTransaction("fixed-coding");
  assertEquals(
    await readRunPresetId(transaction, organizationId, null),
    undefined,
  );
  assertEquals(calls.length, 0);
});
