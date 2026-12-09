import type { PgDatabase } from "../../apps/server/src/platform/database.ts";

export async function enforceSpendLimits(
  database: PgDatabase,
  organizationId: string,
): Promise<void> {
  await database.query(
    `insert into bakery.organization_spend_settings as settings (
       organization_id, enforce_limits
     ) values ($1, true)
     on conflict (organization_id) do update
       set enforce_limits = true, updated_at = now(),
           version = settings.version + 1`,
    [organizationId],
  );
}
