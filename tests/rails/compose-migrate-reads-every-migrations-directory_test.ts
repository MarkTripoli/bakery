import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { assert } from "../helpers/assert.ts";

// Every entry point that runs `apps/server/src/tasks.ts migrate` (or boots the
// server, which migrates first) does so under an explicit `--allow-read` list
// of migration directories. That list is the only thing that lets the runner
// enumerate them, and every copy is maintained by hand.
//
// It has gone stale twice: `apps/server/src/modules/artifact-kinds/migrations`
// was missing from the compose migrate service, so every local stack died in the
// migrate container with `NotCapable: Requires read access to
// .../artifact-kinds/migrations` before the server could start; later the same
// directory and `mcp` were still missing from the deploy script, the browser
// and e2e harnesses, and the 0049 data-migration test, each of which spawns its
// own migrate process. Nothing caught it, because the unit and rails lanes run
// migrations in-process with the lane's own permissions and never execute these
// commands.
//
// This rail enumerates the migration directories that actually exist and asks
// whether every command names each one. It reads the files rather than
// importing them: each is the artifact a process actually reads, and a
// TypeScript view of it could drift from what that process sees.

const ROOT = new URL("../../", import.meta.url);
const SERVER_SRC = new URL("../../apps/server/src/", import.meta.url);

/**
 * Where each copy of the list lives, and the directory its relative paths start
 * from (`apps/server` for commands run from the server package).
 */
const ENTRY_POINTS = [
  { file: "infra/compose.yaml", base: "" },
  { file: "apps/server/package.json", base: "apps/server/" },
  { file: "scripts/deploy/runtime.sh", base: "apps/server/" },
] as const;

/** Every directory under apps/server/src that holds a `migrations` child. */
async function migrationRoots(dir: URL, prefix = ""): Promise<string[]> {
  const roots: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const child = new URL(`${entry.name}/`, dir);
    const relative = `${prefix}${entry.name}`;
    if (entry.name === "migrations") {
      roots.push(`apps/server/src/${relative}`);
      continue;
    }
    roots.push(...await migrationRoots(child, `${relative}/`));
  }
  return roots;
}

const LIST_ITEM_GRANT = /^\s*- --allow-fs-read=/;

function commandsOf(text: string): string[] {
  const commands: string[] = [];
  let listed: string[] = [];
  for (const line of text.split("\n")) {
    if (LIST_ITEM_GRANT.test(line)) {
      listed.push(line);
      continue;
    }
    if (listed.length > 0) commands.push(listed.join(" "));
    listed = [];
    commands.push(line);
  }
  if (listed.length > 0) commands.push(listed.join(" "));
  return commands;
}

/**
 * The migration directories a file grants, as repository-relative paths. A file
 * may hold several commands (package.json has `migrate` and `startup`); each
 * line that grants migration directories is returned on its own.
 */
async function grants(
  entry: typeof ENTRY_POINTS[number],
): Promise<string[][]> {
  const text = await readFile(new URL(entry.file, ROOT), "utf8");
  return commandsOf(text)
    .flatMap((line) => {
      const granted = [...line.matchAll(/--allow-(?:fs-)?read=([^\s"'`]+)/g)];
      if (granted.length === 0 || !line.includes("migrations")) return [];
      const paths = granted
        .flatMap((match) => match[1].split(","))
        .filter((path) => path.endsWith("migrations"))
        .map((path) =>
          path.startsWith("apps/") ? path : `${entry.base}${path}`
        );
      // A command that grants only a few directories is a generator for one
      // module (auth:migrations:generate), not a migrate entry point.
      return paths.length >= 5 ? [paths] : [];
    });
}

test("every migrate entry point may read every migrations directory", async () => {
  const roots = await migrationRoots(SERVER_SRC);
  assert(
    roots.length >= 5,
    `expected the migration directories to be discoverable, found ${roots.length}; the walk is broken rather than the lists`,
  );
  for (const entry of ENTRY_POINTS) {
    const lists = await grants(entry);
    assert(
      lists.length > 0,
      `${entry.file} no longer grants read access to the migrations directories; this rail needs rewriting rather than deleting if that moved`,
    );
    for (const granted of lists) {
      const have = new Set(granted);
      const missing = roots.filter((root) => !have.has(root)).sort();
      assert(
        missing.length === 0,
        `${entry.file} cannot read these migrations directories, so a process it starts dies with NotCapable before it can migrate: ${
          missing.join(", ")
        }`,
      );
    }
  }
});

test("the browser lane starts its server on node, so it holds no read list to keep current", async () => {
  const config = await readFile(
    new URL("tests/browser/playwright.config.ts", ROOT),
    "utf8",
  );
  assert(config.includes('"node --import ./scripts/node-test/register.mjs '));
  assert(!config.includes("--allow-read"));
});

test("the 0049 data-migration test starts migrate on node, so it holds no read list to keep current", async () => {
  const source = await readFile(
    new URL(
      "tests/integration/implement-applications-repositories-and-immutable-onboarding-profiles_test.ts",
      ROOT,
    ),
    "utf8",
  );
  assert(source.includes('args: [...nodeScriptArgs(), "src/tasks.ts", task]'));
  assert(!source.includes("--allow-read"));
});

test("the e2e client registration reads the whole image, so it holds no read list to keep current", async () => {
  const helper = await readFile(
    new URL("tests/e2e/helpers/register-oauth-client.ts", ROOT),
    "utf8",
  );
  assert(helper.includes('"--allow-fs-read=/workspace",'));
  assert(!helper.includes("migrations"));
});

test("no migrate entry point grants a migrations directory that does not exist", async () => {
  // The other direction: a rename leaves the old path granted and the new one
  // unreadable, and the failure looks identical to the case above.
  const roots = new Set(await migrationRoots(SERVER_SRC));
  for (const entry of ENTRY_POINTS) {
    for (const granted of await grants(entry)) {
      const stale = granted.filter((path) => !roots.has(path)).sort();
      assert(
        stale.length === 0,
        `${entry.file} grants read access to paths that hold no migrations: ${
          stale.join(", ")
        }`,
      );
    }
  }
});
