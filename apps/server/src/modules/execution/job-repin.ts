import type { BillingConfig } from "@bakery/contracts/contracts";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  budgetContentDigest,
  type BudgetPolicy,
  reserveWorkflowAction,
  type WorkflowBudgetReservationInput,
} from "../work/budget.ts";

export type ReplacedIntent = Readonly<{
  action_version: string;
  agent_version_id: string;
}>;

export async function reserveReplacementHold(
  transaction: PgTransactionClient,
  replacement: Readonly<{
    organizationId: string;
    jobId: string;
    runId: string;
    runStepId: string;
    action: string;
    input: unknown;
    intent: ReplacedIntent;
    billing: BillingConfig;
    policy: BudgetPolicy | undefined;
    purpose: NonNullable<WorkflowBudgetReservationInput["purpose"]>;
  }>,
): Promise<void> {
  const { action, billing, intent } = replacement;
  const reservation = await reserveWorkflowAction(transaction, {
    organizationId: replacement.organizationId,
    runId: replacement.runId,
    runStepId: replacement.runStepId,
    action,
    actionVersion: intent.action_version,
    agentVersionId: intent.agent_version_id,
    billing,
    contentDigest: await budgetContentDigest({
      action,
      actionVersion: intent.action_version,
      input: replacement.input,
      billing,
    }),
    policy: replacement.policy,
    purpose: replacement.purpose,
  });
  await transaction.query(
    `update bakery.jobs
        set installation_reservation_id = $3,
            updated_at = clock_timestamp(), version = version + 1
      where organization_id = $1 and id = $2`,
    [
      replacement.organizationId,
      replacement.jobId,
      reservation?.installationReservationId ?? null,
    ],
  );
}

export async function writeIntentRepin(
  transaction: PgTransactionClient,
  repin: {
    organizationId: string;
    intentId: string;
    provider: string;
    billingAccountId: string;
    model: string;
    billingRoute: string;
    snapshot: { id: string; pricing_metadata_snapshot: string };
  },
): Promise<boolean> {
  const intentUpdated = await transaction.query(
    `update bakery.budget_action_intents
          set provider = $3, billing_account_id = $4, model = $5,
              billing_route = $6, pricing_metadata_snapshot = $7,
              updated_at = clock_timestamp(), version = version + 1
        where organization_id = $1 and id = $2 and status = 'held'`,
    [
      repin.organizationId,
      repin.intentId,
      repin.provider,
      repin.billingAccountId,
      repin.model,
      repin.billingRoute,
      repin.snapshot.pricing_metadata_snapshot,
    ],
  );
  const callUpdated = await transaction.query(
    `update bakery.provider_call_intents
          set provider = $3, billing_account_id = $4, model = $5,
              billing_type = $6, pricing_snapshot_id = $7,
              pricing_metadata_snapshot = $8,
              updated_at = clock_timestamp(), version = version + 1
        where organization_id = $1 and status = 'pending'
          and provider_call_id is null
          and id = (select provider_call_intent_id
                      from bakery.budget_action_intents
                     where organization_id = $1 and id = $2)`,
    [
      repin.organizationId,
      repin.intentId,
      repin.provider,
      repin.billingAccountId,
      repin.model,
      repin.billingRoute,
      repin.snapshot.id,
      repin.snapshot.pricing_metadata_snapshot,
    ],
  );
  return intentUpdated.rowCount === 1 && callUpdated.rowCount === 1;
}

export async function writeJobRepin(
  transaction: PgTransactionClient,
  repin: {
    organizationId: string;
    jobId: string;
    billing: Record<string, unknown>;
  },
): Promise<void> {
  await transaction.query(
    `update bakery.jobs
          set billing = $3::jsonb,
              agent_config = jsonb_set(agent_config, '{billing}', $3::jsonb),
              updated_at = clock_timestamp(), version = version + 1
        where organization_id = $1 and id = $2`,
    [repin.organizationId, repin.jobId, JSON.stringify(repin.billing)],
  );
}
