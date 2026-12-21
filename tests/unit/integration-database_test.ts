import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  createThrowawayIntegrationDatabase,
  integrationDatabaseProviderFrom,
  ORPHAN_AGE_SECONDS,
} from "../../apps/worker/src/integration-database.ts";

const ADMIN_URL = "postgres://postgres:secret@127.0.0.1:5432/postgres";
const NOW = 1_800_000_000;

function recordingSql(answers: (sql: string) => string = () => "") {
  const statements: string[] = [];
  return {
    statements,
    runSql: (sql: string) => {
      statements.push(sql);
      return Promise.resolve(answers(sql));
    },
  };
}

test("acquire creates an owner role, an app role and an empty database named with the prefix", async () => {
  const sql = recordingSql();
  const provider = createThrowawayIntegrationDatabase({
    adminUrl: ADMIN_URL,
    runSql: sql.runSql,
    nowSeconds: () => NOW,
  });
  const lease = await provider.acquire(new AbortController().signal);
  assert(lease !== null);
  assert(lease.name.startsWith("bakery_check_"));
  assertEquals(sql.statements.length, 4);
  assert(sql.statements[2]!.startsWith(`CREATE DATABASE "${lease.name}"`));
  assertEquals(lease.loopbackPorts, [5432]);
  assert(
    new URL(lease.environment.DATABASE_URL!).pathname === `/${lease.name}`,
  );
  assertEquals(lease.environment.BAKERY_ADMIN_DATABASE_URL, ADMIN_URL);
});

test("release drops the database and both roles once", async () => {
  const sql = recordingSql();
  const provider = createThrowawayIntegrationDatabase({
    adminUrl: ADMIN_URL,
    runSql: sql.runSql,
    nowSeconds: () => NOW,
  });
  const lease = await provider.acquire(new AbortController().signal);
  assert(lease !== null);
  const before = sql.statements.length;
  assertEquals(await lease.release(), true);
  const afterFirst = sql.statements.length;
  assert(
    sql.statements.slice(before).some((statement) =>
      statement.startsWith(`DROP DATABASE IF EXISTS "${lease.name}"`) &&
      statement.endsWith("WITH (FORCE)")
    ),
  );
  assert(
    sql.statements.slice(before).some((statement) =>
      statement === `DROP ROLE IF EXISTS "${lease.name}_app"`
    ),
  );
  assertEquals(await lease.release(), true);
  assertEquals(sql.statements.length, afterFirst);
});

test("a failed create leaves nothing behind and returns no lease", async () => {
  const sql = recordingSql((statement) => {
    if (statement.startsWith("CREATE DATABASE")) throw new Error("refused");
    return "";
  });
  const provider = createThrowawayIntegrationDatabase({
    adminUrl: ADMIN_URL,
    runSql: sql.runSql,
    nowSeconds: () => NOW,
  });
  assertEquals(await provider.acquire(new AbortController().signal), null);
  assert(sql.statements.some((statement) => statement.startsWith("DROP ROLE")));
});

test("the orphan sweep drops only old databases that carry the provider prefix", async () => {
  const old = `bakery_check_${
    (NOW - ORPHAN_AGE_SECONDS - 10).toString(16)
  }_0123456789abcdef`;
  const fresh = `bakery_check_${(NOW - 60).toString(16)}_fedcba9876543210`;
  const sql = recordingSql((statement) =>
    statement.includes("FROM pg_database WHERE datname LIKE")
      ? [old, fresh, "bakery_check_zz", "bakery"].join("\n")
      : ""
  );
  const provider = createThrowawayIntegrationDatabase({
    adminUrl: ADMIN_URL,
    runSql: sql.runSql,
    nowSeconds: () => NOW,
  });
  await provider.sweep();
  const drops = sql.statements.filter((statement) =>
    statement.startsWith("DROP DATABASE")
  );
  assertEquals(drops, [`DROP DATABASE IF EXISTS "${old}" WITH (FORCE)`]);
});

test("the provider needs an admin url unless a full test database is configured", () => {
  assertEquals(integrationDatabaseProviderFrom({}), null);
  assertEquals(
    integrationDatabaseProviderFrom({
      BAKERY_WORKER_INTEGRATION_ADMIN_DATABASE_URL: "not a url",
    }),
    null,
  );
  assert(
    integrationDatabaseProviderFrom({
      BAKERY_WORKER_INTEGRATION_ADMIN_DATABASE_URL: ADMIN_URL,
    }) !== null,
  );
});
