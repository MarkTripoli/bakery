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

export type LedgerFailure =
  | { kind: "late"; ledger: MigrationLedger; late: string[]; highest: string }
  | { kind: "duplicate"; ledger: MigrationLedger; duplicates: string[] };

export function findDuplicateVersions(versions: readonly string[]): string[] {
  const sorted = [...versions].sort();
  return [
    ...new Set(
      sorted.filter((version, index) => sorted[index - 1] === version),
    ),
  ];
}

export async function findLateMigrations(
  base: { paths: readonly string[]; readSource: ReadSource },
  candidate: { paths: readonly string[]; readSource: ReadSource },
): Promise<LedgerFailure[]> {
  const results = await Promise.all(MIGRATION_LEDGERS.map(async (ledger) => {
    const baseVersions = await ledgerVersions(
      ledger,
      base.paths,
      base.readSource,
    );
    const candidateVersions = await ledgerVersions(
      ledger,
      candidate.paths,
      candidate.readSource,
    );
    const late = findMigrationsAtOrBelowBase(baseVersions, candidateVersions);
    const duplicates = findDuplicateVersions(candidateVersions);
    const highest = baseVersions.at(-1);
    const failures: LedgerFailure[] = [];
    if (late.length > 0 && highest) {
      failures.push({ kind: "late", ledger, late, highest });
    }
    if (duplicates.length > 0) {
      failures.push({ kind: "duplicate", ledger, duplicates });
    }
    return failures;
  }));
  return results.flat();
}

export function findMigrationsAtOrBelowBase(
  baseVersions: readonly string[],
  candidateVersions: readonly string[],
): string[] {
  const unclaimed = new Map<string, number>();
  for (const version of baseVersions) {
    unclaimed.set(version, (unclaimed.get(version) ?? 0) + 1);
  }
  const highest = [...baseVersions].sort().at(-1);
  if (highest === undefined) return [];
  return candidateVersions.filter((version) => {
    const remaining = unclaimed.get(version) ?? 0;
    if (remaining > 0) {
      unclaimed.set(version, remaining - 1);
      return false;
    }
    return version <= highest;
  });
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

export function isMissingBase(ref: string): boolean {
  return /^0+$/.test(ref);
}

if (import.meta.main) {
  const [baseRef, candidateRef] = Deno.args;
  if (!baseRef || !candidateRef) {
    console.error(
      "usage: check-migration-order.ts <base-ref> <candidate-ref>",
    );
    Deno.exit(2);
  }
  if (isMissingBase(baseRef)) {
    console.log(
      "MIGRATION_ORDER_SKIPPED: the push has no base commit to compare against.",
    );
    Deno.exit(0);
  }
  const failures = await findLateMigrations(
    { paths: await listTree(baseRef), readSource: gitSource(baseRef) },
    {
      paths: await listTree(candidateRef),
      readSource: gitSource(candidateRef),
    },
  );
  for (const failure of failures) {
    console.error(
      failure.kind === "late"
        ? `MIGRATION_NUMBER_NOT_ABOVE_BASE: ${failure.ledger} ledger: ${
          failure.late.join(", ")
        } must be numbered above ${failure.highest}, the highest ${failure.ledger} migration on the base ref. Rebase and renumber.`
        : `MIGRATION_VERSION_DUPLICATED: ${failure.ledger} ledger: ${
          failure.duplicates.join(", ")
        } is declared more than once. Give each migration its own version.`,
    );
  }
  if (failures.length > 0) Deno.exit(1);
}
