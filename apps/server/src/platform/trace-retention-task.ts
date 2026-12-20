import { StandardError } from "@bakery/contracts/http";
import {
  closePgDatabase,
  openPgDatabase,
  type PgDatabase,
} from "./database.ts";
import { isQuiesced } from "./maintenance.ts";

export const TRACE_TABLES = ["spans", "traces", "trace_runs"] as const;
export const TRACE_TIME_COLUMNS = [
  "timestamp",
  "created_at",
  "start_time",
] as const;
export const TRACE_DELETE_BATCH_SIZE = 5000;

export type TraceRetentionResult = {
  readonly rowsDeleted: number;
  readonly tablesTrimmed: Readonly<Record<string, number>>;
  readonly traceBytesRemaining: number;
  readonly databaseBytes: number;
};

type TraceTarget = { readonly table: string; readonly column: string };

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

function quote(identifier: string): string {
  if (!IDENTIFIER.test(identifier)) throw new TypeError("invalid_identifier");
  return `"${identifier}"`;
}

async function findTargets(
  database: PgDatabase,
  schema: string,
): Promise<TraceTarget[]> {
  const result = await database.query<
    { table: string; column: string }
  >(
    `select table_name as "table", column_name as "column"
       from information_schema.columns
      where table_schema = $1
        and table_name = any($2::text[])
        and column_name = any($3::text[])
        and data_type in ('timestamp with time zone', 'timestamp without time zone')`,
    [schema, [...TRACE_TABLES], [...TRACE_TIME_COLUMNS]],
  );
  const targets: TraceTarget[] = [];
  for (const table of TRACE_TABLES) {
    const columns = result.rows
      .filter((row) => row.table === table)
      .map((row) => row.column);
    const column = TRACE_TIME_COLUMNS.find((name) => columns.includes(name));
    if (column) targets.push({ table, column });
  }
  return targets;
}

export async function measureTraceData(
  database: PgDatabase,
  schema = "public",
): Promise<{ traceBytes: number; databaseBytes: number }> {
  const targets = await findTargets(database, schema);
  let traceBytes = 0;
  for (const target of targets) {
    const size = await database.query<{ bytes: string }>(
      `select pg_total_relation_size(format('%I.%I', $1::text, $2::text)::regclass)::text as bytes`,
      [schema, target.table],
    );
    traceBytes += Number(size.rows[0]?.bytes ?? 0);
  }
  const total = await database.query<{ bytes: string }>(
    `select pg_database_size(current_database())::text as bytes`,
    [],
  );
  return { traceBytes, databaseBytes: Number(total.rows[0]?.bytes ?? 0) };
}

export async function deleteOldTraces(
  database: PgDatabase,
  input: {
    readonly retentionDays: number;
    readonly now?: Date;
    readonly schema?: string;
    readonly batchSize?: number;
  },
): Promise<TraceRetentionResult> {
  const schema = input.schema ?? "public";
  const batchSize = input.batchSize ?? TRACE_DELETE_BATCH_SIZE;
  const now = input.now ?? new Date();
  const cutoff = new Date(now.getTime() - input.retentionDays * 86_400_000)
    .toISOString();
  const targets = await findTargets(database, schema);
  if (targets.length === 0) {
    // A silent zero would hide a schema mismatch with the real Inngest tables.
    throw new Error(
      `TRACE_TABLES_NOT_FOUND: none of ${TRACE_TABLES.join(", ")} with a ${
        TRACE_TIME_COLUMNS.join("/")
      } column exist in schema ${schema}`,
    );
  }
  const tablesTrimmed: Record<string, number> = {};
  let rowsDeleted = 0;
  for (const target of targets) {
    const table = `${quote(schema)}.${quote(target.table)}`;
    const column = quote(target.column);
    let trimmed = 0;
    for (;;) {
      const result = await database.query(
        `delete from ${table}
          where ctid = any(array(
            select ctid from ${table}
             where ${column} < $1::timestamptz
             limit $2
          ))`,
        [cutoff, batchSize],
      );
      const count = result.rowCount ?? 0;
      trimmed += count;
      if (count < batchSize) break;
    }
    tablesTrimmed[target.table] = trimmed;
    rowsDeleted += trimmed;
  }
  const found = new Set(targets.map((target) => target.table));
  for (const table of TRACE_TABLES) {
    if (!found.has(table)) {
      console.warn(`trace-retention: table ${table} not found in ${schema}`);
    }
  }
  const size = await measureTraceData(database, schema);
  return {
    rowsDeleted,
    tablesTrimmed,
    traceBytesRemaining: size.traceBytes,
    databaseBytes: size.databaseBytes,
  };
}

export async function runTraceRetentionTask(
  ownerDatabaseUrl: string,
  inngestDatabaseUrl: string,
  retentionDays: number,
): Promise<TraceRetentionResult> {
  const owner = openPgDatabase(ownerDatabaseUrl, 1);
  try {
    if (await isQuiesced(owner, "dispatch")) return skipped();
  } catch (error) {
    if (
      error instanceof StandardError &&
      (error.code === "INSTALLATION_QUIESCED" ||
        error.code === "INSTALLATION_RESTORING")
    ) return skipped();
    throw error;
  } finally {
    await closePgDatabase(owner);
  }
  const inngest = openPgDatabase(inngestDatabaseUrl, 1);
  try {
    return await deleteOldTraces(inngest, { retentionDays });
  } finally {
    await closePgDatabase(inngest);
  }
}

function skipped(): TraceRetentionResult {
  return {
    rowsDeleted: 0,
    tablesTrimmed: {},
    traceBytesRemaining: 0,
    databaseBytes: 0,
  };
}
