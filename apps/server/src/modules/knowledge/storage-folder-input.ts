import {
  filesWorkspaceRevision,
  WORKSPACE_REVISION_PREFIX,
} from "@bakery/contracts/workspace-contract";
import type { PgTransactionClient } from "@bakery/persistence";

export type FolderInputFile = Readonly<{
  entryId: string;
  path: string;
  artifactId: string | null;
  versionId: string;
  sha256: string;
  sizeBytes: number;
  mediaType: string;
}>;

export type ListedFolderFile = Readonly<
  & { entryId: string; path: string }
  & (
    | { file: FolderInputFile; publicationStatus: string | null; held: boolean }
    | { file: null }
  )
>;

type FileRow = {
  entry_id: string;
  path: string;
  artifact_id: string | null;
  version_id: string | null;
  sha256: string | null;
  size_bytes: string | number | null;
  media_type: string | null;
  publication_status: string | null;
  held: boolean | null;
};

const MAX_FOLDER_DEPTH = 64;

const TREE = `with recursive tree as (
  select id, kind, artifact_id, current_version_id, ''::text as path, 0 as depth
    from bakery.storage_entries
   where organization_id = $1 and id = $2::uuid
     and trashed_at is null and purged_at is null
  union all
  select child.id, child.kind, child.artifact_id, child.current_version_id,
         case when tree.depth = 0 then child.name
              else tree.path || '/' || child.name end,
         tree.depth + 1
    from bakery.storage_entries child
    join tree on child.organization_id = $1 and child.parent_id = tree.id
   where child.trashed_at is null and child.purged_at is null
     and tree.depth < ${MAX_FOLDER_DEPTH})`;

export async function folderRunsTooDeep(
  transaction: PgTransactionClient,
  input: Readonly<{ organizationId: string; folderId: string }>,
): Promise<boolean> {
  const below = await transaction.query(
    `${TREE}
     select 1 from tree
       join bakery.storage_entries below
         on below.organization_id = $1 and below.parent_id = tree.id
      where tree.depth = ${MAX_FOLDER_DEPTH}
        and below.trashed_at is null and below.purged_at is null
      limit 1`,
    [input.organizationId, input.folderId],
  );
  return below.rows.length > 0;
}

export async function listFolderInputFiles(
  transaction: PgTransactionClient,
  input: Readonly<{ organizationId: string; folderId: string; limit: number }>,
): Promise<readonly ListedFolderFile[]> {
  const key = [input.organizationId, input.folderId];
  const locked = await transaction.query<{ id: string }>(
    `${TREE}
     select entry.id from bakery.storage_entries entry
      where entry.organization_id = $1
        and entry.id in (select id from tree where kind = 'file')
      order by entry.id
      limit $3
        for share`,
    [...key, input.limit],
  );
  const found = await transaction.query<FileRow>(
    `${TREE}
     select tree.id as entry_id, tree.path, tree.artifact_id,
            coalesce(published.id, working.id) as version_id,
            coalesce(published.sha256, working.sha256) as sha256,
            coalesce(published.size_bytes, working.size_bytes) as size_bytes,
            coalesce(published.media_type, working.media_type) as media_type,
            published.publication_status,
            coalesce(published.content, working.content) is not null
              or coalesce(published.blob_id, working.blob_id) is not null as held
       from tree
       left join bakery.artifacts artifact
         on artifact.organization_id = $1 and artifact.id = tree.artifact_id
       left join bakery.artifact_versions published
         on published.organization_id = $1
        and published.id = artifact.current_version_id
       left join bakery.storage_file_versions working
         on working.organization_id = $1
        and working.id = tree.current_version_id
        and tree.artifact_id is null
      where tree.kind = 'file' and tree.id = any($3::uuid[])
      order by tree.path`,
    [...key, locked.rows.map((row) => row.id)],
  );
  return found.rows.map((row): ListedFolderFile =>
    row.version_id === null
      ? { entryId: row.entry_id, path: row.path, file: null }
      : {
        entryId: row.entry_id,
        path: row.path,
        publicationStatus: row.publication_status,
        held: row.held === true,
        file: {
          entryId: row.entry_id,
          path: row.path,
          artifactId: row.artifact_id,
          versionId: row.version_id,
          sha256: row.sha256!,
          sizeBytes: Number(row.size_bytes),
          mediaType: row.media_type!,
        },
      }
  );
}

export async function folderInputRevision(
  files: readonly FolderInputFile[],
): Promise<string> {
  return await filesWorkspaceRevision({
    entries: files.map((file) => ({
      path: file.path,
      fileVersionId: file.versionId,
      sha256: file.sha256,
    })),
  });
}

export function folderInputDigest(revision: string): string {
  return revision.slice(WORKSPACE_REVISION_PREFIX.length);
}
