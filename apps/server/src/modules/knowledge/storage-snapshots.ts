import {
  type FilesManifest,
  filesWorkspaceRevision,
} from "@bakery/contracts/workspace-contract";
import type { PgTransactionClient } from "../../platform/database.ts";

export async function projectWorkspaceFolders(
  tx: PgTransactionClient,
  input: Readonly<{
    organizationId: string;
    applicationId: string | null;
    names: readonly string[];
  }>,
): Promise<ReadonlyMap<string, string>> {
  if (input.applicationId === null || input.names.length === 0) {
    return new Map();
  }
  const found = await tx.query<{ name_key: string; id: string }>(
    `select folder.name_key, folder.id
       from bakery.storage_entries area
       join bakery.storage_entries folder
         on folder.organization_id = area.organization_id
        and folder.parent_id = area.id
      where area.organization_id = $1 and area.system_key = $2
        and folder.kind = 'folder' and folder.trashed_at is null
        and folder.name_key = any($3::text[])`,
    [
      input.organizationId,
      `project:${input.applicationId}:workspaces`,
      [...input.names],
    ],
  );
  return new Map(found.rows.map((row) => [row.name_key, row.id]));
}

const TREE = `with recursive tree as (
  select id, kind, current_version_id, ''::text as path, 0 as depth
    from bakery.storage_entries
   where organization_id = $1 and id = $2 and trashed_at is null
  union all
  select child.id, child.kind, child.current_version_id,
         case when tree.depth = 0 then child.name
              else tree.path || '/' || child.name end,
         tree.depth + 1
    from bakery.storage_entries child
    join tree on child.organization_id = $1 and child.parent_id = tree.id
   where child.trashed_at is null and tree.depth < 64)`;

export async function snapshotFolder(
  tx: PgTransactionClient,
  input: Readonly<{
    organizationId: string;
    folderId: string;
    permitted?: () => Promise<boolean>;
  }>,
): Promise<string | null> {
  const key = [input.organizationId, input.folderId];
  const locked = await tx.query<{ id: string }>(
    `${TREE}
     select entry.id from bakery.storage_entries entry
      where entry.organization_id = $1
        and entry.id in (select id from tree where kind = 'file')
      order by entry.id
        for share`,
    key,
  );
  const files = await tx.query<FilesManifest["entries"][number]>(
    `${TREE}
     select tree.path, version.id as "fileVersionId", version.sha256
       from tree
       join bakery.storage_file_versions version
         on version.organization_id = $1
        and version.id = tree.current_version_id
      where tree.kind = 'file' and tree.id = any($3::uuid[])`,
    [...key, locked.rows.map((row) => row.id)],
  );
  if (input.permitted && !await input.permitted()) return null;
  const revision = await filesWorkspaceRevision({ entries: files.rows });
  await tx.query(
    `insert into bakery.storage_snapshot_files
       (organization_id, revision, path, file_version_id, sha256)
     select $1, $2, file.path, file."fileVersionId", file.sha256
       from jsonb_to_recordset($3::jsonb)
         as file(path text, "fileVersionId" uuid, sha256 text)
     on conflict do nothing`,
    [input.organizationId, revision, JSON.stringify(files.rows)],
  );
  return revision;
}
