import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assert, assertEquals } from "../helpers/assert.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const workerDirectory = join(root, "apps/worker");

type Workspace = Readonly<{ directory: string; exports: unknown }>;

function workspacePackages(): ReadonlyMap<string, Workspace> {
  const found = new Map<string, Workspace>();
  for (const base of ["packages", "apps"]) {
    for (const entry of readdirSync(join(root, base))) {
      const manifest = join(root, base, entry, "package.json");
      if (!existsSync(manifest)) continue;
      const parsed = JSON.parse(readFileSync(manifest, "utf8")) as {
        name?: string;
        exports?: unknown;
      };
      if (parsed.name === undefined) continue;
      found.set(parsed.name, {
        directory: join(root, base, entry),
        exports: parsed.exports,
      });
    }
  }
  return found;
}

function exportTarget(target: unknown): string | null {
  if (typeof target === "string") return target;
  if (target === null || typeof target !== "object") return null;
  const conditions = target as Record<string, unknown>;
  return exportTarget(
    conditions.default ?? conditions.import ?? Object.values(conditions)[0],
  );
}

function resolveWorkspaceImport(
  specifier: string,
  packages: ReadonlyMap<string, Workspace>,
): string | null {
  const parts = /^(@[^/]+\/[^/]+|[^/@][^/]*)(\/.*)?$/.exec(specifier);
  if (parts === null) return null;
  const workspace = packages.get(parts[1]);
  if (workspace === undefined) return null;
  const key = parts[2] === undefined ? "." : `.${parts[2]}`;
  const exports = workspace.exports as Record<string, unknown> | undefined;
  const target = exportTarget(exports?.[key]);
  return target === null ? null : resolve(workspace.directory, target);
}

export function nonErasableSyntax(source: string): string | null {
  try {
    stripTypeScriptTypes(source, { mode: "strip" });
    return null;
  } catch (error) {
    return (error as Error).message.split("\n")[0];
  }
}

function importGraph(entries: readonly string[]): ReadonlySet<string> {
  const packages = workspacePackages();
  const seen = new Set<string>();
  const pending = [...entries];
  const reference = /(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g;
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (seen.has(file) || !file.endsWith(".ts")) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(reference)) {
      const specifier = match[1];
      const target = specifier.startsWith(".")
        ? resolve(dirname(file), specifier)
        : resolveWorkspaceImport(specifier, packages);
      if (target !== null && existsSync(target) && statSync(target).isFile()) {
        pending.push(target);
      }
    }
  }
  return seen;
}

function workerEntries(): readonly string[] {
  const scripts = readdirSync(join(workerDirectory, "scripts"))
    .filter((name) => name.endsWith(".ts"))
    .map((name) => join(workerDirectory, "scripts", name));
  return [
    join(workerDirectory, "src/main.ts"),
    join(workerDirectory, "src/index.ts"),
    join(workerDirectory, "src/net-guard-bootstrap.ts"),
    ...scripts,
  ];
}

test("the worker runs under strip-only TypeScript: nothing it imports needs a transform", () => {
  const files = importGraph(workerEntries());
  assert(files.size > 100, `the import graph found only ${files.size} files`);
  const offenders = [...files].flatMap((file) => {
    const problem = nonErasableSyntax(readFileSync(file, "utf8"));
    return problem === null
      ? []
      : [`${file.slice(root.length + 1)}: ${problem}`];
  });
  assertEquals(offenders, []);
});

test("the check names the TypeScript that strip-only mode cannot erase", () => {
  const parameterProperty =
    "class A { constructor(private readonly a: number) {} }";
  const enumeration = "enum Mode { On, Off }";
  const namespaceValue = "namespace N { export const a = 1; }";
  const erasable =
    "class A { readonly #a: number; constructor(a: number) { this.#a = a; } }";
  assert(nonErasableSyntax(parameterProperty) !== null);
  assert(nonErasableSyntax(enumeration) !== null);
  assert(nonErasableSyntax(namespaceValue) !== null);
  assertEquals(nonErasableSyntax(erasable), null);
});
