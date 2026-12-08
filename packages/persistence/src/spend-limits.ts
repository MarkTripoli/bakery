import type { PgTransactionClient } from "./postgres.ts";

const lockKey = (organizationId: string) =>
  `bakery:spend-limits:${organizationId}`;

export async function lockSpendLimitsForChange(
  transaction: PgTransactionClient,
  organizationId: string,
): Promise<void> {
  await transaction.query(
    "select pg_advisory_xact_lock(hashtextextended($1, 0))",
    [lockKey(organizationId)],
  );
}

export async function spendLimitsEnforced(
  transaction: PgTransactionClient,
  organizationId: string,
): Promise<boolean> {
  await transaction.query(
    "select pg_advisory_xact_lock_shared(hashtextextended($1, 0))",
    [lockKey(organizationId)],
  );
  const found = await transaction.query<{ enforceLimits: boolean }>(
    `select enforce_limits as "enforceLimits"
       from bakery.organization_spend_settings
      where organization_id = $1`,
    [organizationId],
  );
  return found.rows[0]?.enforceLimits === true;
}
