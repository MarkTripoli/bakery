import {
  MigrationOwner,
  type MigrationSource,
} from "../../platform/migrate.ts";
import { eventSubscriptionAdminBackfill } from "./migrations/data/0409_event_subscription_admin.ts";

export const integrationsBakeryMigrationSource: MigrationSource = {
  owner: MigrationOwner.Bakery,
  root: new URL("./migrations/bakery/", import.meta.url),
};

export const integrationsDataMigrations = Object.freeze([
  eventSubscriptionAdminBackfill,
]);
