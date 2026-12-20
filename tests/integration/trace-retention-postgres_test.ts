import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  closePgDatabase,
  openPgDatabase,
} from "../../apps/server/src/platform/database.ts";
import {
  deleteOldTraces,
  TRACE_TABLES,
} from "../../apps/server/src/platform/trace-retention-task.ts";
import { upStack } from "../e2e/helpers/stack.ts";

const SCHEMA = "trace_retention_fixture";
const DAY = 86_400_000;

test("trace retention removes traces older than the setting and keeps newer ones", async () => {
  const stack = await upStack("trace-retention-postgres");
  const database = openPgDatabase(stack.ownerDatabaseUrl, 1);
  try {
    const now = new Date("2026-12-20T12:00:00.000Z");
    await database.query(`drop schema if exists ${SCHEMA} cascade`, []);
    await database.query(`create schema ${SCHEMA}`, []);
    for (const table of TRACE_TABLES) {
      await database.query(
        `create table ${SCHEMA}.${table} (id serial primary key, "timestamp" timestamptz not null)`,
        [],
      );
      for (const age of [30, 20, 10, 1, 0]) {
        await database.query(
          `insert into ${SCHEMA}.${table} ("timestamp") values ($1)`,
          [new Date(now.getTime() - age * DAY - 1000).toISOString()],
        );
      }
    }

    const first = await deleteOldTraces(database, {
      retentionDays: 7,
      now,
      schema: SCHEMA,
      batchSize: 2,
    });
    assertEquals(first.rowsDeleted, TRACE_TABLES.length * 3);
    for (const table of TRACE_TABLES) {
      assertEquals(first.tablesTrimmed[table], 3);
      const left = await database.query<{ count: string }>(
        `select count(*)::text as count from ${SCHEMA}.${table}`,
        [],
      );
      assertEquals(left.rows[0]?.count, "2");
    }
    assertEquals(first.traceBytesRemaining > 0, true);
    assertEquals(first.databaseBytes > 0, true);

    const second = await deleteOldTraces(database, {
      retentionDays: 7,
      now,
      schema: SCHEMA,
    });
    assertEquals(second.rowsDeleted, 0);
  } finally {
    await database.query(`drop schema if exists ${SCHEMA} cascade`, []);
    await closePgDatabase(database);
    await stack.down();
  }
});
