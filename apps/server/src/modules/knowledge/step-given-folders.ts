import type { ActionContext } from "@bakery/contracts/action-registry";
import type { PgTransactionClient } from "@bakery/persistence";
import { toIso } from "../work/postgres.ts";
import { listRunInputFolders } from "../work/run-input-folders.ts";
import { type EntryStanding, readEntryStandings } from "./entry-standing.ts";
import { isOrganizationAdmin } from "./folder-access-store.ts";
import {
  type MemorySource,
  resolveMemorySources,
} from "./memory-source-state.ts";
import { hiddenVersionIds, reviewerIsolationOf } from "./reviewer-isolation.ts";
import type { FolderInputFile } from "./storage-folder-input.ts";

export type GivenFolderFileState =
  | "as_given"
  | "changed_since"
  | "deleted_since";

export type GivenFolderFile = Readonly<{
  entryId: string;
  versionId: string;
  path: string;
  version: number;
  sizeBytes: number;
  state: GivenFolderFileState;
}>;

export type GivenFolder = Readonly<{
  id: string;
  path: string;
  pinnedAt: string;
  files: readonly GivenFolderFile[];
}>;

export type GivenFolders = Readonly<{
  folders: readonly GivenFolder[];
  recordVersionIds: ReadonlySet<string>;
  hidden: number;
  gone: number;
  unchecked: number;
}>;

export type GivenReader = Readonly<{
  context: Pick<ActionContext, "agentSession" | "sessionScopes">;
  principalId: string;
  readerMayRead: boolean;
}>;

type Verdict = "hidden" | "gone" | "unchecked" | GivenFolderFile;

type Evidence = Readonly<{
  standings: ReadonlyMap<string, EntryStanding>;
  revisions: ReadonlyMap<string, number>;
  sources: ReadonlyMap<string, MemorySource>;
  withheldVersions: ReadonlySet<string>;
}>;

function judgeFile(
  file: FolderInputFile,
  folder: EntryStanding | undefined,
  evidence: Evidence,
): Verdict {
  const standing = evidence.standings.get(file.entryId);
  if (folder !== undefined && !folder.visible) return "hidden";
  if (standing === undefined) return "gone";
  if (
    folder === undefined || !standing.visible ||
    evidence.withheldVersions.has(file.versionId)
  ) return "hidden";
  if (file.artifactId !== null) {
    const state = evidence.sources.get(file.versionId)?.state;
    if (state === "no_access") return "hidden";
    if (state === "deleted") return "gone";
    if (state !== "available") return "unchecked";
  }
  const version = evidence.revisions.get(file.versionId);
  if (standing.purged || version === undefined) return "gone";
  return {
    entryId: file.entryId,
    versionId: file.versionId,
    path: file.path,
    version,
    sizeBytes: file.sizeBytes,
    state: standing.trashed
      ? "deleted_since"
      : standing.currentVersionId === file.versionId
      ? "as_given"
      : "changed_since",
  };
}

async function readRevisions(
  transaction: PgTransactionClient,
  organizationId: string,
  versionIds: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  const found = await transaction.query<{ id: string; revision: number }>(
    `select id, revision::integer as revision from bakery.storage_file_versions
      where organization_id = $1 and id = any($2::uuid[])
     union all
     select id, revision::integer from bakery.artifact_versions
      where organization_id = $1 and id = any($2::uuid[])`,
    [organizationId, versionIds],
  );
  return new Map(found.rows.map((row) => [row.id, row.revision]));
}

export async function readGivenFolders(
  transaction: PgTransactionClient,
  input: Readonly<{ organizationId: string; runId: string } & GivenReader>,
): Promise<GivenFolders> {
  const { organizationId, principalId, context } = input;
  const pinned = await listRunInputFolders(transaction, input);
  const files = pinned.flatMap((folder) => folder.files);
  const recordVersionIds = new Set(
    files.filter((file) => file.artifactId !== null).map((file) =>
      file.versionId
    ),
  );
  const folders: GivenFolder[] = [];
  const counts = { hidden: 0, gone: 0, unchecked: 0 };
  if (files.length === 0) return { folders, recordVersionIds, ...counts };
  const versionIds = files.map((file) => file.versionId);
  const evidence: Evidence = {
    standings: await readEntryStandings(
      transaction,
      {
        context,
        organizationId,
        principalId,
        isAdmin: await isOrganizationAdmin(
          transaction,
          organizationId,
          principalId,
        ),
      },
      [
        ...pinned.map((folder) => folder.entryId),
        ...files.map((file) => file.entryId),
      ],
    ),
    revisions: await readRevisions(transaction, organizationId, versionIds),
    sources: await resolveMemorySources(transaction, {
      organizationId,
      context,
      principalId,
      readerMayRead: input.readerMayRead,
      versionIds: [...recordVersionIds],
    }),
    withheldVersions: await hiddenVersionIds(
      transaction,
      await reviewerIsolationOf(transaction, context, organizationId),
      organizationId,
      versionIds,
    ),
  };
  for (const folder of pinned) {
    const standing = evidence.standings.get(folder.entryId);
    const listed: GivenFolderFile[] = [];
    for (const file of folder.files) {
      const verdict = judgeFile(file, standing, evidence);
      if (typeof verdict === "string") counts[verdict]++;
      else listed.push(verdict);
    }
    if (listed.length === 0) continue;
    folders.push({
      id: folder.id,
      path: folder.storagePath,
      pinnedAt: toIso(folder.createdAt),
      files: listed,
    });
  }
  return { folders, recordVersionIds, ...counts };
}
