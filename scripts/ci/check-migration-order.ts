const LEDGER_PATHS = {
  bakery:
    /^apps\/server\/src\/(?:platform\/migrations|modules\/[^/]+\/migrations\/bakery)\/(\d{4}_[a-z0-9_]+)\.sql$/,
  data:
    /^apps\/server\/src\/modules\/[^/]+\/migrations\/data\/(\d{4}_[a-z0-9_]+)\.ts$/,
  provider:
    /^apps\/server\/src\/modules\/[^/]+\/migrations\/provider\/(\d{4}_[a-z0-9_]+)\.sql$/,
} as const;

export type MigrationLedger = keyof typeof LEDGER_PATHS;

export const MIGRATION_LEDGERS = Object.keys(LEDGER_PATHS) as MigrationLedger[];

const DECLARED_DATA_VERSION = /\bversion:\s*"(\d{4}_[a-z0-9_]+)"/;

export type ReadSource = (path: string) => Promise<string>;

export function declaredDataVersion(path: string, source: string): string {
  const match = DECLARED_DATA_VERSION.exec(source);
  if (!match?.[1]) {
    throw new Error(`DATA_MIGRATION_VERSION_NOT_DECLARED:${path}`);
  }
  return match[1];
}

export function migrationVersions(
  ledger: MigrationLedger,
  paths: readonly string[],
): string[] {
  return migrationPaths(ledger, paths).map(({ version }) => version).sort();
}

function migrationPaths(
  ledger: MigrationLedger,
  paths: readonly string[],
): { path: string; version: string }[] {
  return paths.flatMap((path) => {
    const match = LEDGER_PATHS[ledger].exec(path);
    return match?.[1] ? [{ path, version: match[1] }] : [];
  });
}

export async function ledgerVersions(
  ledger: MigrationLedger,
  paths: readonly string[],
  readSource: ReadSource,
): Promise<string[]> {
  const files = migrationPaths(ledger, paths);
  if (ledger !== "data") return files.map(({ version }) => version).sort();
  const declared = await Promise.all(
    files.map(async ({ path }) =>
      declaredDataVersion(path, await readSource(path))
    ),
  );
  return declared.sort();
}

export function bakeryMigrationVersions(paths: readonly string[]): string[] {
  return migrationVersions("bakery", paths);
}

export async function findLateMigrations(
  base: { paths: readonly string[]; readSource: ReadSource },
  candidate: { paths: readonly string[]; readSource: ReadSource },
): Promise<{ ledger: MigrationLedger; late: string[]; highest: string }[]> {
  const results = await Promise.all(MIGRATION_LEDGERS.map(async (ledger) => {
    const baseVersions = await ledgerVersions(
      ledger,
      base.paths,
      base.readSource,
    );
    const late = findMigrationsAtOrBelowBase(
      baseVersions,
      await ledgerVersions(ledger, candidate.paths, candidate.readSource),
    );
    const highest = baseVersions.at(-1);
    return late.length > 0 && highest ? [{ ledger, late, highest }] : [];
  }));
  return results.flat();
}

export function findMigrationsAtOrBelowBase(
  baseVersions: readonly string[],
  candidateVersions: readonly string[],
): string[] {
  const base = new Set(baseVersions);
  const highest = [...baseVersions].sort().at(-1);
  if (highest === undefined) return [];
  return candidateVersions.filter((version) =>
    !base.has(version) && version <= highest
  );
}

async function listTree(ref: string): Promise<string[]> {
  const output = await new Deno.Command("git", {
    args: ["ls-tree", "-r", "--name-only", ref, "--", "apps/server/src"],
    stdout: "piped",
    stderr: "inherit",
  }).output();
  if (!output.success) throw new Error(`GIT_LS_TREE_FAILED:${ref}`);
  return new TextDecoder().decode(output.stdout).split("\n").filter(Boolean);
}

function gitSource(ref: string): ReadSource {
  return async (path) => {
    const output = await new Deno.Command("git", {
      args: ["show", `${ref}:${path}`],
      stdout: "piped",
      stderr: "inherit",
    }).output();
    if (!output.success) throw new Error(`GIT_SHOW_FAILED:${ref}:${path}`);
    return new TextDecoder().decode(output.stdout);
  };
}

if (import.meta.main) {
  const [baseRef, candidateRef] = Deno.args;
  if (!baseRef || !candidateRef) {
    console.error(
      "usage: check-migration-order.ts <base-ref> <candidate-ref>",
    );
    Deno.exit(2);
  }
  const failures = await findLateMigrations(
    { paths: await listTree(baseRef), readSource: gitSource(baseRef) },
    {
      paths: await listTree(candidateRef),
      readSource: gitSource(candidateRef),
    },
  );
  for (const { ledger, late, highest } of failures) {
    console.error(
      `MIGRATION_NUMBER_NOT_ABOVE_BASE: ${ledger} ledger: ${
        late.join(", ")
      } must be numbered above ${highest}, the highest ${ledger} migration on the base ref. Rebase and renumber.`,
    );
  }
  if (failures.length > 0) Deno.exit(1);
}
