import { PutObjectCommand } from "@aws-sdk/client-s3";
import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Connection } from "./offsite.ts";
import { backupTimestamp } from "./retention.ts";

/**
 * Continuous WAL shipping for "Restore to any minute" (issue #80, P1b).
 *
 * Postgres archives every finished WAL segment into the host spool
 * (infra/production/compose.yaml). Each runner pass, when the switch is on and
 * an off-site destination is set, every spooled file is age-encrypted to the
 * operator's public recipient, uploaded under `<prefix>wal/`, and only then
 * removed from the spool, oldest first, so a failure part way leaves the rest
 * for the next pass and nothing is lost. When the switch is off the spool is
 * only pruned: archiving is always on, and the files would otherwise fill the
 * disk. The server never sees WAL bytes or a key; it is told the window.
 */

export const WAL_SPOOL = "/var/lib/bakery/wal-spool";

/** Segment, timeline history and backup label files Postgres archives. */
const ARCHIVED =
  /^[0-9A-F]{24}(\.[0-9A-F]{8}\.backup)?$|^[0-9A-F]{8}\.history$/;

export type SpoolFile = { readonly name: string; readonly modifiedAt: Date };

export type WalShipDeps = {
  readonly spool: string;
  /** True when Restore to any minute is on. */
  readonly enabled: boolean;
  /** The off-site connection, or null when no destination is set. */
  readonly connection: Connection | null;
  /** age-encrypts one spooled file to the operator's public recipient. */
  readonly encrypt: (path: string, signal?: AbortSignal) => Promise<Uint8Array>;
  /** Reports the window the destination now holds. */
  readonly report: (window: {
    latestArchivedAt: string;
    earliestBaseBackupAt: string;
    latestSegment: string;
  }) => Promise<void>;
  /** Start of the oldest kept base backup, or null when there is none. */
  readonly earliestBaseBackupAt: Date | null;
  readonly signal?: AbortSignal;
  /** The clock, for tests. */
  readonly now?: () => Date;
};

export type WalShipOutcome = {
  readonly shipped: number;
  readonly pruned: number;
  readonly reported: boolean;
};

/** The spool's archived files, oldest first by name (WAL order). */
export async function listSpool(spool: string): Promise<SpoolFile[]> {
  const files: SpoolFile[] = [];
  for (const entry of await readdir(spool, { withFileTypes: true })) {
    if (!entry.isFile() || !ARCHIVED.test(entry.name)) continue;
    const info = await stat(join(spool, entry.name));
    files.push({ name: entry.name, modifiedAt: info.mtime });
  }
  return files.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

/** The object key a spooled file is kept under. */
export function walKey(prefix: string, name: string): string {
  return `${prefix}wal/${name}.age`;
}

/**
 * One pass over the spool. Ships (or, when off or with no destination, only
 * prunes) and reports the window when something was shipped and a base backup
 * exists to start from. A file is removed only after its upload succeeded.
 */
export async function shipWal(deps: WalShipDeps): Promise<WalShipOutcome> {
  const files = await listSpool(deps.spool);
  if (!deps.enabled || deps.connection === null) {
    // Pruned WAL breaks the chain: no base backup taken before now can be
    // replayed forward any more. The break is recorded before anything is
    // removed, so a crash in between can only over-record it.
    if (files.length > 0) {
      await markWalBroken(deps.spool, deps.now?.() ?? new Date());
    }
    for (const file of files) await rm(join(deps.spool, file.name));
    return { shipped: 0, pruned: files.length, reported: false };
  }
  const { client, destination } = deps.connection;
  let latest: SpoolFile | null = null;
  let shipped = 0;
  for (const file of files) {
    deps.signal?.throwIfAborted();
    const path = join(deps.spool, file.name);
    const body = await deps.encrypt(path, deps.signal);
    await client.send(
      new PutObjectCommand({
        Bucket: destination.bucket,
        Key: walKey(destination.prefix, file.name),
        Body: body,
      }),
      { abortSignal: deps.signal },
    );
    await rm(path);
    shipped += 1;
    if (/^[0-9A-F]{24}$/.test(file.name)) latest = file;
  }
  if (latest === null || deps.earliestBaseBackupAt === null) {
    return { shipped, pruned: 0, reported: false };
  }
  await deps.report({
    latestArchivedAt: latest.modifiedAt.toISOString(),
    earliestBaseBackupAt: deps.earliestBaseBackupAt.toISOString(),
    latestSegment: latest.name,
  });
  return { shipped, pruned: 0, reported: true };
}

/**
 * Written to the spool (a dot file, so never listed or shipped) each time WAL
 * is pruned without being shipped: the WAL off-site is unbroken only since
 * then.
 */
export const WAL_UNBROKEN_SINCE_FILE = ".wal-unbroken-since";

async function markWalBroken(spool: string, at: Date): Promise<void> {
  await writeFile(
    join(spool, WAL_UNBROKEN_SINCE_FILE),
    at.toISOString() + "\n",
  );
}

/** When the shipped WAL became unbroken, or null when it never broke. */
export async function walUnbrokenSince(spool: string): Promise<Date | null> {
  try {
    const at = new Date(
      (await readFile(join(spool, WAL_UNBROKEN_SINCE_FILE), "utf8")).trim(),
    );
    return Number.isNaN(at.getTime()) ? new Date() : at;
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

export function isNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** The base backup file a set holds when Restore to any minute was on. */
export const BASE_BACKUP_FILE = "base.tar.age";

/**
 * Start of the oldest local backup set that holds a base backup taken while
 * the shipped WAL was unbroken (at or after `unbrokenSince`): the earliest
 * minute a restore can go back to. Set names carry their start time.
 */
export async function earliestBaseBackup(
  root: string,
  unbrokenSince: Date | null = null,
): Promise<Date | null> {
  let earliest: Date | null = null;
  try {
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const at = backupTimestamp(entry.name);
      if (at === null) continue;
      if (unbrokenSince !== null && at < unbrokenSince) continue;
      try {
        await stat(join(root, entry.name, BASE_BACKUP_FILE));
      } catch {
        continue;
      }
      if (earliest === null || at < earliest) earliest = at;
    }
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
  return earliest;
}
