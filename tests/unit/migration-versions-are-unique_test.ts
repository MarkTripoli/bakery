import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { declaredDataVersion } from "../../scripts/ci/check-migration-order.ts";
import { readdir, readFile } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { isNotFound } from "@bakery/config/process";

/**
 * The migration runner sorts every module's migrations together and refuses a
 * repeated version with `DATA_MIGRATION_NAME_INVALID` (data-migrate.ts). Two
 * branches that each take "the next number" can therefore both be green on
 * their own and only fail once both are merged, which is a merge-time failure
 * in the one place nobody is running SQL.
 *
 * This walks the tree the same way the runner does, so the collision surfaces
 * in a normal unit lane instead.
 */
const MODULES = new URL("../../apps/server/src/modules/", import.meta.url);

async function migrationVersions(): Promise<
  { version: string; path: string }[]
> {
  const found: { version: string; path: string }[] = [];
  for (const module of await readdir(MODULES, { withFileTypes: true })) {
    if (!module.isDirectory()) continue;
    const bakery = new URL(`${module.name}/migrations/bakery/`, MODULES);
    let entries: Dirent[];
    try {
      entries = [];
      for (const entry of await readdir(bakery, { withFileTypes: true })) {
        entries.push(entry);
      }
    } catch {
      continue; // this module keeps no baked migrations
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".sql")) continue;
      found.push({ version: entry.name, path: `${module.name}/${entry.name}` });
    }
  }
  return found;
}

test("no two modules claim the same migration version", async () => {
  const versions = await migrationVersions();
  assert(
    versions.length > 100,
    `expected the baked migration set, found ${versions.length}`,
  );

  const seen = new Map<string, string>();
  const collisions: string[] = [];
  for (const { version, path } of versions) {
    const prefix = version.slice(0, 4);
    const owner = seen.get(prefix);
    if (owner === undefined) {
      seen.set(prefix, path);
    } else {
      collisions.push(`${prefix}: ${owner} and ${path}`);
    }
  }
  assertEquals(
    collisions,
    [],
    "two branches took the same migration number; the runner rejects the " +
      "merged tree with DATA_MIGRATION_NAME_INVALID",
  );
});

test("a migration file name matches the runner's accepted shape", async () => {
  // The same expression the runner applies before it will execute a file.
  const accepted = /^\d{4}_[a-z0-9_]+$/;
  const rejected = (await migrationVersions())
    .map(({ version }) => version.replace(/\.sql$/, ""))
    .filter((version) => !accepted.test(version));
  assertEquals(rejected, []);
});

test("the notifications migration sorts after every migration it follows", async () => {
  // Lexicographic on the version prefix is how the runner orders the set, so a
  // renumber has to keep the file where it was or the inbox table would be
  // created before the tables its foreign keys name.
  const versions = (await migrationVersions())
    .map(({ version }) => version.replace(/\.sql$/, ""))
    .sort((left, right) => left.localeCompare(right));
  const notifications = versions.findIndex((version) =>
    version.endsWith("_notifications")
  );
  assert(notifications > 0, "the notifications migration is missing");
  assert(
    versions[notifications] > "0171",
    "notifications must follow the artifact-kinds migration it merges after",
  );
});

async function declaredDataVersions(): Promise<
  { version: string; path: string }[]
> {
  const found: { version: string; path: string }[] = [];
  for (const module of await readdir(MODULES, { withFileTypes: true })) {
    if (!module.isDirectory()) continue;
    const data = new URL(`${module.name}/migrations/data/`, MODULES);
    const entries: Dirent[] = [];
    try {
      for (const entry of await readdir(data, { withFileTypes: true })) {
        entries.push(entry);
      }
    } catch (error) {
      if (isNotFound(error)) continue;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
      const path = `${module.name}/${entry.name}`;
      const source = await readFile(new URL(entry.name, data), "utf8");
      found.push({ version: declaredDataVersion(path, source), path });
    }
  }
  return found;
}

test("no two data migrations declare the same version", async () => {
  const versions = await declaredDataVersions();
  assert(
    versions.length > 10,
    `expected the data migration set, found ${versions.length}`,
  );
  const owners = new Map<string, string>();
  const collisions: string[] = [];
  for (const { version, path } of versions) {
    const owner = owners.get(version);
    if (owner === undefined) owners.set(version, path);
    else collisions.push(`${version}: ${owner} and ${path}`);
  }
  assertEquals(collisions, []);
});
