import { test } from "node:test";
import process from "node:process";
import { assert, assertEquals } from "../helpers/assert.ts";
import { readTestDatabaseConfig } from "../../packages/config/src/env.ts";
import {
  createThrowawayIntegrationDatabase,
  INTEGRATION_DATABASE_PREFIX,
  psqlRunner,
} from "../../apps/worker/src/integration-database.ts";

const { adminDatabaseUrl } = readTestDatabaseConfig(process.env, {
  requireAdmin: true,
});
const admin = psqlRunner(adminDatabaseUrl);
const signal = new AbortController().signal;

async function existing(name: string): Promise<string[]> {
  const databases = await admin(
    `SELECT datname FROM pg_database WHERE datname = '${name}'`,
  );
  const roles = await admin(
    `SELECT rolname FROM pg_roles WHERE rolname LIKE '${name}\\_%'`,
  );
  return [...databases.split("\n"), ...roles.split("\n")].filter((line) =>
    line.trim().length > 0
  );
}

test("the real provider creates a connectable database and removes it with its roles", async () => {
  const provider = createThrowawayIntegrationDatabase({
    adminUrl: adminDatabaseUrl,
  });
  const lease = await provider.acquire(signal);
  assert(lease !== null);
  assert(lease.name.startsWith(INTEGRATION_DATABASE_PREFIX));
  try {
    assertEquals((await existing(lease.name)).length, 3);
    const owner = psqlRunner(lease.environment.DATABASE_URL!);
    assertEquals((await owner("SELECT 1")).trim(), "1");
    await owner("CREATE TABLE probe (id integer)");
    const app = psqlRunner(lease.environment.BAKERY_APP_DATABASE_URL!);
    assertEquals((await app("SELECT 1")).trim(), "1");
  } finally {
    assertEquals(await lease.release(), true);
  }
  assertEquals(await existing(lease.name), []);
});

test("release also drops databases the integration tests created under the owner role", async () => {
  const provider = createThrowawayIntegrationDatabase({
    adminUrl: adminDatabaseUrl,
  });
  const lease = await provider.acquire(signal);
  assert(lease !== null);
  const scratch = `${lease.name}_scratch`;
  await admin(`CREATE DATABASE "${scratch}" OWNER "${lease.name}_owner"`);
  assertEquals(await lease.release(), true);
  assertEquals(await existing(lease.name), []);
  assertEquals(
    (await admin(
      `SELECT datname FROM pg_database WHERE datname = '${scratch}'`,
    ))
      .trim(),
    "",
  );
});
