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

async function git(args: string[]): Promise<string[]> {
  const output = await new Deno.Command("git", {
    args,
    stdout: "piped",
    stderr: "inherit",
  }).output();
  if (!output.success) throw new Error(`GIT_FAILED:${args.join(" ")}`);
  return new TextDecoder().decode(output.stdout).split("\n").filter(Boolean);
}

async function treeAt(ref: string) {
  return { paths: await listTree(ref), readSource: gitSource(ref) };
}

function report(failures: readonly LedgerFailure[], at: string): void {
  for (const failure of failures) {
    console.error(
      at +
        (failure.kind === "late"
          ? `MIGRATION_NUMBER_NOT_ABOVE_BASE: ${failure.ledger} ledger: ${
            failure.late.join(", ")
          } must be numbered above ${failure.highest}, the highest ${failure.ledger} migration on the base ref. Rebase and renumber.`
          : `MIGRATION_VERSION_DUPLICATED: ${failure.ledger} ledger: ${
            failure.duplicates.join(", ")
          } is declared more than once. Give each migration its own version.`),
    );
  }
}

async function checkPush(before: string, head: string): Promise<number> {
  const history = await git(["rev-list", "--first-parent", head]);
  const sinceBefore = isMissingBase(before)
    ? []
    : await git(["rev-list", "--first-parent", `${before}..${head}`]);
  const recent = await git([
    "rev-list",
    "--first-parent",
    `--max-count=${PUSH_LOOKBACK_MIGRATION_COMMITS}`,
    head,
    "--",
    ...MIGRATION_PATHSPECS,
  ]);
  const reviewed = reviewedLateLandedVersions(
    (await git(["show", `${head}:apps/server/src/platform/migrate.ts`]))
      .join("\n"),
  );
  let failed = 0;
  for (const commit of pushCommitsToCheck(history, sinceBefore, recent)) {
    const parents = await git(["rev-list", "--parents", "-n", "1", commit]);
    const parent = parents[0]?.split(" ")[1];
    if (!parent) continue;
    const failures = withoutReviewed(
      await findLateMigrations(await treeAt(parent), await treeAt(commit)),
      reviewed,
    );
    report(failures, `${commit.slice(0, 9)}: `);
    failed += failures.length;
  }
  return failed > 0 ? 1 : 0;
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

export const PUSH_LOOKBACK_MIGRATION_COMMITS = 30;

const MIGRATION_PATHSPECS = [
  "apps/server/src/platform/migrations",
  ":(glob)apps/server/src/modules/*/migrations/**",
];

const LATE_LANDED_LIST =
  /LATE_LANDED_MIGRATIONS\s*=\s*Object\.freeze\(\s*\[([^\]]*)\]/;

export function reviewedLateLandedVersions(migrateSource: string): string[] {
  if (!migrateSource.includes("LATE_LANDED_MIGRATIONS")) return [];
  const list = LATE_LANDED_LIST.exec(migrateSource)?.[1];
  if (list === undefined) throw new Error("LATE_LANDED_MIGRATIONS_NOT_FOUND");
  return [...list.matchAll(/"(\d{4}_[a-z0-9_]+)"/g)].map((match) => match[1]!);
}

export function withoutReviewed(
  failures: readonly LedgerFailure[],
  reviewed: readonly string[],
): LedgerFailure[] {
  const allowed = new Set(reviewed);
  return failures.flatMap((failure): LedgerFailure[] => {
    if (failure.kind !== "late" || failure.ledger !== "bakery") {
      return [failure];
    }
    const late = failure.late.filter((version) => !allowed.has(version));
    return late.length > 0 ? [{ ...failure, late }] : [];
  });
}

export function pushCommitsToCheck(
  firstParentHistory: readonly string[],
  sinceBefore: readonly string[],
  recentMigrationCommits: readonly string[],
): string[] {
  const wanted = new Set([...sinceBefore, ...recentMigrationCommits]);
  return firstParentHistory.filter((commit) => wanted.has(commit)).reverse();
}

export function isMissingBase(ref: string): boolean {
  return /^0+$/.test(ref);
}

export function parseArgs(
  args: readonly string[],
): { mode: "pull-request" | "push"; base: string; head: string } | undefined {
  const push = args[0] === "--push";
  const [base, head, ...rest] = push ? args.slice(1) : args;
  if (!base || !head || rest.length > 0) return undefined;
  return { mode: push ? "push" : "pull-request", base, head };
}

if (import.meta.main) {
  const parsed = parseArgs(Deno.args);
  if (!parsed) {
    console.error(
      "usage: check-migration-order.ts [--push] <base-ref> <candidate-ref>",
    );
    Deno.exit(2);
  }
  if (parsed.mode === "push") {
    Deno.exit(await checkPush(parsed.base, parsed.head));
  }
  if (isMissingBase(parsed.base)) {
    console.log(
      "MIGRATION_ORDER_SKIPPED: the push has no base commit to compare against.",
    );
    Deno.exit(0);
  }
  const failures = await findLateMigrations(
    await treeAt(parsed.base),
    await treeAt(parsed.head),
  );
  report(failures, "");
  if (failures.length > 0) Deno.exit(1);
}
