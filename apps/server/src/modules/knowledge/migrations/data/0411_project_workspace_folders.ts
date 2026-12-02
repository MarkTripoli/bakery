import {
  type DataMigration,
  runDataMigrationBatch,
} from "../../../../platform/data-migrate.ts";
import { ensureProjectTree, type StorageQuery } from "../../storage-tree.ts";

export const projectWorkspaceFoldersBackfill: DataMigration = {
  version: "0411_project_workspace_folders",
  source: new URL(import.meta.url),
  async run(connection, options) {
    for (let batch = 0; batch < options.maxBatches; batch++) {
      const count = await runDataMigrationBatch(
        connection,
        async (transaction) => {
          const db: StorageQuery = {
            query: async <Row>(sql: string, params: unknown[] = []) => {
              const rows = await transaction.unsafe(
                sql,
                params as Parameters<typeof transaction.unsafe>[1],
              );
              return { rows: rows as unknown as Row[] };
            },
          };
          const projects = await transaction<
            { id: string; organization_id: string; slug: string }[]
          >`
            select application.id, application.organization_id,
                   application.slug
              from bakery.applications application
             where not exists (
               select 1 from bakery.storage_entries entry
                where entry.organization_id = application.organization_id
                  and entry.system_key =
                    'project:' || application.id || ':workspaces')
             order by application.id
             limit 100`;
          for (const project of projects) {
            await ensureProjectTree(db, {
              organizationId: project.organization_id,
              applicationId: project.id,
              slug: project.slug,
            });
          }
          return projects.length;
        },
      );
      if (count === 0) return true;
    }
    return false;
  },
};
