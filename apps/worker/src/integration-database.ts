import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { integrationDatabaseEnvironment } from "./check-affected-tests.ts";

export const INTEGRATION_ADMIN_DATABASE_URL_VARIABLE =
  "BAKERY_WORKER_INTEGRATION_ADMIN_DATABASE_URL";
export const INTEGRATION_DATABASE_PREFIX = "bakery_check_";
export const ORPHAN_AGE_SECONDS = 6 * 60 * 60;

const RESET_CONFIRMATION = "RESET_BAKERY_TEST_DATABASE";
const SQL_TIMEOUT_MS = 30_000;
const DEFAULT_POSTGRES_PORT = 5432;
const DATABASE_NAME = /^bakery_check_([0-9a-f]{8})_[0-9a-f]{16}$/;

export type SqlRunner = (
  sql: string,
  signal?: AbortSignal,
) => Promise<string>;

export type IntegrationDatabaseLease = {
  readonly name: string | null;
  readonly environment: Readonly<Record<string, string>>;
  readonly loopbackPorts: readonly number[];
  readonly release: () => Promise<boolean>;
};

export type ThrowawayIntegrationDatabaseLease = IntegrationDatabaseLease & {
  readonly name: string;
};

export type IntegrationDatabaseProvider<
  Lease extends IntegrationDatabaseLease = IntegrationDatabaseLease,
> = {
  readonly acquire: (
    signal: AbortSignal,
  ) => Promise<Lease | null>;
  readonly sweep: () => Promise<void>;
};

export function staticIntegrationDatabase(
  environment: Readonly<Record<string, string>>,
): IntegrationDatabaseProvider {
  const lease: IntegrationDatabaseLease = {
    name: null,
    environment,
    loopbackPorts: [],
    release: () => Promise.resolve(true),
  };
  return {
    acquire: () => Promise.resolve(lease),
    sweep: () => Promise.resolve(),
  };
}

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function psqlEnvironment(adminUrl: string): Record<string, string> {
  const url = new URL(adminUrl);
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    PGHOST: url.hostname.replace(/^\[|\]$/g, ""),
    PGPORT: url.port === "" ? String(DEFAULT_POSTGRES_PORT) : url.port,
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)) || "postgres",
  };
}

export function psqlRunner(adminUrl: string): SqlRunner {
  const environment = psqlEnvironment(adminUrl);
  return (sql, signal) =>
    new Promise((resolve, reject) => {
      execFile(
        "psql",
        ["-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", sql],
        { env: environment, timeout: SQL_TIMEOUT_MS, signal },
        (error, stdout) => error === null ? resolve(stdout) : reject(error),
      );
    });
}

function lines(output: string): string[] {
  return output.split("\n").map((line) => line.trim()).filter((line) =>
    line.length > 0
  );
}

function leaseUrl(
  adminUrl: string,
  role: string,
  password: string,
  database: string,
): string {
  const url = new URL(adminUrl);
  url.username = role;
  url.password = password;
  url.pathname = `/${database}`;
  return url.toString();
}

export function createThrowawayIntegrationDatabase(options: {
  readonly adminUrl: string;
  readonly runSql?: SqlRunner;
  readonly nowSeconds?: () => number;
}): IntegrationDatabaseProvider<ThrowawayIntegrationDatabaseLease> {
  const runSql = options.runSql ?? psqlRunner(options.adminUrl);
  const nowSeconds = options.nowSeconds ??
    (() => Math.floor(Date.now() / 1000));
  const port = Number(new URL(options.adminUrl).port) ||
    DEFAULT_POSTGRES_PORT;

  const dropRoles = async (name: string) => {
    await runSql(`DROP ROLE IF EXISTS ${quoteIdentifier(`${name}_app`)}`);
    await runSql(`DROP ROLE IF EXISTS ${quoteIdentifier(`${name}_owner`)}`);
  };

  const drop = async (name: string) => {
    const owned = lines(
      await runSql(
        `SELECT datname FROM pg_database WHERE datdba IN (SELECT oid FROM pg_roles WHERE rolname = '${name}_owner')`,
      ),
    );
    for (const database of new Set([name, ...owned])) {
      await runSql(
        `DROP DATABASE IF EXISTS ${quoteIdentifier(database)} WITH (FORCE)`,
      );
    }
    await dropRoles(name);
  };

  const acquire = async (signal: AbortSignal) => {
    const name = `${INTEGRATION_DATABASE_PREFIX}${
      nowSeconds().toString(16).padStart(8, "0")
    }_${randomBytes(8).toString("hex")}`;
    const owner = `${name}_owner`;
    const app = `${name}_app`;
    const ownerPassword = randomBytes(16).toString("hex");
    const appPassword = randomBytes(16).toString("hex");
    try {
      await runSql(
        `CREATE ROLE ${
          quoteIdentifier(owner)
        } LOGIN PASSWORD '${ownerPassword}'`,
        signal,
      );
      await runSql(
        `CREATE ROLE ${quoteIdentifier(app)} LOGIN PASSWORD '${appPassword}'`,
        signal,
      );
      await runSql(
        `CREATE DATABASE ${quoteIdentifier(name)} OWNER ${
          quoteIdentifier(owner)
        }`,
        signal,
      );
      await runSql(
        `GRANT CONNECT ON DATABASE ${quoteIdentifier(name)} TO ${
          quoteIdentifier(app)
        }`,
        signal,
      );
    } catch {
      await drop(name).catch(() => undefined);
      return null;
    }
    let released = false;
    const release = async () => {
      if (released) return true;
      try {
        await drop(name);
        released = true;
        return true;
      } catch {
        return false;
      }
    };
    return {
      name,
      environment: {
        DATABASE_URL: leaseUrl(options.adminUrl, owner, ownerPassword, name),
        BAKERY_APP_DATABASE_URL: leaseUrl(
          options.adminUrl,
          app,
          appPassword,
          name,
        ),
        BAKERY_ADMIN_DATABASE_URL: options.adminUrl,
        BAKERY_TEST_DATABASE_RESET_CONFIRMATION: RESET_CONFIRMATION,
      },
      loopbackPorts: [port],
      release,
    };
  };

  const sweep = async () => {
    const found = [
      ...lines(
        await runSql(
          `SELECT datname FROM pg_database WHERE datname LIKE '${INTEGRATION_DATABASE_PREFIX}%'`,
        ),
      ),
      ...lines(
        await runSql(
          `SELECT regexp_replace(rolname, '_(owner|app)$', '') FROM pg_roles WHERE rolname LIKE '${INTEGRATION_DATABASE_PREFIX}%'`,
        ),
      ),
    ];
    const cutoff = nowSeconds() - ORPHAN_AGE_SECONDS;
    for (const name of new Set(found)) {
      const created = DATABASE_NAME.exec(name)?.[1];
      if (created === undefined || parseInt(created, 16) > cutoff) continue;
      await drop(name).catch(() => undefined);
    }
  };

  return { acquire, sweep };
}

export function integrationDatabaseProviderFrom(
  source: Readonly<Record<string, string | undefined>>,
): IntegrationDatabaseProvider | null {
  const explicit = integrationDatabaseEnvironment(source);
  if (explicit !== null) return staticIntegrationDatabase(explicit);
  const adminUrl = source[INTEGRATION_ADMIN_DATABASE_URL_VARIABLE]?.trim();
  if (adminUrl === undefined || !URL.canParse(adminUrl)) return null;
  return createThrowawayIntegrationDatabase({ adminUrl });
}
