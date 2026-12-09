import type { PgTransactionClient } from "./postgres.ts";

const SPEND_LIMITS_LOCK =
  "hashtextextended('bakery:spend-limits:' || $1::text, 0)";

export async function lockSpendLimitsForChange(
  transaction: PgTransactionClient,
  organizationId: string,
): Promise<void> {
  await transaction.query(
    `select pg_advisory_xact_lock(${SPEND_LIMITS_LOCK})`,
    [organizationId],
  );
}

export async function spendLimitsEnforced(
  transaction: PgTransactionClient,
  organizationId: string,
): Promise<boolean> {
  await transaction.query(
    `select pg_advisory_xact_lock_shared(${SPEND_LIMITS_LOCK})`,
    [organizationId],
  );
  const found = await transaction.query<{ enforceLimits: boolean }>(
    `select enforce_limits as "enforceLimits"
       from bakery.organization_spend_settings
      where organization_id = $1`,
    [organizationId],
  );
  return found.rows[0]?.enforceLimits === true;
}

export async function agentBillingMissingUnderSpendLimits(
  transaction: PgTransactionClient,
  organizationId: string,
  requiredCapabilities: readonly string[],
  agent: { config: { billing?: unknown } } | null,
): Promise<boolean> {
  return requiredCapabilities.includes("model") && agent !== null &&
    agent.config.billing === undefined &&
    await spendLimitsEnforced(transaction, organizationId);
}
