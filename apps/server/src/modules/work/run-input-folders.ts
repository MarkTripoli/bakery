import {
  LAZY_CONTEXT_INPUT_BYTES,
  readsByRange,
} from "@bakery/contracts/worker-input-read";
import type { PgTransactionClient } from "@bakery/persistence";
import {
  folderInputDigest,
  type FolderInputFile,
  folderInputRevision,
  folderRunsTooDeep,
  listFolderInputFiles,
} from "../knowledge/storage-folder-input.ts";

export const MAX_FOLDER_INPUT_FILES = 200;
export const MAX_RUN_INPUT_WHOLE_BYTES = 32 * 1024 * 1024;

function wholeReadBytes(files: readonly FolderInputFile[]): number {
  return files
    .filter((file) => !readsByRange(file.sizeBytes))
    .reduce((sum, file) => sum + file.sizeBytes, 0);
}

export type FolderSnapshot = Readonly<{
  id: string;
  entryId: string;
  revision: string;
  files: readonly FolderInputFile[];
}>;

export type FolderRefusal =
  | "input_storage_path_unavailable"
  | "input_storage_folder_empty"
  | "input_storage_folder_too_large"
  | "input_storage_folder_file_not_ready";

export async function snapshotInputFolder(
  transaction: PgTransactionClient,
  options: Readonly<{
    organizationId: string;
    folderId: string;
    readable: (entryId: string) => Promise<boolean>;
  }>,
): Promise<FolderSnapshot | FolderRefusal> {
  if (await folderRunsTooDeep(transaction, options)) {
    return "input_storage_folder_too_large";
  }
  const listed = await listFolderInputFiles(transaction, {
    organizationId: options.organizationId,
    folderId: options.folderId,
    limit: MAX_FOLDER_INPUT_FILES + 1,
  });
  if (listed.length === 0) return "input_storage_folder_empty";
  if (listed.length > MAX_FOLDER_INPUT_FILES) {
    return "input_storage_folder_too_large";
  }
  for (const entry of listed) {
    if (!await options.readable(entry.entryId)) {
      return "input_storage_path_unavailable";
    }
  }
  const files: FolderInputFile[] = [];
  for (const entry of listed) {
    if (
      entry.file === null || !entry.held ||
      (entry.publicationStatus !== null &&
        entry.publicationStatus !== "current")
    ) {
      return "input_storage_folder_file_not_ready";
    }
    files.push(entry.file);
  }
  if (wholeReadBytes(files) > MAX_RUN_INPUT_WHOLE_BYTES) {
    return "input_storage_folder_too_large";
  }
  return {
    id: crypto.randomUUID(),
    entryId: options.folderId,
    revision: await folderInputRevision(files),
    files,
  };
}

export async function runExceedsInputBounds(
  transaction: PgTransactionClient,
  options: Readonly<{
    organizationId: string;
    runId: string;
    folders: readonly FolderSnapshot[];
  }>,
): Promise<boolean> {
  const files = options.folders.flatMap((folder) => folder.files);
  if (files.length > MAX_FOLDER_INPUT_FILES) return true;
  const records = await transaction.query<{ bytes: string }>(
    `select coalesce(sum(size_bytes), 0)::text as bytes
       from bakery.run_input_pins
      where organization_id = $1 and run_id = $2 and size_bytes <= $3`,
    [options.organizationId, options.runId, LAZY_CONTEXT_INPUT_BYTES],
  );
  const working = wholeReadBytes(
    files.filter((file) => file.artifactId === null),
  );
  return working + Number(records.rows[0]?.bytes ?? 0) >
    MAX_RUN_INPUT_WHOLE_BYTES;
}

export async function filesAddedSinceFolderPin(
  transaction: PgTransactionClient,
  options: Readonly<{
    organizationId: string;
    runId: string;
    entryIds: readonly string[];
  }>,
): Promise<ReadonlySet<string>> {
  if (options.entryIds.length === 0) return new Set();
  const found = await transaction.query<{ id: string }>(
    `with recursive chain(seed, above_id) as (
       select id, coalesce(trash_parent_id, parent_id)
         from bakery.storage_entries
        where organization_id = $1 and id = any($3::uuid[]) and kind = 'file'
       union
       select chain.seed, coalesce(above.trash_parent_id, above.parent_id)
         from bakery.storage_entries above
         join chain on above.id = chain.above_id
        where above.organization_id = $1
     )
     select distinct entry.id
       from chain
       join bakery.run_input_folders folder
         on folder.organization_id = $1 and folder.run_id = $2
        and folder.entry_id = chain.above_id
       join bakery.storage_entries entry
         on entry.organization_id = $1 and entry.id = chain.seed
      where not exists (
              select 1 from bakery.run_input_folders held
               where held.organization_id = $1 and held.run_id = $2
                 and held.files @> jsonb_build_array(
                       jsonb_build_object('entryId', entry.id::text)))
        and not exists (
              select 1 from bakery.run_input_pins pin
               where pin.organization_id = $1 and pin.run_id = $2
                 and pin.artifact_id = entry.artifact_id)
        and not (
              exists (
                select 1 from bakery.storage_file_versions own
                 where own.organization_id = $1
                   and own.id = entry.current_version_id and own.run_id = $2)
              and not exists (
                select 1 from bakery.storage_file_versions other
                 where other.organization_id = $1
                   and other.entry_id = entry.id
                   and other.run_id is distinct from $2))
        and not (
              entry.artifact_id is not null
              and not exists (
                select 1 from bakery.artifact_versions other
                 where other.organization_id = $1
                   and other.artifact_id = entry.artifact_id
                   and not exists (
                     select 1 from bakery.run_steps step
                      where step.organization_id = other.organization_id
                        and step.id = other.run_step_id
                        and step.run_id = $2)))`,
    [options.organizationId, options.runId, options.entryIds],
  );
  return new Set(found.rows.map((row) => row.id));
}

export async function recordInputFolder(
  transaction: PgTransactionClient,
  options: Readonly<{
    organizationId: string;
    runId: string;
    inputName: string;
    storagePath: string;
    snapshot: FolderSnapshot;
  }>,
): Promise<void> {
  const { snapshot, organizationId } = options;
  await transaction.query(
    `insert into bakery.run_input_folders (
       id, organization_id, run_id, input_name, storage_path, entry_id,
       digest, files
     ) values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
    [
      snapshot.id,
      organizationId,
      options.runId,
      options.inputName,
      options.storagePath,
      snapshot.entryId,
      folderInputDigest(snapshot.revision),
      JSON.stringify(snapshot.files),
    ],
  );
  const working = snapshot.files.filter((file) => file.artifactId === null);
  await transaction.query(
    `insert into bakery.storage_snapshot_files
       (organization_id, revision, path, file_version_id, sha256)
     select $1, $2, file.path, file."versionId", file.sha256
       from jsonb_to_recordset($3::jsonb)
         as file(path text, "versionId" uuid, sha256 text)
     on conflict do nothing`,
    [organizationId, snapshot.revision, JSON.stringify(working)],
  );
}

export type RunInputFolder = Readonly<{
  digest: string;
  files: readonly FolderInputFile[];
}>;

export async function readRunInputFolder(
  transaction: PgTransactionClient,
  options: Readonly<{ organizationId: string; runId: string; id: string }>,
): Promise<RunInputFolder | undefined> {
  const found = await transaction.query<
    { digest: string; files: readonly FolderInputFile[] }
  >(
    `select digest, files from bakery.run_input_folders
      where organization_id = $1 and run_id = $2 and id = $3::uuid`,
    [options.organizationId, options.runId, options.id],
  );
  return found.rows[0];
}

export type PinnedRunFolder = Readonly<{
  id: string;
  entryId: string;
  storagePath: string;
  createdAt: Date | string;
  files: readonly FolderInputFile[];
}>;

export async function listRunInputFolders(
  transaction: PgTransactionClient,
  options: Readonly<{ organizationId: string; runId: string }>,
): Promise<readonly PinnedRunFolder[]> {
  const found = await transaction.query<PinnedRunFolder>(
    `select id, entry_id as "entryId", storage_path as "storagePath",
            created_at as "createdAt", files
       from bakery.run_input_folders
      where organization_id = $1 and run_id = $2
      order by input_name`,
    [options.organizationId, options.runId],
  );
  return found.rows;
}

export async function readRunFolderFiles(
  transaction: PgTransactionClient,
  options: Readonly<{ organizationId: string; runId: string }>,
): Promise<readonly FolderInputFile[]> {
  const folders = await listRunInputFolders(transaction, options);
  return folders.flatMap((folder) => folder.files);
}
export async function workingFolderPinFor(
  transaction: PgTransactionClient,
  options: Readonly<
    { organizationId: string; runId: string; entryId: string }
  >,
): Promise<FolderInputFile | undefined> {
  const files = await readRunFolderFiles(transaction, options);
  return files.find((file) =>
    file.artifactId === null && file.entryId === options.entryId
  );
}
