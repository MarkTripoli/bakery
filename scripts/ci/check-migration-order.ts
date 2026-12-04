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

export function migrationVersions(
  ledger: MigrationLedger,
  paths: readonly string[],
): string[] {
  return paths.flatMap((path) => {
    const match = LEDGER_PATHS[ledger].exec(path);
    return match?.[1] ? [match[1]] : [];
  }).sort();
}

export function bakeryMigrationVersions(paths: readonly string[]): string[] {
  return migrationVersions("bakery", paths);
}

export function findLateMigrations(
  basePaths: readonly string[],
  candidatePaths: readonly string[],
): { ledger: MigrationLedger; late: string[]; highest: string }[] {
  return MIGRATION_LEDGERS.flatMap((ledger) => {
    const baseVersions = migrationVersions(ledger, basePaths);
    const late = findMigrationsAtOrBelowBase(
      baseVersions,
      migrationVersions(ledger, candidatePaths),
    );
    const highest = baseVersions.at(-1);
    return late.length > 0 && highest ? [{ ledger, late, highest }] : [];
  });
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

if (import.meta.main) {
  const [baseRef, candidateRef] = Deno.args;
  if (!baseRef || !candidateRef) {
    console.error(
      "usage: check-migration-order.ts <base-ref> <candidate-ref>",
    );
    Deno.exit(2);
  }
  const failures = findLateMigrations(
    await listTree(baseRef),
    await listTree(candidateRef),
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
