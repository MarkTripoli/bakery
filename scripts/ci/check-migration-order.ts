const BAKERY_MIGRATION_PATH =
  /^apps\/server\/src\/(?:platform\/migrations|modules\/[^/]+\/migrations\/bakery)\/(\d{4}_[a-z0-9_]+)\.sql$/;

export function bakeryMigrationVersions(paths: readonly string[]): string[] {
  return paths.flatMap((path) => {
    const match = BAKERY_MIGRATION_PATH.exec(path);
    return match?.[1] ? [match[1]] : [];
  }).sort();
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
  const baseVersions = bakeryMigrationVersions(await listTree(baseRef));
  const late = findMigrationsAtOrBelowBase(
    baseVersions,
    bakeryMigrationVersions(await listTree(candidateRef)),
  );
  if (late.length > 0) {
    console.error(
      `MIGRATION_NUMBER_NOT_ABOVE_BASE: ${
        late.join(", ")
      } must be numbered above ${
        baseVersions.at(-1)
      }, the highest migration on the base ref. Rebase and renumber.`,
    );
    Deno.exit(1);
  }
}
