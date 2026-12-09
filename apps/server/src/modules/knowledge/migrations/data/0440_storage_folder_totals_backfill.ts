import {
  type DataMigration,
  runDataMigrationBatch,
} from "../../../../platform/data-migrate.ts";
import { countFolder } from "../../storage-folder-totals.ts";

const FOLDERS_PER_BATCH = 50;

export const storageFolderTotalsBackfill: DataMigration = {
  version: "0440_storage_folder_totals_backfill",
  source: new URL(import.meta.url),
  async run(connection, options) {
    for (let batch = 0; batch < options.maxBatches; batch++) {
      const count = await runDataMigrationBatch(
        connection,
        async (transaction) => {
          const db = {
            query: async (sql: string, params: unknown[] = []) => {
              const rows = await transaction.unsafe(
                sql,
                params as Parameters<typeof transaction.unsafe>[1],
              );
              return { rows: rows as unknown[] };
            },
          };
          const folders = await transaction<
            { id: string; organization_id: string }[]
          >`
            select folder.id, folder.organization_id
              from bakery.storage_entries folder
             where folder.kind = 'folder' and folder.purged_at is null
               and not exists (
                 select 1 from bakery.storage_folder_totals totals
                  where totals.organization_id = folder.organization_id
                    and totals.folder_id = folder.id)
             order by folder.id
             limit ${FOLDERS_PER_BATCH}`;
          for (const folder of folders) {
            await countFolder(db, folder.organization_id, folder.id);
          }
          return folders.length;
        },
      );
      if (count === 0) return true;
    }
    return false;
  },
};
