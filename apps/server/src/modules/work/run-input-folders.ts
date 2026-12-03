import type { PgTransactionClient } from "@bakery/persistence";
import {
  folderInputDigest,
  type FolderInputFile,
  folderInputRevision,
  listFolderInputFiles,
} from "../knowledge/storage-folder-input.ts";

export const MAX_FOLDER_INPUT_FILES = 200;
export const MAX_FOLDER_INPUT_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_FOLDER_INPUT_TOTAL_BYTES = 32 * 1024 * 1024;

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
  const total = files.reduce((sum, file) => sum + file.sizeBytes, 0);
  if (
    total > MAX_FOLDER_INPUT_TOTAL_BYTES ||
    files.some((file) => file.sizeBytes > MAX_FOLDER_INPUT_FILE_BYTES)
  ) {
    return "input_storage_folder_too_large";
  }
  return {
    id: crypto.randomUUID(),
    entryId: options.folderId,
    revision: await folderInputRevision(files),
    files,
  };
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

export async function readRunFolderFiles(
  transaction: PgTransactionClient,
  options: Readonly<{ organizationId: string; runId: string }>,
): Promise<readonly FolderInputFile[]> {
  const found = await transaction.query<
    { files: readonly FolderInputFile[] }
  >(
    `select files from bakery.run_input_folders
      where organization_id = $1 and run_id = $2
      order by input_name`,
    [options.organizationId, options.runId],
  );
  return found.rows.flatMap((row) => row.files);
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
