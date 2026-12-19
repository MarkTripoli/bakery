import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const SERVER_SRC = join(ROOT, "apps", "server", "src");
const MODULES = join(SERVER_SRC, "modules");
const KNOWN_UPDATE_STATEMENTS = 4;

async function serverSources(): Promise<string[]> {
  const entries = await readdir(SERVER_SRC, { recursive: true });
  return entries
    .filter((entry) => entry.endsWith(".ts"))
    .map((entry) => join(SERVER_SRC, entry));
}

async function migrationTexts(): Promise<string[]> {
  const texts: string[] = [];
  for (const module of await readdir(MODULES)) {
    const folder = join(MODULES, module, "migrations", "bakery");
    const files = await readdir(folder).catch(() => [] as string[]);
    for (const name of files.filter((file) => file.endsWith(".sql"))) {
      texts.push(await readFile(join(folder, name), "utf8"));
    }
  }
  return texts;
}

function grantedUpdateColumns(sql: string): string[] {
  const grants = sql.matchAll(
    /grant\s+update\s*\(([^)]*)\)\s*on\s+bakery\.pull_requests\s+to\s+bakery_app/gi,
  );
  return [...grants].flatMap((grant) =>
    (grant[1] ?? "").split(",").map((column) => column.trim())
  );
}

function updateAssignments(source: string): string[] {
  const updates = source.matchAll(
    /update\s+bakery\.pull_requests\s+set\s+([\s\S]*?)\s+where\s/gi,
  );
  return [...updates].map((update) => update[1] ?? "");
}

function assignedColumns(assignments: string): string[] {
  return [...assignments.matchAll(/(?:^|,)\s*([a-z_]+)\s*=(?!=)/g)].map(
    (assignment) => assignment[1] ?? "",
  );
}

test("every column a pull request write sets is granted to the application role", async () => {
  const granted = new Set(
    (await migrationTexts()).flatMap(grantedUpdateColumns),
  );
  const statements: string[] = [];
  for (const path of await serverSources()) {
    statements.push(...updateAssignments(await readFile(path, "utf8")));
  }
  const assigned = new Set(statements.flatMap(assignedColumns));
  assertEquals(statements.length >= KNOWN_UPDATE_STATEMENTS, true);
  assertEquals(assigned.has("run_id"), true);
  assertEquals(
    [...assigned].filter((column) => !granted.has(column)).sort(),
    [],
  );
});
