import { readFile, writeFile } from "node:fs/promises";
import process from "node:process";
import {
  closeDatabase,
  closePgDatabase,
  openDatabase,
  openPgDatabase,
} from "../../packages/persistence/src/postgres.ts";
import {
  readSecretsKeyConfig,
  readSkillFileRootConfig,
} from "../../packages/config/src/env.ts";
import {
  isSkillStorageBackend,
  SkillStorageBackend,
} from "../../apps/server/src/modules/catalog/skill-storage-config.ts";
import {
  readSkillStorageSettings,
  setSkillStorageBackend,
} from "../../apps/server/src/modules/catalog/skill-storage-settings.ts";
import {
  openResolvedSkillStore,
  resolveSkillStorage,
} from "../../apps/server/src/modules/catalog/storage-backend.ts";
import {
  assertReferencedInventory,
  collectSkillInventory,
  copySkillInventory,
  SkillInventorySchema,
  verifySkillInventory,
  withSkillStoragePause,
} from "./skill-object-migration.ts";

const USAGE =
  "Usage: inventory manifest.json | copy|verify|switch filesystem|r2 manifest.json | copy filesystem|r2 manifest.json --from filesystem|r2";

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  const fromAt = args.indexOf("--from");
  const fromName = fromAt === -1 ? undefined : args[fromAt + 1];
  const rest = fromAt === -1 ? args : args.toSpliced(fromAt, 2);
  if (
    command === undefined ||
    !["inventory", "copy", "verify", "switch"].includes(command)
  ) throw new Error(USAGE);
  const targetName = command === "inventory" ? undefined : rest[0];
  const manifestPath = command === "inventory" ? rest[0] : rest[1];
  if (
    !manifestPath || rest.length !== (command === "inventory" ? 1 : 2) ||
    (command !== "inventory" && !isSkillStorageBackend(targetName)) ||
    (fromAt !== -1 &&
      (command !== "copy" || !isSkillStorageBackend(fromName) ||
        fromName === targetName))
  ) throw new Error(USAGE);
  const env = process.env;
  const url = env.DATABASE_URL;
  if (!url) throw new Error("SKILL_STORAGE_OWNER_REQUIRED");
  const options = {
    filesystemRoot: readSkillFileRootConfig(env.BAKERY_SKILL_FILE_ROOT)?.root,
    secretsKey: readSecretsKeyConfig(env),
    allowLoopbackEndpoint: env.BAKERY_ENV === "test",
  };
  const database = openDatabase(url);
  const settingsDatabase = openPgDatabase(url, 2);
  const opened: Array<() => void> = [];
  const open = async (
    backend: SkillStorageBackend,
    settings: Awaited<
      ReturnType<typeof readSkillStorageSettings>
    >,
  ) => {
    const live = openResolvedSkillStore(
      await resolveSkillStorage(settingsDatabase, settings, options, backend),
    );
    opened.push(live.close);
    return live.store;
  };
  try {
    await withSkillStoragePause(database, async () => {
      const settings = await readSkillStorageSettings(settingsDatabase);
      const active = settings?.backend ?? SkillStorageBackend.Filesystem;
      if (command === "verify") {
        const inventory = SkillInventorySchema.parse(
          JSON.parse(await readFile(manifestPath, "utf8")),
        );
        await assertReferencedInventory(database, inventory);
        await verifySkillInventory(
          await open(targetName as SkillStorageBackend, settings),
          inventory,
        );
        return;
      }
      const sourceName = isSkillStorageBackend(fromName) ? fromName : active;
      const source = await open(sourceName, settings);
      const inventory = await collectSkillInventory(source);
      const filling = fromAt !== -1;
      if (!filling) await assertReferencedInventory(database, inventory);
      if (command === "inventory") {
        await writeFile(
          manifestPath,
          JSON.stringify(inventory, null, 2) + "\n",
          { mode: 0o600, flag: "wx" },
        );
        return;
      }
      if (targetName === sourceName) {
        throw new Error("SKILL_STORAGE_TARGET_IS_ACTIVE");
      }
      const target = await open(targetName as SkillStorageBackend, settings);
      if (command === "copy") {
        await copySkillInventory(source, target, inventory);
      } else await verifySkillInventory(target, inventory);
      const written = filling ? await collectSkillInventory(target) : inventory;
      if (filling) await assertReferencedInventory(database, written);
      await writeFile(
        manifestPath,
        JSON.stringify(written, null, 2) + "\n",
        { mode: 0o600, flag: "wx" },
      );
      if (command === "switch") {
        if (settings === null) {
          throw new Error("SKILL_STORAGE_SETTINGS_REQUIRED");
        }
        await setSkillStorageBackend(
          settingsDatabase,
          settings.version,
          targetName as SkillStorageBackend,
          {
            previous: active,
            operator: env.BAKERY_OPERATOR || env.USER || env.LOGNAME ||
              "unknown",
          },
        );
      }
    });
  } finally {
    for (const close of opened) close();
    await closePgDatabase(settingsDatabase);
    await closeDatabase(database);
  }
  console.log(
    command === "switch"
      ? "Skill object switch verified and written to the database; restore application access, then restart writers."
      : "Skill object operation verified.",
  );
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const cause = /^SKILL_[A-Z_]+$/.test(message) ? ` (${message})` : "";
    console.error(
      `SKILL_STORAGE_OPERATION_FAILED${cause}: keep writers stopped; verify configuration, pause and inventory.`,
    );
    process.exit(1);
  }
}
