import { once } from "node:events";
import process from "node:process";
import { createInterface } from "node:readline/promises";
import { bakeryDataMigrations } from "./data-migrations.ts";
import { parseSettingsCommand } from "./modules/auth/application/settings-command.ts";
import {
  readInstallationSettings,
  updateInstallationSettings,
} from "./modules/auth/adapters/installation-settings-postgres.ts";
import {
  betterAuthMigrationSource,
  createSuperuser,
  preserveProviderInvitationState,
  registerOAuthClient,
  writeProviderMigration,
} from "./modules/auth/index.ts";
import {
  EVENT_CLOCK_CONTRACT_VERSION,
  EVENT_CLOCK_DATA_BOUNDARY,
  EVENT_CLOCK_SCHEMA_BOUNDARY,
} from "./modules/work/migrations.ts";
import { BAKERY_MIGRATION_SOURCES } from "./migration-sources.ts";
import { runStoragePurgesTask } from "./platform/storage-purges-task.ts";
import { runRestoreFenceTask } from "./platform/restore-fence-task.ts";
import {
  runUpdateTask,
  UPDATE_REFUSAL_EXIT_CODES,
  UpdatePauseRefusal,
} from "./platform/update-task.ts";
import { AuthErrorCode } from "./modules/auth/domain/errors.ts";
import {
  authEnvironmentNames,
  readAuthTaskEnvironment,
} from "./platform/auth-task-config.ts";
import {
  type DatabaseConfig,
  readDatabaseConfig,
  readEnvironmentSnapshot,
  readRuntimeConfig,
  readTestDatabaseResetOptions,
} from "@bakery/config";
import {
  closeDatabase,
  closePgDatabase,
  openDatabase,
  openPgDatabase,
  withPgTransaction,
} from "./platform/database.ts";
import {
  loadMigrations,
  migrate,
  migrateProvider,
  resetTestDatabase,
} from "./platform/migrate.ts";
import {
  hasPendingApplicationDatabaseDrain,
  migrateData,
  withApplicationDatabaseDrain,
} from "./platform/data-migrate.ts";

function readAuthTaskConfig(databaseConfig: DatabaseConfig) {
  const config = readRuntimeConfig(
    readAuthTaskEnvironment(
      readEnvironmentSnapshot(authEnvironmentNames),
      databaseConfig,
    ),
    "server",
  );
  const problems = [
    ...new Set([...config.missingConfig, ...config.invalidConfig]),
  ];
  if (!config.auth || problems.length > 0) {
    console.error(
      `bakery-server createsuperuser: AUTH_CONFIGURATION_INVALID:${
        problems.join(",")
      }`,
    );
    process.exit(78);
  }
  return config.auth;
}

async function readPrompt(label: string): Promise<string> {
  const lines = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    const value = await Promise.race([
      lines.question(`${label} `),
      once(lines, "close").then(() => null),
    ]);
    if (value === null) throw new Error(AuthErrorCode.BootstrapCancelled);
    return value;
  } finally {
    lines.close();
  }
}

async function writeTerminal(value: string): Promise<void> {
  await new Promise<void>((resolve) => {
    process.stdout.write(value, () => resolve());
  });
}

let pendingInput: number[] = [];

function nextInputChunk(): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    const finish = (chunk: Uint8Array | null) => {
      process.stdin.off("data", onData);
      process.stdin.off("end", onEnd);
      process.stdin.pause();
      resolve(chunk);
    };
    const onData = (chunk: Uint8Array) => finish(chunk);
    const onEnd = () => finish(null);
    process.stdin.on("data", onData);
    process.stdin.once("end", onEnd);
    process.stdin.resume();
  });
}

async function readInputByte(): Promise<number | null> {
  if (pendingInput.length === 0) {
    const chunk = await nextInputChunk();
    if (chunk === null) return null;
    pendingInput = [...chunk];
  }
  return pendingInput.shift() ?? null;
}

async function readHidden(label: string): Promise<string> {
  await writeTerminal(label);
  const bytes: number[] = [];
  let raw = false;
  try {
    process.stdin.setRawMode(true);
    raw = true;
    while (true) {
      const byte = await readInputByte();
      if (byte === null || byte === 3 || byte === 4) {
        throw new Error(AuthErrorCode.BootstrapCancelled);
      }
      if (byte === 10 || byte === 13) {
        return new TextDecoder().decode(new Uint8Array(bytes));
      }
      if (byte === 8 || byte === 127) {
        let start = bytes.length - 1;
        while (start > 0 && (bytes[start] & 0xc0) === 0x80) start--;
        if (start >= 0) bytes.splice(start);
      } else if (byte >= 32) {
        bytes.push(byte);
      }
    }
  } finally {
    if (raw) process.stdin.setRawMode(false);
    await writeTerminal("\n");
  }
}

function bootstrapErrorCode(error: unknown): string {
  return error instanceof Error &&
      /^AUTH_BOOTSTRAP_[A-Z_]+$/.test(error.message)
    ? error.message
    : AuthErrorCode.BootstrapFailed;
}

/** `--name`, repeatable `--redirect-uri` and `--scopes` for `register-oauth-client`; each takes `--flag value` or `--flag=value`. */
function parseFlags(args: readonly string[]) {
  const flags: { name?: string; scopes?: string; redirectUris: string[] } = {
    redirectUris: [],
  };
  for (let index = 0; index < args.length; index++) {
    const [flag, inline] = args[index].split(/=(.*)/s, 2);
    const value = inline ?? args[++index];
    if (value === undefined) {
      throw new Error(`OAUTH_CLIENT_FLAG_VALUE_REQUIRED:${flag}`);
    }
    if (flag === "--name") flags.name = value;
    else if (flag === "--scopes") flags.scopes = value;
    else if (flag === "--redirect-uri") flags.redirectUris.push(value);
    else throw new Error(`OAUTH_CLIENT_FLAG_UNKNOWN:${flag}`);
  }
  return flags;
}

const task = process.argv[2];
const tasks = [
  "startup",
  "migrate",
  "auth:migrations:generate",
  "createsuperuser",
  "register-oauth-client",
  "settings",
  "reset",
  "storage-purges",
  "restore-fence",
  "update",
  "probe-runner",
  "agent-releases",
];
if (!task || !tasks.includes(task)) {
  console.error(`Expected ${tasks.join(", ")}`);
  process.exit(2);
}

if (task === "createsuperuser" && process.stdin.isTTY !== true) {
  console.error(
    `bakery-server createsuperuser: ${AuthErrorCode.InteractiveStdinRequired}`,
  );
  process.exit(2);
}

const databaseConfig = readDatabaseConfig(
  readEnvironmentSnapshot(["DATABASE_URL"]),
  "owner",
);
const authConfig =
  task === "createsuperuser" || task === "register-oauth-client"
    ? readAuthTaskConfig(databaseConfig)
    : undefined;

if (task === "probe-runner") {
  // Imported here, not at the top: the entry point is loaded for every task,
  // and this one pulls the object store in with it. A top-level import made
  // `createsuperuser` read an AWS SDK variable it never declared, which is the
  // access this rail exists to prevent.
  const { runProbeRunnerTask } = await import(
    "./platform/probe-runner-task.ts"
  );
  console.log(JSON.stringify(await runProbeRunnerTask(databaseConfig.url)));
  process.exit(0);
}

if (task === "agent-releases") {
  const { runAgentReleasesTask } = await import(
    "./modules/execution/agent-releases.ts"
  );
  console.log(JSON.stringify(await runAgentReleasesTask(databaseConfig.url)));
  process.exit(0);
}

if (task === "storage-purges") {
  console.log(JSON.stringify(await runStoragePurgesTask(databaseConfig.url)));
  process.exit(0);
}

if (task === "restore-fence") {
  // Run by restore.sh after the stores were restored and before any service
  // starts; the owner role, one transaction, no migrations here.
  console.log(
    JSON.stringify(
      await runRestoreFenceTask(databaseConfig.url, process.argv.slice(3)),
    ),
  );
  process.exit(0);
}

if (task === "update") {
  // Run by the launcher around an update (issue #59): hold the installation,
  // resume it, or count what is waiting. A refused pause exits with its own
  // code (see UPDATE_REFUSAL_EXIT_CODES) so the launcher need not read text.
  try {
    console.log(
      JSON.stringify(
        await runUpdateTask(databaseConfig.url, process.argv.slice(3)),
      ),
    );
  } catch (error) {
    if (error instanceof UpdatePauseRefusal) {
      console.error(error.code);
      process.exit(UPDATE_REFUSAL_EXIT_CODES[error.code]);
    }
    throw error;
  }
  process.exit(0);
}

if (task === "auth:migrations:generate") {
  const pgDatabase = openPgDatabase(databaseConfig.url);
  try {
    await writeProviderMigration(pgDatabase);
  } finally {
    await closePgDatabase(pgDatabase);
  }
  process.exit(0);
}

const db = openDatabase(databaseConfig.url);
if (task === "reset") {
  try {
    await resetTestDatabase(
      db,
      {
        targetUrl: databaseConfig.url,
        ...readTestDatabaseResetOptions(),
      },
    );
  } finally {
    await closeDatabase(db);
  }
  process.exit(0);
}

const pgDatabase = openPgDatabase(databaseConfig.url);
try {
  const settingsCommand = task === "settings"
    ? parseSettingsCommand(process.argv.slice(3))
    : undefined;
  const dataMigrations = bakeryDataMigrations;
  const providerMigrations = await loadMigrations(betterAuthMigrationSource);
  // One list, read from the registry the rails also read, so a new module cannot
  // be migratable here while invisible to a rail (rail B3). The artifact-kinds
  // source that landed on main joins the registry rather than this call site.
  const bakeryMigrations = (
    await Promise.all(
      BAKERY_MIGRATION_SOURCES.map((source) => loadMigrations(source)),
    )
  ).flat();
  await migrateProvider(pgDatabase, providerMigrations, {
    beforeApply: preserveProviderInvitationState,
  });
  // Task migrations stay CONNECT-neutral. Only the drain owns revocation and
  // restoration, so a concurrent migrator cannot reopen a cutover in progress.
  await migrate(db, bakeryMigrations, {
    through: EVENT_CLOCK_SCHEMA_BOUNDARY,
    manageApplicationConnect: false,
  });
  const contractRows = await db<{ applied: boolean }[]>`
    select exists (
      select 1 from bakery.schema_migrations
      where version = ${EVENT_CLOCK_CONTRACT_VERSION}
    ) as applied
  `;
  const pendingDrain = await hasPendingApplicationDatabaseDrain(db);
  if (contractRows[0]?.applied && !pendingDrain) {
    await migrateData(db, dataMigrations, {
      through: EVENT_CLOCK_DATA_BOUNDARY,
      untilComplete: true,
    });
    await migrate(db, bakeryMigrations, {
      manageApplicationConnect: false,
    });
    await migrateData(db, dataMigrations, { untilComplete: true });
  } else {
    await withApplicationDatabaseDrain(db, async () => {
      await migrateData(db, dataMigrations, {
        through: EVENT_CLOCK_DATA_BOUNDARY,
        untilComplete: true,
      });
      await migrate(db, bakeryMigrations, {
        manageApplicationConnect: false,
      });
      await migrateData(db, dataMigrations, { untilComplete: true });
    });
  }
  if (settingsCommand) {
    const settings = settingsCommand.operation === "get"
      ? await readInstallationSettings(pgDatabase)
      : await withPgTransaction(
        pgDatabase,
        (transaction) =>
          updateInstallationSettings(
            transaction,
            settingsCommand.input,
            settingsCommand.expectedVersion,
            null,
          ),
      );
    console.log(JSON.stringify(settings));
  }
  if (task === "register-oauth-client") {
    const flags = parseFlags(process.argv.slice(3));
    // Only the client id is printed: it is public, and nothing else is a secret to leak.
    console.log(
      await registerOAuthClient(
        { pgDatabase, config: authConfig! },
        {
          name: flags.name ?? "",
          redirectUris: flags.redirectUris,
          scopes: (flags.scopes ?? "").split(/[ ,]+/).filter(Boolean),
        },
      ),
    );
  }
  if (task === "createsuperuser") {
    const email = await readPrompt("Email:");
    const displayName = await readPrompt("Display name:");
    const password = await readHidden("Password: ");
    const confirmation = await readHidden("Password (again): ");
    if (password !== confirmation) {
      throw new Error(AuthErrorCode.BootstrapPasswordMismatch);
    }
    const result = await createSuperuser(
      { pgDatabase, config: authConfig! },
      { email, displayName, password },
    );
    console.log(
      result.status === "already-complete"
        ? "Superuser bootstrap already complete."
        : "Superuser bootstrap complete.",
    );
  }
} catch (error) {
  if (task === "settings") {
    const code = error instanceof Error &&
        /^INSTALLATION_SETTINGS_[A-Z_]+$/.test(error.message)
      ? error.message
      : "INSTALLATION_SETTINGS_COMMAND_FAILED";
    console.error(`bakery-server settings: ${code}`);
    process.exitCode = 1;
  } else if (task === "register-oauth-client") {
    console.error(
      `bakery-server register-oauth-client: ${
        error instanceof Error && /^OAUTH_CLIENT_[A-Z_]+/.test(error.message)
          ? error.message
          : "OAUTH_CLIENT_REGISTRATION_FAILED"
      }`,
    );
    process.exitCode = 1;
  } else {
    if (task !== "createsuperuser") throw error;
    console.error(
      `bakery-server createsuperuser: ${bootstrapErrorCode(error)}`,
    );
    process.exitCode = 1;
  }
} finally {
  await Promise.all([closePgDatabase(pgDatabase), closeDatabase(db)]);
}
