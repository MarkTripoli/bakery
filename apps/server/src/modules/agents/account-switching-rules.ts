import type { z } from "zod";
import type { ActionContext } from "@bakery/contracts/action-registry";
import {
  type AccountSwitchingRule,
  AccountSwitchingRulesSchema,
} from "@bakery/contracts/behaviour-rules";
import type { contractSchemas } from "@bakery/contracts/contracts";
import {
  requireCommandMetadata,
  StandardError,
  unprocessable,
} from "@bakery/contracts/http";
import { AgentImplementedAction } from "@bakery/contracts/implemented-actions";
import { appendAudit } from "@bakery/persistence";
import type { PgTransactionClient } from "../../platform/database.ts";
import { requireWorkTransaction } from "../work/work-transaction.ts";

type AccountSwitchingRules = z.output<
  typeof contractSchemas.AccountSwitchingRules
>;
type Queryable = Pick<PgTransactionClient, "query">;

const NEVER_SAVED_VERSION = 0;

export async function readAccountSwitchingRules(
  transaction: Queryable,
  organizationId: string,
  options: Readonly<{ lock?: boolean }> = {},
): Promise<{ rules: AccountSwitchingRule[]; version: number }> {
  const found = await transaction.query<{ rules: unknown; version: number }>(
    `select rules, version
       from bakery.organization_account_switching_rules
      where organization_id = $1${options.lock ? " for update" : ""}`,
    [organizationId],
  );
  const row = found.rows[0];
  if (row === undefined) return { rules: [], version: NEVER_SAVED_VERSION };
  return {
    rules: AccountSwitchingRulesSchema.parse(row.rules),
    version: row.version,
  };
}

export function firstDuplicateRuleIndex(
  rules: readonly AccountSwitchingRule[],
): number | null {
  const seen = new Set<string>();
  for (const [index, rule] of rules.entries()) {
    if (seen.has(rule.id)) return index;
    seen.add(rule.id);
  }
  return null;
}

export async function getAccountSwitchingRules(
  context: ActionContext,
): Promise<AccountSwitchingRules> {
  const { transaction, organizationId } = requireWorkTransaction(context);
  return await readAccountSwitchingRules(transaction, organizationId);
}

export async function putAccountSwitchingRules(
  context: ActionContext,
  input: z.output<typeof contractSchemas.AccountSwitchingRulesPut>,
): Promise<AccountSwitchingRules> {
  const { transaction, organizationId, principalId } = requireWorkTransaction(
    context,
  );
  const rules = AccountSwitchingRulesSchema.parse(input.rules);
  const duplicate = firstDuplicateRuleIndex(rules);
  if (duplicate !== null) {
    throw unprocessable(
      ["rules", String(duplicate), "id"],
      "account_switching_rule_duplicate",
    );
  }
  const stored = await readAccountSwitchingRules(transaction, organizationId, {
    lock: true,
  });
  const neverSaved = stored.version === NEVER_SAVED_VERSION;
  const { expectedVersion } = requireCommandMetadata(context);
  if (!neverSaved && expectedVersion === undefined) {
    throw new StandardError({ code: "PRECONDITION_REQUIRED" });
  }
  if (expectedVersion !== undefined && expectedVersion !== stored.version) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }
  const saved = await transaction.query<{ version: number }>(
    `insert into bakery.organization_account_switching_rules as saved (
       organization_id, rules
     ) values ($1, $2::jsonb)
     on conflict (organization_id) do update
       set rules = excluded.rules,
           updated_at = now(),
           version = saved.version + 1
       where saved.version = $3
     returning version`,
    [organizationId, JSON.stringify(rules), stored.version],
  );
  const row = saved.rows[0];
  if (!row) throw new StandardError({ code: "PRECONDITION_FAILED" });
  await appendAudit(transaction, {
    organizationId,
    principalId,
    operation: AgentImplementedAction.AccountSwitchingRulesPut,
    resourceType: "organization_account_switching_rules",
    resourceId: organizationId,
    requestId: context.requestId,
    traceId: context.traceId,
  });
  return { rules, version: row.version };
}
