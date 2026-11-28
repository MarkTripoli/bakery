import { assert, assertEquals } from "@std/assert";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import {
  type StoreDefinition,
  STORES,
} from "../../scripts/deploy/backup-runner/manifest.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const STATE_ROOT = "/var/lib/bakery/";
const DEPLOY_SCRIPTS = "scripts/deploy";
const PRODUCTION_COMPOSE = "infra/production/compose.yaml";
const KNOWN_DEPLOY_STATE = [
  "/var/lib/bakery/deploy/gate-approvals.json",
  "/var/lib/bakery/deploy/history.jsonl",
  "/var/lib/bakery/deploy/recovery",
  "/var/lib/bakery/deploy/state.json",
];
const LEFT_OUT_OF_BACKUPS: Readonly<Record<string, string>> = {
  "/var/lib/bakery/backup-runner":
    "the backup runner's own work directory, rebuilt by runtime.sh",
  "/var/lib/bakery/backup-runner/deno":
    "the backup runner's Deno cache, downloaded again on first use",
  "/var/lib/bakery/backups": "the backup sets themselves",
  "/var/lib/bakery/deploy":
    "only a directory; each file in it is listed on its own",
  "/var/lib/bakery/deploy/gate-approvals.json":
    "approvals for a release still waiting at a gate; after a restore the operator approves again",
  "/var/lib/bakery/deploy/history.jsonl":
    "the outbox of release messages not yet sent; a restore loses only those notices",
  "/var/lib/bakery/deploy/recovery":
    "records of recovery-launcher runs on this host, not product state",
  "/var/lib/bakery/release-target":
    "the release checkout the recovery launcher runs, rebuilt from the release artifacts",
  "/var/lib/bakery/wal-spool":
    "WAL waiting to be archived off-site, where point-in-time restore reads it",
};
const SEGMENT = /^(\{[^}\s]+\}|[A-Za-z0-9._-]+)/;
const CUT = new Set(["$", "*", "("]);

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

function pathsAfter(text: string, start: number): string[] {
  let prefixes = [""];
  const found: string[] = [];
  let index = start;
  while (text[index] === "/") {
    const match = SEGMENT.exec(text.slice(index + 1));
    if (match === null) break;
    const next = index + 1 + match[0].length;
    if (CUT.has(text[next] ?? "")) break;
    const names = match[1].startsWith("{")
      ? match[1].slice(1, -1).split(",")
      : [match[1]];
    if (names.some((name) => name.startsWith("."))) break;
    prefixes = prefixes.flatMap((prefix) =>
      names.map((name) => `${prefix}${name}/`)
    );
    found.push(...prefixes.map((prefix) => STATE_ROOT + prefix.slice(0, -1)));
    index = next;
  }
  return found;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stateVariables(text: string): string[] {
  const names = new Set<string>();
  for (
    const match of text.matchAll(
      /^\s*(?:export\s+|local\s+)?([A-Za-z_][A-Za-z0-9_]*)=["']?\/var\/lib\/bakery["']?\s*$/gm,
    )
  ) names.add(match[1]);
  return [...names];
}

function statePathsIn(text: string): string[] {
  const found: string[] = [];
  const anchors = [
    /\/var\/lib\/bakery(?=\/)/g,
    ...stateVariables(text).map((name) =>
      new RegExp(
        `\\$(?:\\{${escapeRegExp(name)}\\}|${
          escapeRegExp(name)
        }(?![A-Za-z0-9_]))"?(?=/)`,
        "g",
      )
    ),
  ];
  for (const anchor of anchors) {
    for (const match of text.matchAll(anchor)) {
      found.push(...pathsAfter(text, match.index + match[0].length));
    }
  }
  return found;
}

function deployScripts(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(ROOT, directory))) {
    const path = join(directory, entry);
    if (statSync(join(ROOT, path)).isDirectory()) {
      found.push(...deployScripts(path));
    } else if (!/[._]test\.|harness/.test(entry)) found.push(path);
  }
  return found;
}

function composeHostPaths(): string[] {
  const compose = parse(
    readFileSync(join(ROOT, PRODUCTION_COMPOSE), "utf8"),
  ) as { services?: Record<string, { volumes?: unknown[] }> };
  const found: string[] = [];
  for (const service of Object.values(compose.services ?? {})) {
    for (const volume of service.volumes ?? []) {
      const host = typeof volume === "string"
        ? volume.split(":")[0]
        : String((volume as { source?: unknown }).source ?? "");
      if (host.startsWith(STATE_ROOT)) {
        found.push(...pathsAfter(host, STATE_ROOT.length - 1));
      }
    }
  }
  return found;
}

function hostStatePaths(): string[] {
  const paths = new Set<string>(composeHostPaths());
  for (const script of deployScripts(DEPLOY_SCRIPTS)) {
    for (
      const path of statePathsIn(readFileSync(join(ROOT, script), "utf8"))
    ) paths.add(path);
  }
  return [...paths].sort();
}

function storeCovering(path: string): StoreDefinition | undefined {
  return STORES.find((store) =>
    store.paths.some((stored) =>
      path === stored || path.startsWith(stored + "/")
    )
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

Deno.test("every host state path is in a store or left out on purpose", () => {
  const paths = hostStatePaths();
  assertEquals(paths, [
    "/var/lib/bakery/backup-runner",
    "/var/lib/bakery/backup-runner/deno",
    "/var/lib/bakery/backups",
    "/var/lib/bakery/deploy",
    "/var/lib/bakery/deploy/gate-approvals.json",
    "/var/lib/bakery/deploy/history.jsonl",
    "/var/lib/bakery/deploy/recovery",
    "/var/lib/bakery/deploy/state.json",
    "/var/lib/bakery/incoming",
    "/var/lib/bakery/postgres",
    "/var/lib/bakery/redis",
    "/var/lib/bakery/redis/appendonlydir",
    "/var/lib/bakery/redis/dump.rdb",
    "/var/lib/bakery/release-target",
    "/var/lib/bakery/skills",
    "/var/lib/bakery/wal-spool",
    "/var/lib/bakery/worker",
    "/var/lib/bakery/worker/registration.json",
    "/var/lib/bakery/worker/shutdown-complete.json",
  ]);
  for (const path of KNOWN_DEPLOY_STATE) {
    assert(paths.includes(path), `${path} is no longer found`);
  }
  for (const path of paths) {
    const store = storeCovering(path);
    const reason = LEFT_OUT_OF_BACKUPS[path];
    assert(
      store !== undefined || reason !== undefined,
      `${path} is written by the product but is in no store and not left out`,
    );
    assert(
      store === undefined || reason === undefined,
      `${path} is both in ${store?.id} and left out`,
    );
  }
  assertEquals(
    Object.keys(LEFT_OUT_OF_BACKUPS).filter((path) => !paths.includes(path)),
    [],
  );
});

Deno.test("state paths are found through literals, state variables and mounts", () => {
  assertEquals(
    statePathsIn(
      'dir=/var/lib/bakery\nmkdir -p "$dir/attachments" "${dir}/a/b.json"\ncp /var/lib/bakery/{x,y} "$dir"/z/*\nmktemp /var/lib/bakery/w/.p-XX $dir/q-$stamp',
    ).sort(),
    [
      "/var/lib/bakery/a",
      "/var/lib/bakery/a/b.json",
      "/var/lib/bakery/attachments",
      "/var/lib/bakery/w",
      "/var/lib/bakery/x",
      "/var/lib/bakery/y",
      "/var/lib/bakery/z",
    ],
  );
  assert(composeHostPaths().includes("/var/lib/bakery/redis"));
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
