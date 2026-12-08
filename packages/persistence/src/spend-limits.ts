import type { PgTransactionClient } from "./postgres.ts";

export async function spendLimitsEnforced(
  transaction: PgTransactionClient,
  organizationId: string,
): Promise<boolean> {
  const found = await transaction.query<{ enforceLimits: boolean }>(
    `select enforce_limits as "enforceLimits"
       from bakery.organization_spend_settings
      where organization_id = $1`,
    [organizationId],
  );
  return found.rows[0]?.enforceLimits === true;
}
