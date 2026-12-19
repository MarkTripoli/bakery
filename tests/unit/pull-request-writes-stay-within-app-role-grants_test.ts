import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const MODULES = join(ROOT, "apps", "server", "src", "modules");
const WRITERS = [
  join(MODULES, "integrations", "pull-requests.ts"),
  join(MODULES, "integrations", "pull-request-lifecycle.ts"),
];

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

function assignedColumns(source: string): string[] {
  const updates = source.matchAll(
    /update\s+bakery\.pull_requests\s+set\s+([\s\S]*?)\s+where\s/gi,
  );
  return [...updates].flatMap((update) =>
    [...(update[1] ?? "").matchAll(/(?:^|,)\s*([a-z_]+)\s*=(?!=)/g)].map(
      (assignment) => assignment[1] ?? "",
    )
  );
}

test("every column a pull request write sets is granted to the application role", async () => {
  const granted = new Set(
    (await migrationTexts()).flatMap(grantedUpdateColumns),
  );
  const assigned = new Set<string>();
  for (const writer of WRITERS) {
    for (const column of assignedColumns(await readFile(writer, "utf8"))) {
      assigned.add(column);
    }
  }
  assertEquals(assigned.has("run_id"), true);
  assertEquals(
    [...assigned].filter((column) => !granted.has(column)).sort(),
    [],
  );
});
