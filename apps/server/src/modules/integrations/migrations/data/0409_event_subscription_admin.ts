import { z } from "zod";
import {
  type DataMigration,
  runDataMigrationBatch,
} from "../../../../platform/data-migrate.ts";

const BATCH_SIZE = 1_000;

const LegacySubscriptionSchema = z.object({
  id: z.string().uuid().describe(
    "Event subscription created before subscriptions named their sender and action.",
  ),
}).strict().describe(
  "Event subscription still missing its source rows or its sender and action.",
);

async function backfillBatch(
  connection: Parameters<DataMigration["run"]>[0],
  beforeCommit?: () => Promise<void>,
): Promise<number> {
  return await runDataMigrationBatch(
    connection,
    async (transaction) => {
      const rawRows = await transaction<{ id: string }[]>`
        select subscription.id
          from bakery.integration_event_subscriptions as subscription
         where subscription.sender_principal_id is null
         order by subscription.id
         for update of subscription
         limit ${BATCH_SIZE}
      `;
      const ids = rawRows.map((row) => LegacySubscriptionSchema.parse(row).id);
      if (ids.length === 0) return 0;
      await transaction`
        insert into bakery.integration_event_subscription_sources (
          organization_id, subscription_id, connection_id, source_resource_id
        )
        select organization_id, id, connection_id, source_resource_id
          from bakery.integration_event_subscriptions
         where id = any(${ids}::uuid[]) and source_resource_id is not null
        on conflict do nothing
      `;
      await transaction`
        update bakery.integration_event_subscriptions as subscription
           set projection_id = coalesce(subscription.projection_id, 'default'),
               action_id = coalesce(subscription.action_id, 'webhooks.event.deliver'),
               action_version = coalesce(subscription.action_version, 1),
               sender_principal_id = connection.created_by
          from bakery.integration_connections as connection
         where subscription.id = any(${ids}::uuid[])
           and connection.organization_id = subscription.organization_id
           and connection.id = subscription.connection_id
      `;
      return ids.length;
    },
    beforeCommit,
  );
}

export const eventSubscriptionAdminBackfill: DataMigration = {
  version: "0409_event_subscription_admin",
  source: new URL(import.meta.url),
  async run(connection, options): Promise<boolean> {
    for (let batch = 0; batch < options.maxBatches; batch += 1) {
      if (await backfillBatch(connection, options.beforeCommit) === 0) {
        return true;
      }
    }
    return false;
  },
};
