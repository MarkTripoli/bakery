import {
  quotaLimitIsAccountWide,
  quotaResetTime,
} from "@bakery/contracts/quota-reset";
import { PROVIDER_QUOTA_BLOCKED, StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "../../platform/database.ts";

export const DEFAULT_QUOTA_BLOCK_MS = 60 * 60 * 1000;
export const MAX_QUOTA_BLOCK_MS = 7 * 24 * 60 * 60 * 1000;

export type QuotaBlockedAgent = {
  harness: string;
  billingAccountId: string | null;
  model: string | null;
  fallback?: QuotaBlockedAgent;
};

export function quotaBlockCoversAccount(fault: unknown): boolean {
  return quotaLimitIsAccountWide(faultDetail(fault));
}

function faultDetail(fault: unknown): unknown {
  return fault !== null && typeof fault === "object"
    ? (fault as { detail?: unknown }).detail
    : undefined;
}

export function quotaBlockEnd(fault: unknown, observedAt: Date): Date {
  const stated = quotaResetTime(faultDetail(fault));
  const earliest = observedAt.getTime();
  const latest = earliest + MAX_QUOTA_BLOCK_MS;
  const statedMs = stated === undefined ? Number.NaN : Date.parse(stated);
  if (!Number.isFinite(statedMs) || statedMs <= earliest) {
    return new Date(earliest + DEFAULT_QUOTA_BLOCK_MS);
  }
  return new Date(Math.min(statedMs, latest));
}

export async function recordQuotaBlock(
  transaction: PgTransactionClient,
  block: {
    organizationId: string;
    jobId: string;
    blockedUntil: Date;
    accountWide: boolean;
  },
): Promise<void> {
  await transaction.query(
    `update bakery.provider_routes as pr
        set quota_blocked_until = greatest(pr.quota_blocked_until, $3)
       from bakery.jobs j, bakery.model_provider_accounts a
      where j.organization_id = $1 and j.id = $2
        and a.organization_id = j.organization_id
        and a.billing_identity = j.billing->>'billingAccountId'
        and pr.organization_id = a.organization_id
        and pr.provider_account_id = a.id
        and pr.harness = j.agent_config->>'harness'
        and ($4::boolean or pr.model = j.billing->>'model')`,
    [
      block.organizationId,
      block.jobId,
      block.blockedUntil,
      block.accountWide,
    ],
  );
}

export async function activeQuotaBlockEnd(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    agent: QuotaBlockedAgent;
    now: Date;
  },
): Promise<Date | null> {
  if (options.agent.billingAccountId === null) return null;
  const rows = (await transaction.query<{ blocked_until: Date | string }>(
    `select max(pr.quota_blocked_until) as blocked_until
       from bakery.provider_routes pr
       join bakery.model_provider_accounts a
         on a.organization_id = pr.organization_id
        and a.id = pr.provider_account_id
      where pr.organization_id = $1
        and pr.harness = $2
        and a.billing_identity = $3
        and pr.quota_blocked_until > $4
        and ($5::text is null or pr.model = $5)`,
    [
      options.organizationId,
      options.agent.harness,
      options.agent.billingAccountId,
      options.now,
      options.agent.model,
    ],
  )).rows;
  const blockedUntil = rows[0]?.blocked_until;
  return blockedUntil === undefined || blockedUntil === null
    ? null
    : new Date(blockedUntil);
}

export async function assertNoQuotaBlock(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    agents: readonly QuotaBlockedAgent[];
    now: Date;
  },
): Promise<void> {
  const seen = new Set<string>();
  const blockEnd = (agent: QuotaBlockedAgent) =>
    activeQuotaBlockEnd(transaction, {
      organizationId: options.organizationId,
      agent,
      now: options.now,
    });
  for (const agent of options.agents) {
    const key = JSON.stringify(agent);
    if (seen.has(key)) continue;
    seen.add(key);
    const blockedUntil = await blockEnd(agent);
    if (
      blockedUntil !== null &&
      (agent.fallback === undefined ||
        await blockEnd(agent.fallback) !== null)
    ) {
      throw new StandardError({
        code: "STATE_CONFLICT",
        params: {
          reason: PROVIDER_QUOTA_BLOCKED,
          resetsAt: blockedUntil.toISOString(),
        },
      });
    }
  }
}
