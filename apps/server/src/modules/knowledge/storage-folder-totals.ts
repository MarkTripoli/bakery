export type TotalsQuery = {
  query(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: unknown[] }>;
};

async function rowsOf<Row>(
  db: TotalsQuery,
  sql: string,
  params: unknown[],
): Promise<Row[]> {
  return (await db.query(sql, params)).rows as Row[];
}

export const FOLDER_TOTAL_MAX_AGE_MINUTES = 10;
export const FOLDER_TOTALS_COUNTED_PER_READ = 20;

export type FolderTotal = Readonly<{ sizeBytes: number; fileCount: number }>;

const SUBTREE_TOTAL = "with recursive down as (" +
  " select id, 0 as depth from bakery.storage_entries" +
  " where organization_id = $1 and id = $2" +
  " union all" +
  " select child.id, down.depth + 1 from bakery.storage_entries child" +
  " join down on child.organization_id = $1 and child.parent_id = down.id" +
  " where down.depth < 64 and not child.restricted)" +
  " select coalesce(sum(coalesce(wv.size_bytes, av.size_bytes)), 0)::text" +
  " as size_bytes, count(*)::int as file_count" +
  " from down join bakery.storage_entries e" +
  " on e.organization_id = $1 and e.id = down.id and e.kind = 'file'" +
  " and (e.purged_at is null or e.artifact_id is not null)" +
  " left join bakery.storage_file_versions wv" +
  " on wv.organization_id = e.organization_id and wv.id = e.current_version_id" +
  " left join bakery.artifacts a" +
  " on a.organization_id = e.organization_id and a.id = e.artifact_id" +
  " left join bakery.artifact_versions av" +
  " on av.organization_id = a.organization_id and av.id = a.current_version_id";

export async function readFolderTotals(
  db: TotalsQuery,
  organizationId: string,
  folderIds: readonly string[],
): Promise<ReadonlyMap<string, FolderTotal>> {
  if (folderIds.length === 0) return new Map();
  const found = await rowsOf<
    { folder_id: string; size_bytes: string; file_count: number }
  >(
    db,
    "select folder_id, size_bytes::text as size_bytes, file_count" +
      " from bakery.storage_folder_totals" +
      " where organization_id = $1 and folder_id = any($2::uuid[])" +
      " and counted_generation = generation" +
      " and counted_at > now() - make_interval(mins => $3)",
    [organizationId, folderIds, FOLDER_TOTAL_MAX_AGE_MINUTES],
  );
  return new Map(found.map((row) => [row.folder_id, {
    sizeBytes: Number(row.size_bytes),
    fileCount: row.file_count,
  }]));
}

export async function invalidateFolderTotalsAbove(
  db: TotalsQuery,
  organizationId: string,
  entryIds: readonly string[],
): Promise<void> {
  if (entryIds.length === 0) return;
  await db.query(
    "with recursive up as (" +
      " select id, parent_id, 0 as depth from bakery.storage_entries" +
      " where organization_id = $1 and id = any($2::uuid[])" +
      " union all" +
      " select e.id, e.parent_id, up.depth + 1 from bakery.storage_entries e" +
      " join up on e.organization_id = $1 and e.id = up.parent_id" +
      " where up.depth < 64)" +
      " insert into bakery.storage_folder_totals (organization_id, folder_id)" +
      " select distinct $1::uuid, folder.id from up" +
      " join bakery.storage_entries folder" +
      " on folder.organization_id = $1 and folder.id = up.id" +
      " and folder.kind = 'folder'" +
      " order by folder.id" +
      " on conflict (organization_id, folder_id) do update" +
      " set generation = bakery.storage_folder_totals.generation + 1",
    [organizationId, entryIds],
  );
}

export async function countFolder(
  db: TotalsQuery,
  organizationId: string,
  folderId: string,
): Promise<FolderTotal> {
  const seen = await rowsOf<{ generation: number }>(
    db,
    "select generation from bakery.storage_folder_totals" +
      " where organization_id = $1 and folder_id = $2",
    [organizationId, folderId],
  );
  const generation = seen[0]?.generation ?? 0;
  const counted = await rowsOf<{ size_bytes: string; file_count: number }>(
    db,
    SUBTREE_TOTAL,
    [organizationId, folderId],
  );
  const total = {
    sizeBytes: Number(counted[0].size_bytes),
    fileCount: counted[0].file_count,
  };
  await db.query(
    "insert into bakery.storage_folder_totals" +
      " (organization_id, folder_id, generation, counted_generation," +
      " size_bytes, file_count, counted_at)" +
      " select $1::uuid, $2::uuid, $3::int, $3::int, $4::bigint, $5::int, now()" +
      " where exists (select 1 from bakery.storage_entries" +
      " where organization_id = $1 and id = $2)" +
      " on conflict (organization_id, folder_id) do update" +
      " set counted_generation = excluded.counted_generation," +
      " size_bytes = excluded.size_bytes, file_count = excluded.file_count," +
      " counted_at = excluded.counted_at" +
      " where bakery.storage_folder_totals.generation = excluded.generation",
    [organizationId, folderId, generation, total.sizeBytes, total.fileCount],
  );
  return total;
}

export async function totalsOfFolders(
  db: TotalsQuery,
  organizationId: string,
  folderIds: readonly string[],
  mayCount: number = FOLDER_TOTALS_COUNTED_PER_READ,
): Promise<ReadonlyMap<string, FolderTotal>> {
  const known = new Map(
    await readFolderTotals(db, organizationId, folderIds),
  );
  let counting = mayCount;
  for (const folderId of folderIds) {
    if (known.has(folderId) || counting === 0) continue;
    counting -= 1;
    known.set(folderId, await countFolder(db, organizationId, folderId));
  }
  return known;
}
