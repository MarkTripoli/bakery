import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { git } from "./attempt-worktree.ts";
import type { ChangedTestLane } from "./check-changed-tests.ts";

export const AFFECTED_TEST_FILE_LIMIT = 200;
export const AFFECTED_TEST_SCAN_LIMIT = 4000;
export const AFFECTED_TEST_READ_BYTES = 1024 * 1024;

const TEST_FILE = /(?:_test|\.test|\.spec)\.(?:ts|tsx|mts|js|mjs)$/;
const SAFE_PATH = /^[A-Za-z0-9_@+][A-Za-z0-9._@+/-]*$/;
const DOCS_PATH = /^docs\/|\.(?:md|mdx)$/i;
const MIGRATION_PATH = /(?:^|\/)migrations\/.+\.(?:sql|ts)$/;
const PINNED_MIGRATION = /["'`]\d{4}_[a-z0-9_]+["'`]/;

export type AffectedTestSource = {
  readonly path: string;
  readonly text: string;
};

export type AffectedTestSelection =
  | { readonly kind: "none"; readonly reason: "docs_only" | "no_changes" }
  | { readonly kind: "command"; readonly argv: readonly string[] }
  | {
    readonly kind: "tests";
    readonly files: readonly string[];
    readonly overflow: number;
  };

export function isDocsPath(path: string): boolean {
  return DOCS_PATH.test(path);
}

export function isMigrationPath(path: string): boolean {
  return MIGRATION_PATH.test(path);
}

export function codeChanges(paths: readonly string[]): string[] {
  return paths.filter((path) => path.length > 0 && !isDocsPath(path));
}

function covers(
  changed: readonly string[],
  source: AffectedTestSource,
): boolean {
  return changed.some((path) =>
    source.text.includes(path) ||
    (isMigrationPath(path) && PINNED_MIGRATION.test(source.text))
  );
}

export function selectAffectedTests(input: {
  readonly changed: readonly string[];
  readonly tests: readonly AffectedTestSource[];
  readonly configuredArgv?: readonly string[] | null;
}): AffectedTestSelection {
  if (input.changed.length === 0) return { kind: "none", reason: "no_changes" };
  const changed = codeChanges(input.changed);
  if (changed.length === 0) return { kind: "none", reason: "docs_only" };
  if (input.configuredArgv !== undefined && input.configuredArgv !== null) {
    return {
      kind: "command",
      argv: [...input.configuredArgv, ...changed.filter(isSafeArgument)],
    };
  }
  const candidates = changed.filter((path) => !TEST_FILE.test(path));
  const files = [
    ...new Set(
      input.tests.filter((source) =>
        TEST_FILE.test(source.path) && covers(candidates, source)
      ).map((source) => source.path),
    ),
  ].sort();
  return {
    kind: "tests",
    files: files.slice(0, AFFECTED_TEST_FILE_LIMIT),
    overflow: Math.max(0, files.length - AFFECTED_TEST_FILE_LIMIT),
  };
}

function isSafeArgument(path: string): boolean {
  return SAFE_PATH.test(path) && !path.split("/").includes("..");
}

export async function readLaneTests(
  worktree: string,
  lane: ChangedTestLane,
  gitMs: number,
  signal: AbortSignal,
): Promise<readonly AffectedTestSource[] | "aborted" | "unavailable"> {
  const listed = await git(
    worktree,
    ["ls-files", "--", ...lane.prefixes],
    gitMs,
    signal,
  );
  if (listed === "aborted") return "aborted";
  if (listed.code !== 0) return "unavailable";
  const paths = listed.stdout.split("\n").filter((path) =>
    TEST_FILE.test(path) && isSafeArgument(path) && lane.owns(path)
  ).slice(0, AFFECTED_TEST_SCAN_LIMIT);
  const sources: AffectedTestSource[] = [];
  for (const path of paths) {
    if (signal.aborted) return "aborted";
    try {
      const bytes = await readFile(resolve(worktree, path));
      if (bytes.byteLength > AFFECTED_TEST_READ_BYTES) continue;
      sources.push({ path, text: new TextDecoder().decode(bytes) });
    } catch {
      continue;
    }
  }
  return sources;
}

export async function planAffectedTests(input: {
  readonly worktree: string;
  readonly lane: ChangedTestLane;
  readonly changed: readonly string[];
  readonly configuredArgv: readonly string[] | null;
  readonly gitMs: number;
  readonly signal: AbortSignal;
}): Promise<AffectedTestSelection | "aborted"> {
  const needsTests = input.configuredArgv === null &&
    codeChanges(input.changed).length > 0;
  const tests = needsTests
    ? await readLaneTests(
      input.worktree,
      input.lane,
      input.gitMs,
      input.signal,
    )
    : [];
  if (tests === "aborted") return "aborted";
  return selectAffectedTests({
    changed: input.changed,
    tests: tests === "unavailable" ? [] : tests,
    configuredArgv: input.configuredArgv,
  });
}

export const INTEGRATION_LANE: ChangedTestLane = {
  prefixes: ["tests/integration/"],
  owns: (path) => TEST_FILE.test(path) && path.startsWith("tests/integration/"),
};

export const INTEGRATION_DATABASE_VARIABLES = {
  DATABASE_URL: "BAKERY_TEST_DATABASE_URL",
  BAKERY_APP_DATABASE_URL: "BAKERY_TEST_APP_DATABASE_URL",
  BAKERY_ADMIN_DATABASE_URL: "BAKERY_TEST_ADMIN_DATABASE_URL",
} as const;

const RESET_CONFIRMATION = "BAKERY_TEST_DATABASE_RESET_CONFIRMATION";
const ALLOW_REMOTE_RESET = "BAKERY_TEST_DATABASE_ALLOW_REMOTE_RESET";

const SERVER_PATH = /^apps\/server\//;

export type IntegrationSelection = {
  readonly files: readonly string[];
  readonly overflow: number;
};

function isServerOrMigrationPath(path: string): boolean {
  return SERVER_PATH.test(path) || isMigrationPath(path);
}

export function changesServerCode(changed: readonly string[]): boolean {
  return codeChanges(changed).some(isServerOrMigrationPath);
}

export function laneOwnsIntegration(lane: ChangedTestLane): boolean {
  return lane.prefixes.some((prefix) =>
    prefix.startsWith("tests/integration/") ||
    "tests/integration/".startsWith(prefix)
  );
}

export function selectIntegrationTests(input: {
  readonly changed: readonly string[];
  readonly tests: readonly AffectedTestSource[];
}): IntegrationSelection {
  if (!changesServerCode(input.changed)) return { files: [], overflow: 0 };
  const selection = selectAffectedTests({
    changed: input.changed.filter(isServerOrMigrationPath),
    tests: input.tests.filter((source) => INTEGRATION_LANE.owns(source.path)),
  });
  return selection.kind === "tests"
    ? { files: selection.files, overflow: selection.overflow }
    : { files: [], overflow: 0 };
}

export async function planIntegrationTests(input: {
  readonly worktree: string;
  readonly changed: readonly string[];
  readonly gitMs: number;
  readonly signal: AbortSignal;
}): Promise<IntegrationSelection | "aborted"> {
  if (!changesServerCode(input.changed)) return { files: [], overflow: 0 };
  const tests = await readLaneTests(
    input.worktree,
    INTEGRATION_LANE,
    input.gitMs,
    input.signal,
  );
  if (tests === "aborted") return "aborted";
  return selectIntegrationTests({
    changed: input.changed,
    tests: tests === "unavailable" ? [] : tests,
  });
}

export function integrationDatabaseEnvironment(
  source: Readonly<Record<string, string | undefined>>,
): Record<string, string> | null {
  const found: Record<string, string> = {};
  for (
    const [name, hostName] of Object.entries(INTEGRATION_DATABASE_VARIABLES)
  ) {
    const value = source[hostName];
    if (value === undefined || value.length === 0) return null;
    found[name] = value;
  }
  const confirmation = source[RESET_CONFIRMATION];
  if (confirmation === undefined || confirmation.length === 0) return null;
  found[RESET_CONFIRMATION] = confirmation;
  const remote = source[ALLOW_REMOTE_RESET];
  if (remote !== undefined && remote.length > 0) {
    found[ALLOW_REMOTE_RESET] = remote;
  }
  return found;
}

export const INTEGRATION_COMMAND: readonly string[] = [
  "pnpm",
  "test:integration",
];

export function integrationArgv(
  files: readonly string[],
  command: readonly string[] = INTEGRATION_COMMAND,
): string[] {
  return [...command, ...files];
}

export function integrationTestsReport(
  selection: IntegrationSelection,
): string | undefined {
  if (selection.files.length === 0) return undefined;
  const lines = [
    `[bakery] affected tests: running ${selection.files.length} integration test file${
      selection.files.length === 1 ? "" : "s"
    } covering the changed server files:`,
    ...selection.files.map((file) => `  ${file}`),
  ];
  if (selection.overflow > 0) {
    lines.push(
      `[bakery] ${selection.overflow} affected integration test file${
        selection.overflow === 1 ? "" : "s"
      } not run because the limit is ${AFFECTED_TEST_FILE_LIMIT}.`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export function integrationDatabaseCreatedNotice(name: string): string {
  return `[bakery] integration database ${name} created.\n`;
}

export function integrationDatabaseRemovedNotice(
  name: string,
  removed: boolean,
): string {
  return removed
    ? `[bakery] integration database ${name} removed.\n`
    : `[bakery] integration database ${name} could not be removed; the worker sweep drops it later.\n`;
}

export function integrationTestsNotRunNotice(
  selection: IntegrationSelection,
): string {
  return `[bakery] integration tests selected but not run: no database on this host.\n${
    selection.files.map((file) => `  ${file}`).join("\n")
  }\n`;
}

export function affectedTestsReport(
  selection: AffectedTestSelection,
): string | undefined {
  if (selection.kind === "none") {
    return selection.reason === "docs_only"
      ? "[bakery] affected tests: only documentation changed; none selected.\n"
      : undefined;
  }
  if (selection.kind === "command") {
    return `[bakery] affected tests: running the configured command: ${
      selection.argv.join(" ")
    }\n`;
  }
  if (selection.files.length === 0) {
    return "[bakery] affected tests: no unit test covers the changed files.\n";
  }
  const lines = [
    `[bakery] affected tests: running ${selection.files.length} unit test file${
      selection.files.length === 1 ? "" : "s"
    } covering the changed files:`,
    ...selection.files.map((file) => `  ${file}`),
  ];
  if (selection.overflow > 0) {
    lines.push(
      `[bakery] ${selection.overflow} affected test file${
        selection.overflow === 1 ? "" : "s"
      } not run because the limit is ${AFFECTED_TEST_FILE_LIMIT}.`,
    );
  }
  return `${lines.join("\n")}\n`;
}
