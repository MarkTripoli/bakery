import type { z } from "zod";
import type { ActionContext } from "@bakery/contracts/action-registry";
import type { contractSchemas } from "@bakery/contracts/contracts";
import { requireCommandMetadata, StandardError } from "@bakery/contracts/http";
import { appendAudit, lockSpendLimitsForChange } from "@bakery/persistence";
import type { PgTransactionClient } from "../../platform/database.ts";
import { requireWorkTransaction } from "../work/work-transaction.ts";

async function storedSettings(
  transaction: PgTransactionClient,
  organizationId: string,
  options: Readonly<{ lock?: boolean }> = {},
) {
  const found = await transaction.query<
    { enforceLimits: boolean; version: number }
  >(
    `select enforce_limits as "enforceLimits", version
       from bakery.organization_spend_settings
      where organization_id = $1${options.lock ? " for update" : ""}`,
    [organizationId],
  );
  return found.rows[0] ?? null;
}

export async function getSpendSettings(context: ActionContext) {
  const { transaction, organizationId } = requireWorkTransaction(context);
  return await storedSettings(transaction, organizationId) ??
    { enforceLimits: false, version: 0 };
}

export async function putSpendSettings(
  context: ActionContext,
  input: z.output<typeof contractSchemas.SpendSettingsPut>,
) {
  const { transaction, organizationId, principalId } = requireWorkTransaction(
    context,
  );
  await lockSpendLimitsForChange(transaction, organizationId);
  const stored = await storedSettings(transaction, organizationId, {
    lock: true,
  });
  const { expectedVersion } = requireCommandMetadata(context);
  if (stored !== null && expectedVersion === undefined) {
    throw new StandardError({ code: "PRECONDITION_REQUIRED" });
  }
  if (
    expectedVersion !== undefined && expectedVersion !== (stored?.version ?? 0)
  ) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  const saved = await transaction.query<
    { enforceLimits: boolean; version: number }
  >(
    `insert into bakery.organization_spend_settings as settings (
       organization_id, enforce_limits
     ) values ($1, $2)
     on conflict (organization_id) do update
       set enforce_limits = excluded.enforce_limits,
           updated_at = now(),
           version = settings.version + 1
       where settings.version = $3
     returning enforce_limits as "enforceLimits", version`,
    [organizationId, input.enforceLimits, stored?.version ?? 0],
  );
  const row = saved.rows[0];
  if (!row) throw new StandardError({ code: "PRECONDITION_FAILED" });
  await appendAudit(transaction, {
    organizationId,
    principalId,
    operation: "spendSettings.put",
    resourceType: "organization_spend_settings",
    resourceId: organizationId,
    requestId: context.requestId,
    traceId: context.traceId,
  });
  return row;
}
