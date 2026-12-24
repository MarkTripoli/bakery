import { BillingConfigSchema } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import { appendAudit } from "@bakery/persistence";
import { providerQuotaBlockedSql } from "@bakery/persistence/claims";
import type { PgTransactionClient } from "../../platform/database.ts";
import {
  budgetContentDigest,
  type BudgetPolicy,
  findTrustedPricingSnapshot,
  reserveWorkflowAction,
} from "../work/budget.ts";
import { type FallbackPin, parseFallbackPin } from "../work/fallback-agents.ts";
import { appendRunUpdated } from "../work/run-end.ts";
import { writeIntentRepin, writeJobRepin } from "./job-repin.ts";
import { activeQuotaBlockEnd } from "./quota-block.ts";

const REASON = "quota_exceeded";
const SAVEPOINT = "model_fallback";
const QUEUED_SWITCH_LIMIT = 100;

export type ModelFallbackRequest = Readonly<{
  organizationId: string;
  jobId: string;
  attemptId: string | null;
  principalId: string | null;
  onlyIfBlocked: boolean;
  announceRun: boolean;
  budgetPolicy: BudgetPolicy | undefined;
  requestId: string;
  traceId: string;
}>;

type JobRow = {
  run_id: string;
  run_step_id: string;
  action: string;
  status: string;
  cancel_requested_at: Date | string | null;
  billing: Record<string, unknown> | null;
  agent_config: Record<string, unknown> | null;
  input: unknown;
  installation_reservation_id: string | null;
  fallback_pin: unknown;
  switched: boolean;
  attempted: boolean;
};

async function readJob(
  transaction: PgTransactionClient,
  organizationId: string,
  jobId: string,
): Promise<JobRow | undefined> {
  return (await transaction.query<JobRow>(
    `select s.run_id, j.run_step_id, j.action, j.status, j.cancel_requested_at,
            j.billing, j.agent_config, j.input, j.installation_reservation_id,
            j.fallback_pin,
            exists (
              select 1 from bakery.model_fallbacks f
               where f.organization_id = j.organization_id and f.job_id = j.id
            ) as switched,
            exists (
              select 1 from bakery.job_attempts a
               where a.organization_id = j.organization_id and a.job_id = j.id
            ) as attempted
       from bakery.jobs j
       join bakery.run_steps s
         on s.organization_id = j.organization_id and s.id = j.run_step_id
      where j.organization_id = $1 and j.id = $2
        for update of j`,
    [organizationId, jobId],
  )).rows[0];
}

type Switch = Readonly<{
  job: JobRow;
  pin: FallbackPin;
  fromModel: string;
  resetsAt: Date | null;
  billing: Record<string, unknown>;
}>;

async function planSwitch(
  transaction: PgTransactionClient,
  request: ModelFallbackRequest,
): Promise<Switch | null> {
  const job = await readJob(
    transaction,
    request.organizationId,
    request.jobId,
  );
  if (
    !job || job.switched || job.billing === null ||
    job.cancel_requested_at !== null || job.action === "repository.inspect" ||
    !["queued", "leased", "running"].includes(job.status)
  ) return null;
  const pin = parseFallbackPin(job.fallback_pin);
  const harness = job.agent_config?.harness;
  const { model, billingAccountId } = job.billing;
  if (
    pin === null || pin.harness !== harness || typeof model !== "string" ||
    typeof billingAccountId !== "string" ||
    (pin.billing.model === model &&
      pin.billing.billingAccountId === billingAccountId)
  ) return null;
  const now = new Date();
  const blockEnd = (account: string, blockedModel: string) =>
    activeQuotaBlockEnd(transaction, {
      organizationId: request.organizationId,
      agent: {
        harness: pin.harness,
        billingAccountId: account,
        model: blockedModel,
      },
      now,
    });
  const resetsAt = await blockEnd(billingAccountId, model);
  if (request.onlyIfBlocked && resetsAt === null) return null;
  if (
    await blockEnd(pin.billing.billingAccountId, pin.billing.model) !== null
  ) return null;
  return {
    job,
    pin,
    fromModel: model,
    resetsAt,
    billing: {
      ...job.billing,
      provider: pin.billing.provider,
      model: pin.billing.model,
      billingRoute: pin.billing.billingRoute,
      billingAccountId: pin.billing.billingAccountId,
      pricingMetadataSnapshot: pin.billing.pricingMetadataSnapshot,
    },
  };
}

type IntentRow = {
  id: string;
  action_version: string;
  agent_version_id: string;
};

async function moveFunding(
  transaction: PgTransactionClient,
  request: ModelFallbackRequest,
  plan: Switch,
): Promise<boolean> {
  const reservationId = plan.job.installation_reservation_id;
  if (reservationId === null) return true;
  const billing = BillingConfigSchema.safeParse(plan.billing);
  if (!billing.success) return false;
  const snapshotId = await findTrustedPricingSnapshot(
    transaction,
    billing.data,
  );
  if (snapshotId === null) return false;
  const intent = (await transaction.query<IntentRow>(
    `select id, action_version, agent_version_id
       from bakery.budget_action_intents
      where organization_id = $1 and installation_reservation_id = $2
        for update`,
    [request.organizationId, reservationId],
  )).rows[0];
  if (!intent) return false;
  if (!plan.job.attempted) {
    return await writeIntentRepin(transaction, {
      organizationId: request.organizationId,
      intentId: intent.id,
      provider: billing.data.provider,
      billingAccountId: billing.data.billingAccountId,
      model: billing.data.model,
      billingRoute: billing.data.billingRoute,
      snapshot: {
        id: snapshotId,
        pricing_metadata_snapshot: billing.data.pricingMetadataSnapshot,
      },
    });
  }
  const reservation = await reserveWorkflowAction(transaction, {
    organizationId: request.organizationId,
    runId: plan.job.run_id,
    runStepId: plan.job.run_step_id,
    action: plan.job.action,
    actionVersion: intent.action_version,
    agentVersionId: intent.agent_version_id,
    billing: billing.data,
    contentDigest: await budgetContentDigest({
      action: plan.job.action,
      actionVersion: intent.action_version,
      input: plan.job.input,
      billing: billing.data,
    }),
    policy: request.budgetPolicy,
    purpose: "fallback",
  });
  await transaction.query(
    `update bakery.jobs
        set installation_reservation_id = $3,
            updated_at = clock_timestamp(), version = version + 1
      where organization_id = $1 and id = $2`,
    [
      request.organizationId,
      request.jobId,
      reservation?.installationReservationId ?? null,
    ],
  );
  return true;
}

async function announceRunChange(
  transaction: PgTransactionClient,
  request: ModelFallbackRequest,
  runId: string,
): Promise<void> {
  const run = (await transaction.query<{
    application_id: string;
    repository_id: string;
    task_id: string;
    conversation_id: string;
    version: number;
  }>(
    `update bakery.workflow_runs r
        set version = r.version + 1, updated_at = clock_timestamp()
       from bakery.tasks t
      where r.organization_id = $1 and r.id = $2
        and t.organization_id = r.organization_id and t.id = r.task_id
      returning r.application_id, r.repository_id, r.task_id,
                t.conversation_id, r.version`,
    [request.organizationId, runId],
  )).rows[0];
  if (!run) return;
  await appendRunUpdated(transaction, {
    organizationId: request.organizationId,
    applicationId: run.application_id,
    repositoryId: run.repository_id,
    taskId: run.task_id,
    conversationId: run.conversation_id,
    runId,
    runVersion: run.version,
    traceId: request.traceId,
  });
}

async function recordSwitch(
  transaction: PgTransactionClient,
  request: ModelFallbackRequest,
  plan: Switch,
): Promise<void> {
  const id = crypto.randomUUID();
  await transaction.query(
    `insert into bakery.model_fallbacks (
       id, organization_id, run_id, run_step_id, job_id, attempt_id,
       from_model, to_provider, to_model, reason, resets_at
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      id,
      request.organizationId,
      plan.job.run_id,
      plan.job.run_step_id,
      request.jobId,
      request.attemptId,
      plan.fromModel,
      plan.pin.billing.provider,
      plan.pin.billing.model,
      REASON,
      plan.resetsAt,
    ],
  );
  await appendAudit(transaction, {
    organizationId: request.organizationId,
    principalId: request.principalId,
    operation: "modelFallbacks.switched",
    resourceType: "model_fallback",
    resourceId: id,
    requestId: request.requestId,
    traceId: request.traceId,
    details: {
      runId: plan.job.run_id,
      runStepId: plan.job.run_step_id,
      jobId: request.jobId,
      attemptId: request.attemptId,
      fromModel: plan.fromModel,
      toModel: plan.pin.billing.model,
      agentVersionId: plan.pin.agentVersionId,
      reason: REASON,
    },
  });
}

export async function switchToFallbackModel(
  transaction: PgTransactionClient,
  request: ModelFallbackRequest,
): Promise<boolean> {
  const plan = await planSwitch(transaction, request);
  if (plan === null) return false;
  await transaction.query(`savepoint ${SAVEPOINT}`);
  const undo = () => transaction.query(`rollback to savepoint ${SAVEPOINT}`);
  try {
    if (!await moveFunding(transaction, request, plan)) {
      await undo();
      return false;
    }
  } catch (error) {
    if (!(error instanceof StandardError)) throw error;
    await undo();
    return false;
  }
  await writeJobRepin(transaction, {
    organizationId: request.organizationId,
    jobId: request.jobId,
    billing: plan.billing,
  });
  await recordSwitch(transaction, request, plan);
  if (request.announceRun) {
    await announceRunChange(transaction, request, plan.job.run_id);
  }
  await transaction.query(`release savepoint ${SAVEPOINT}`);
  return true;
}

export async function switchBlockedQueuedJobs(
  transaction: PgTransactionClient,
  request: Omit<
    ModelFallbackRequest,
    "jobId" | "attemptId" | "onlyIfBlocked" | "announceRun"
  >,
): Promise<void> {
  const blocked = (await transaction.query<{ id: string }>(
    `select jobs.id
       from bakery.jobs
       join bakery.run_steps step
         on step.organization_id = jobs.organization_id
        and step.id = jobs.run_step_id
       join bakery.workflow_runs run
         on run.organization_id = step.organization_id
        and run.id = step.run_id
      where jobs.organization_id = $1
        and jobs.status = 'queued'
        and jobs.fallback_pin is not null
        and not exists (
          select 1 from bakery.model_fallbacks f
           where f.organization_id = jobs.organization_id and f.job_id = jobs.id
        )
        and ${providerQuotaBlockedSql("jobs")}
      order by jobs.id
      limit ${QUEUED_SWITCH_LIMIT}
        for update of jobs, run skip locked`,
    [request.organizationId],
  )).rows;
  for (const { id } of blocked) {
    await switchToFallbackModel(transaction, {
      ...request,
      jobId: id,
      attemptId: null,
      onlyIfBlocked: true,
      announceRun: true,
    });
  }
}
