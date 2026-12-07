import { test } from "node:test";
import { normalize } from "node:path/posix";
import { assert, assertEquals } from "../helpers/assert.ts";
import { BAKERY_MIGRATION_SOURCES } from "../../apps/server/src/migration-sources.ts";
import { readFile } from "node:fs/promises";

/**
 * The migration runner reads every registered module's migration directory,
 * and Deno allows a read only for a path a launch explicitly named. That makes
 * the same list exist twice: `apps/server/package.json` for a plain
 * `pnpm migrate`, and `infra/compose.yaml` for the containerized stack. #549
 * added the `artifact-kinds` module to the first and not the second, so every
 * fresh worktree stack died on `NotCapable: Requires read access to
 * .../artifact-kinds/migrations/bakery` while a host-run migrate was fine.
 *
 * The set of directories is not guessed here: `BAKERY_MIGRATION_SOURCES` is the
 * registry the runner itself loads (`tasks.ts`), and `tests/rails/
 * migration-sources-registry_test.ts` proves it covers every directory on disk.
 * So this test asks one question only — do both launch paths name every root the
 * registry declares? — and cannot drift from the runner.
 *
 * Deriving the set from the tree instead was the earlier mistake: the platform
 * source roots at `platform/migrations` (its first migration creates the
 * pgcrypto extension) while modules root at `migrations/bakery`, so a walk of
 * `modules/&#42;/migrations/bakery/` skipped the platform bootstrap entirely and
 * would report agreement while `pnpm migrate` could not read it.
 */
const REPO = new URL("../../", import.meta.url);
const PACKAGE_JSON = new URL("apps/server/package.json", REPO);
const COMPOSE = new URL("infra/compose.yaml", REPO);

/**
 * Every registered root, relative to `apps/server` and with the layer folder
 * dropped.
 *
 * The registry roots at the layer (`migrations/bakery`, or `migrations` for the
 * platform source, which has no layer). A launch grants a directory and Deno
 * allows a read anywhere beneath it, so the grant that covers a root names its
 * `migrations` ancestor — `src/modules/auth/migrations` covers
 * `src/modules/auth/migrations/bakery`. Comparing at the `migrations` directory
 * is therefore the question the runner actually needs answered.
 */
function registeredRoots(): string[] {
  const serverPrefix = new URL("apps/server/", REPO).pathname;
  const roots = BAKERY_MIGRATION_SOURCES.map((source) => {
    const path = new URL(source.root).pathname.slice(serverPrefix.length)
      .replace(/\/$/, "");
    const at = path.lastIndexOf("/migrations");
    return at === -1 ? path : path.slice(0, at + "/migrations".length);
  });
  return [...new Set(roots)].sort();
}

/**
 * The `--allow-read=` path list in a launch command, split into entries. Both
 * the package script and the compose service spell the same relative paths.
 */
function allowReadEntries(command: string): string[] {
  if (/^\s*node\s/.test(command) || /^\s*- node$/m.test(command)) {
    assert(
      /\s--permission(\s|$)/.test(command),
      `node launch without --permission: ${command.slice(0, 120)}`,
    );
    const grants = [...command.matchAll(/--allow-fs-read=([^\s"']+)/g)]
      .map((match) => match[1].replace(/\/$/, ""));
    assert(
      grants.length > 0,
      `no --allow-fs-read= in: ${command.slice(0, 120)}`,
    );
    return grants;
  }
  const match = command.match(/--allow-read=([^\s"']+)/);
  assert(match, `no --allow-read= list in: ${command.slice(0, 120)}`);
  return match[1].split(",").filter(Boolean);
}

/**
 * One top-level compose service's text, bounded by the next service.
 *
 * Slicing from `migrate:` to the end of the file would also read every service
 * after it, so a `--allow-read` line belonging to `server` or `worker` could
 * satisfy this assertion while `migrate` itself could not read the directory.
 * That cannot produce a false pass on its own — the list-agreement assertion
 * still compares both launch paths — but it would blame drift for a missing
 * migration line, so the slice stops at the next service header.
 */
function serviceBlock(compose: string, name: string): string {
  const header = `\n  ${name}:`;
  const start = compose.indexOf(header);
  if (start === -1) return "";
  const rest = compose.slice(start + header.length);
  const next = rest.search(/\n\s{2}[a-z][a-z-]*:\s*$/m);
  return next === -1 ? rest : rest.slice(0, next);
}

/**
 * The `--allow-read=` entries a launch path must hold, one per registered root.
 *
 * The two launches run from different working directories: the package script
 * from `apps/server`, the compose service from the repository root. So the same
 * directory is spelled `src/platform/migrations` in one and
 * `apps/server/src/platform/migrations` in the other; each caller passes the
 * prefix its own launch uses.
 */
function expectedEntries(roots: string[], prefix: string): string[] {
  return roots.map((root) => `${prefix}${root}`);
}

test("every launch path may read every registered migration root", async () => {
  const roots = registeredRoots();
  assert(roots.length > 0, "BAKERY_MIGRATION_SOURCES is empty");
  const subject = roots.join(", ");

  const pkg = JSON.parse(await readFile(PACKAGE_JSON, "utf8"));
  assert(
    typeof pkg.scripts?.migrate === "string",
    "apps/server/package.json has no migrate script",
  );
  const fromPackage = allowReadEntries(pkg.scripts.migrate);
  for (const entry of expectedEntries(roots, "")) {
    assert(
      fromPackage.includes(entry),
      `package.json migrate cannot read ${entry} (registered: ${subject})`,
    );
  }

  const compose = await readFile(COMPOSE, "utf8");
  const migrateService = serviceBlock(compose, "migrate");
  assert(
    migrateService.length > 0,
    "infra/compose.yaml has no migrate service",
  );
  const fromCompose = allowReadEntries(migrateService);
  for (const entry of expectedEntries(roots, "apps/server/")) {
    assert(
      fromCompose.includes(entry),
      `infra/compose.yaml migrate cannot read ${entry} (registered: ${subject})`,
    );
  }

  assertEquals(
    fromCompose.map((entry) => normalize(entry)).sort(),
    fromPackage.map((entry) => normalize(`apps/server/${entry}`)).sort(),
    "compose and package.json disagree about which migration directories are readable",
  );
});

test("neither migrate launch may read the whole repository", async () => {
  const pkg = JSON.parse(await readFile(PACKAGE_JSON, "utf8"));
  const fromPackage = allowReadEntries(pkg.scripts.migrate).map((entry) =>
    normalize(`apps/server/${entry}`)
  );
  const compose = await readFile(COMPOSE, "utf8");
  const fromCompose = allowReadEntries(serviceBlock(compose, "migrate")).map(
    (entry) => normalize(entry),
  );
  for (const grants of [fromPackage, fromCompose]) {
    assertEquals(
      grants.filter((entry) => entry === "." || entry.startsWith("..")),
      [],
    );
    assert(grants.includes("apps/server"));
    assert(grants.includes("packages"));
    assert(grants.includes("node_modules"));
  }
});
