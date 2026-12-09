import {
  MigrationOwner,
  type MigrationSource,
} from "../../platform/migrate.ts";
import { storageEntriesBackfill } from "./migrations/data/0232_storage_entries.ts";
import { projectWorkspaceFoldersBackfill } from "./migrations/data/0413_project_workspace_folders.ts";
import { storageFolderTotalsBackfill } from "./migrations/data/0440_storage_folder_totals_backfill.ts";

export const knowledgeBakeryMigrationSource: MigrationSource = {
  owner: MigrationOwner.Bakery,
  root: new URL("./migrations/bakery/", import.meta.url),
};

export const knowledgeDataMigrations = Object.freeze([
  storageEntriesBackfill,
  projectWorkspaceFoldersBackfill,
  storageFolderTotalsBackfill,
]);
