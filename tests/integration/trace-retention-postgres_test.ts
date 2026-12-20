import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  closePgDatabase,
  openPgDatabase,
  type PgDatabase,
} from "../../apps/server/src/platform/database.ts";
import {
  deleteOldTraces,
  TRACE_TABLES,
} from "../../apps/server/src/platform/trace-retention-task.ts";
import { upPostgresStack } from "../e2e/helpers/stack.ts";

const SCHEMA = "trace_retention_fixture";
const DAY = 86_400_000;
const AGES_IN_DAYS = [30, 20, 10, 1, 0];

async function createInngestTraceTables(
  database: PgDatabase,
  now: Date,
): Promise<void> {
  await database.query(
    `create table ${SCHEMA}.spans (span_id text primary key, start_time timestamptz not null, end_time timestamptz not null)`,
    [],
  );
  await database.query(
    `create table ${SCHEMA}.traces ("timestamp" timestamp not null, timestamp_unix_ms bigint not null, span_id varchar not null)`,
    [],
  );
  await database.query(
    `create table ${SCHEMA}.trace_runs (run_id char(26) primary key, queued_at bigint not null, started_at bigint not null, ended_at bigint not null)`,
    [],
  );
  for (const [index, age] of AGES_IN_DAYS.entries()) {
    const at = new Date(now.getTime() - age * DAY - 1000);
    await database.query(
      `insert into ${SCHEMA}.spans values ($1, $2, $2)`,
      [`span-${index}`, at.toISOString()],
    );
    await database.query(
      `insert into ${SCHEMA}.traces values (($1::timestamptz at time zone 'UTC'), $2, $3)`,
      [at.toISOString(), at.getTime(), `span-${index}`],
    );
    await database.query(
      `insert into ${SCHEMA}.trace_runs values ($1, $2, $2, $2)`,
      [String(index).padStart(26, "0"), at.getTime()],
    );
  }
  const stillRunningSince = now.getTime() - 30 * DAY;
  await database.query(
    `insert into ${SCHEMA}.trace_runs values ($1, $2, $2, 0)`,
    ["running".padStart(26, "0"), stillRunningSince],
  );
}

async function countRows(database: PgDatabase, table: string): Promise<string> {
  const left = await database.query<{ count: string }>(
    `select count(*)::text as count from ${SCHEMA}.${table}`,
    [],
  );
  return left.rows[0]?.count ?? "";
}

test("trace retention removes Inngest traces older than the setting and keeps newer and unfinished ones", async () => {
  const stack = await upPostgresStack("trace-retention-postgres");
  const database = openPgDatabase(stack.ownerDatabaseUrl, 1);
  try {
    const now = new Date("2026-12-20T12:00:00.000Z");
    await database.query(`drop schema if exists ${SCHEMA} cascade`, []);
    await database.query(`create schema ${SCHEMA}`, []);
    await createInngestTraceTables(database, now);

    const first = await deleteOldTraces(database, {
      retentionDays: 7,
      now,
      schema: SCHEMA,
      batchSize: 2,
    });
    assertEquals(first.rowsDeleted, TRACE_TABLES.length * 3);
    for (const table of TRACE_TABLES) {
      assertEquals(first.tablesTrimmed[table], 3);
    }
    assertEquals(await countRows(database, "spans"), "2");
    assertEquals(await countRows(database, "traces"), "2");
    assertEquals(await countRows(database, "trace_runs"), "3");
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
