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

async function grantedInsertColumns(): Promise<Set<string>> {
  const granted = new Set<string>();
  const pattern =
    /grant\s+insert\s*\(([^)]*)\)\s*on\s+bakery\.questions\s+to\s+bakery_app/gi;
  for (const path of await filesUnder(root, ".sql")) {
    if (!path.includes("/migrations/")) continue;
    for (const match of (await readFile(path, "utf8")).matchAll(pattern)) {
      for (const column of columnList(match[1] ?? "")) granted.add(column);
    }
  }
  return granted;
}

async function serverInsertedColumns(): Promise<Map<string, string>> {
  const inserted = new Map<string, string>();
  const pattern = /insert\s+into\s+bakery\.questions\s*\(([^)]*)\)/gi;
  for (const path of await filesUnder(root, ".ts")) {
    if (path.endsWith("_test.ts")) continue;
    for (const match of (await readFile(path, "utf8")).matchAll(pattern)) {
      for (const column of columnList(match[1] ?? "")) {
        inserted.set(column, path.slice(root.length));
      }
    }
  }
  return inserted;
}

test("every column the server inserts into bakery.questions is granted to the app role", async () => {
  const granted = await grantedInsertColumns();
  const inserted = await serverInsertedColumns();
  const ungranted = [...inserted]
    .filter(([column]) => !granted.has(column))
    .map(([column, path]) => `${column} (${path})`)
    .sort();
  assertEquals(inserted.has("plan_version_id"), true);
  assertEquals(ungranted, []);
});
