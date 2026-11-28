import { assert, assertEquals } from "@std/assert";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type StoreDefinition,
  STORES,
} from "../../scripts/deploy/backup-runner/manifest.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const STATE_ROOT = "/var/lib/bakery/";
const BACKUP_MACHINERY_PATHS = [
  "/var/lib/bakery/backups",
  "/var/lib/bakery/backup-runner",
  "/var/lib/bakery/wal-spool",
];
const HOST_SCRIPTS = [
  "scripts/deploy/bootstrap-host.sh",
  "scripts/deploy/runtime.sh",
];

function ownersOf(store: StoreDefinition): readonly string[] {
  return store.owners.map((owner) => owner.module);
}

function migrationModules(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(ROOT, directory))) {
    if (entry === "node_modules") continue;
    const path = join(ROOT, directory, entry);
    if (!statSync(path).isDirectory()) continue;
    if (entry === "migrations") found.push(relative(ROOT, dirname(path)));
    else found.push(...migrationModules(relative(ROOT, path)));
  }
  return found;
}

function hostStateDirectories(): string[] {
  const directories = new Set<string>();
  for (const script of HOST_SCRIPTS) {
    const text = readFileSync(join(ROOT, script), "utf8");
    for (
      const match of text.matchAll(
        /\/var\/lib\/bakery\/(\{[^}]+\}|[A-Za-z0-9_-]+)/g,
      )
    ) {
      const names = match[1].startsWith("{")
        ? match[1].slice(1, -1).split(",")
        : [match[1]];
      for (const name of names) directories.add(STATE_ROOT + name);
    }
  }
  return [...directories].sort();
}

function covers(store: StoreDefinition, directory: string): boolean {
  return store.paths.some((path) =>
    path === directory || path.startsWith(directory + "/")
  );
}

Deno.test("every store names at least one owner, each a real module", () => {
  for (const store of STORES) {
    const owners = store.owners;
    assert(owners.length > 0, `${store.id} names no owner`);
    for (const owner of owners) {
      assert(
        existsSync(join(ROOT, owner.module)),
        `${store.id} names ${owner.module}, which does not exist`,
      );
      assert(
        owner.issue === null ||
          (Number.isInteger(owner.issue) && owner.issue > 0),
        `${store.id} names a bad issue for ${owner.module}`,
      );
    }
  }
});

Deno.test("every module that writes Postgres tables owns a Postgres store", () => {
  const modules = [
    ...migrationModules("apps"),
    ...migrationModules("packages"),
  ];
  assert(modules.length > 0, "found no migrations directories");
  const postgresOwners = new Set(
    STORES.filter((store) => store.id === "postgres-bakery").flatMap(ownersOf),
  );
  for (const module of modules) {
    assert(
      postgresOwners.has(module),
      `${module} has migrations but is not an owner of postgres-bakery`,
    );
  }
});

Deno.test("every host state directory is covered by a store", () => {
  const directories = hostStateDirectories();
  assertEquals(
    directories,
    [
      "/var/lib/bakery/backup-runner",
      "/var/lib/bakery/backups",
      "/var/lib/bakery/deploy",
      "/var/lib/bakery/incoming",
      "/var/lib/bakery/postgres",
      "/var/lib/bakery/redis",
      "/var/lib/bakery/skills",
      "/var/lib/bakery/wal-spool",
      "/var/lib/bakery/worker",
    ],
  );
  for (const directory of directories) {
    if (BACKUP_MACHINERY_PATHS.includes(directory)) continue;
    assert(
      STORES.some((store) => covers(store, directory)),
      `${directory} is written by the product but no store covers it`,
    );
  }
});

Deno.test("every store path is a host path the product writes", () => {
  for (const store of STORES) {
    for (const path of store.paths) {
      assert(
        path.startsWith(STATE_ROOT) || path.startsWith("/etc/bakery"),
        `${store.id} lists ${path}, outside the host state roots`,
      );
    }
  }
});
