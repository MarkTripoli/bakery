import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const root = new URL("../../apps/server/src/", import.meta.url).pathname;

async function filesUnder(
  directory: string,
  suffix: string,
): Promise<string[]> {
  const entries = await readdir(directory, {
    withFileTypes: true,
    recursive: true,
  });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
    .map((entry) => join(entry.parentPath, entry.name));
}

function columnList(text: string): string[] {
  return text.split(",").map((column) => column.trim()).filter((column) =>
    column !== ""
  );
}

async function grantedColumns(privilege: string): Promise<Set<string>> {
  const granted = new Set<string>();
  const pattern = new RegExp(
    `grant\\s+${privilege}\\s*\\(([^)]*)\\)\\s*on\\s+bakery\\.questions\\s+to\\s+bakery_app`,
    "gi",
  );
  for (const path of await filesUnder(root, ".sql")) {
    if (!path.includes("/migrations/")) continue;
    for (const match of (await readFile(path, "utf8")).matchAll(pattern)) {
      for (const column of columnList(match[1] ?? "")) granted.add(column);
    }
  }
  return granted;
}

async function serverWrittenColumns(
  pattern: RegExp,
  columnsOf: (clause: string) => string[],
): Promise<Map<string, string[]>> {
  const written = new Map<string, string[]>();
  for (const path of await filesUnder(root, ".ts")) {
    if (path.endsWith("_test.ts")) continue;
    for (const match of (await readFile(path, "utf8")).matchAll(pattern)) {
      for (const column of columnsOf(match[1] ?? "")) {
        const paths = written.get(column) ?? [];
        const relative = path.slice(root.length);
        if (!paths.includes(relative)) paths.push(relative);
        written.set(column, paths);
      }
    }
  }
  return written;
}

function assignedColumns(setClause: string): string[] {
  return [...setClause.matchAll(/(?:^|,)\s*([a-z_]+)\s*=/gi)].map((match) =>
    match[1] ?? ""
  );
}

function ungranted(
  written: Map<string, string[]>,
  granted: Set<string>,
): string[] {
  return [...written]
    .filter(([column]) => !granted.has(column))
    .map(([column, paths]) => `${column} (${[...paths].sort().join(", ")})`)
    .sort();
}

test("every column the server inserts into bakery.questions is granted to the app role", async () => {
  const inserted = await serverWrittenColumns(
    /insert\s+into\s+bakery\.questions\s*\(([^)]*)\)/gi,
    columnList,
  );
  assertEquals(inserted.has("plan_version_id"), true);
  assertEquals(ungranted(inserted, await grantedColumns("insert")), []);
});

test("every column the server updates on bakery.questions is granted to the app role", async () => {
  const updated = await serverWrittenColumns(
    /update\s+bakery\.questions(?:\s+q)?\s+set\s+([\s\S]*?)\s(?:where|from|returning)\s/gi,
    assignedColumns,
  );
  assertEquals(updated.has("status"), true);
  assertEquals(ungranted(updated, await grantedColumns("update")), []);
});
