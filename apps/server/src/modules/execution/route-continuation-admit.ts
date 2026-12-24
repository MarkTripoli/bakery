import type { z } from "zod";
import type { ActionContext } from "@bakery/contracts/action-registry";
import {
  BillingConfigSchema,
  type contractSchemas,
} from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import {
  appendAudit,
  appendDomainEvent,
  nextAggregateVersion,
  spendLimitsEnforced,
} from "@bakery/persistence";
import type { PgTransactionClient } from "../../platform/database.ts";
import { postgresErrorCode } from "../../platform/postgres-errors.ts";
import type { BudgetPolicy } from "../work/budget.ts";
import { requireWorkTransaction } from "../work/work-transaction.ts";
import {
  type ReplacedIntent,
  reserveReplacementHold,
  writeIntentRepin,
  writeJobRepin,
} from "./job-repin.ts";
import {
  type CandidateRouteRow,
  ineligibleReason,
  jobBillingRoute,
  readRouteAccount,
  readRoutePricing,
  TERMINAL_JOB_STATUSES,
} from "./route-continuations.ts";

type Admit = z.output<typeof contractSchemas.RouteContinuationAdmit>;
type Admitted = z.output<typeof contractSchemas.RouteContinuation>;
type Pin = Admitted["previousPin"];

const TERMINAL_RUN_STATUSES = [
  "completed",
  "failed",
  "canceled",
  "blocked",
  "needs_human",
];
const LIVE_ATTEMPT_STATUSES = ["leased", "running", "canceling"];
const LIVE_EFFECT_STATUSES = ["prepared", "submitted", "uncertain"];
const POSTGRES_UNIQUE_VIOLATION = "23505";

const refuse = (reason: string) =>
  new StandardError({ code: "STATE_CONFLICT", params: { reason } });

type JobRow = {
  id: string;
  action: string;
  status: string;
  current_fence: number | string;
  max_attempts: number;
  cancel_requested_at: Date | string | null;
  billing: Record<string, unknown> | null;
  agent_config: Record<string, unknown> | null;
  input: Record<string, unknown> | null;
  installation_reservation_id: string | null;
};

type RouteRow = CandidateRouteRow & {
  organization_id?: string;
  incident_id: string | null;
  billing_route: string;
  provider_account_id: string | null;
};

function pinOf(billing: Record<string, unknown>): Pin {
  return {
    provider: String(billing.provider),
    model: String(billing.model),
    billingRoute: billing.billingRoute as Pin["billingRoute"],
    billingAccountId: String(billing.billingAccountId),
  };
}

async function billingIdentityOf(
  transaction: PgTransactionClient,
  organizationId: string,
  route: RouteRow,
): Promise<string> {
  const account = await readRouteAccount(
    transaction,
    organizationId,
    route.provider_account_id,
  );
  if (!account) throw refuse("step_not_pinned_to_route");
  return account.billing_identity;
}

export type ContinuationAdmitter = Readonly<{
  organizationId: string;
  principalId: string;
  runId: string;
  requestId: string;
  traceId: string;
  stoppedHold?: StoppedHold;
}>;

export type StoppedHold = Readonly<{
  jobId: string;
  attemptId: string;
  budgetPolicy: BudgetPolicy | undefined;
}>;

export async function admitRouteContinuation(
  context: ActionContext,
  input: unknown,
): Promise<Admitted> {
  const { transaction, organizationId, principalId } = requireWorkTransaction(
    context,
  );
  const runId = context.params.id;
  if (!runId) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return await admitRouteContinuationFor(transaction, {
    organizationId,
    principalId,
    runId,
    requestId: context.requestId,
    traceId: context.traceId,
  }, input as Admit);
}

export async function admitRouteContinuationFor(
  transaction: PgTransactionClient,
  admitter: ContinuationAdmitter,
  value: Admit,
): Promise<Admitted> {
  const { organizationId, principalId, runId } = admitter;

  // 1. Attempts, then jobs, of the step (the lock order above). Nothing is
  //    written until every check has passed.
  const attempts = (await transaction.query<
    { id: string; job_id: string; status: string }
  >(
    `select a.id, a.job_id, a.status
       from bakery.job_attempts as a
       join bakery.jobs as j
         on j.organization_id = a.organization_id and j.id = a.job_id
       join bakery.run_steps as s
         on s.organization_id = j.organization_id and s.id = j.run_step_id
      where a.organization_id = $1 and s.run_id = $2 and s.id = $3
      order by a.id
        for update of a`,
    [organizationId, runId, value.runStepId],
  )).rows;
  const jobs = (await transaction.query<JobRow>(
    `select j.id, j.action, j.status, j.current_fence, j.max_attempts,
            j.cancel_requested_at, j.billing, j.agent_config, j.input,
            j.installation_reservation_id
       from bakery.jobs as j
       join bakery.run_steps as s
         on s.organization_id = j.organization_id and s.id = j.run_step_id
      where j.organization_id = $1 and s.run_id = $2 and s.id = $3
      order by j.id
        for update of j`,
    [organizationId, runId, value.runStepId],
  )).rows;
  // The step is looked up inside the run and the organization, so another
  // organization's run, or a step of another run, is absent.
  if (jobs.length === 0) {
    throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  }

  // 2. The run, under its lock. A cancel that won shows as a terminal run; a change
  //    since the offer shows as a different version.
  const run = (await transaction.query<{ status: string; version: number }>(
    `select status, version from bakery.workflow_runs
      where organization_id = $1 and id = $2
        for update`,
    [organizationId, runId],
  )).rows[0];
  if (!run) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  if (TERMINAL_RUN_STATUSES.includes(run.status)) {
    throw refuse("run_not_active");
  }
  if (run.version !== value.runVersion) {
    throw new StandardError({ code: "PRECONDITION_FAILED" });
  }

  // 3. The incident and the route it is on, under their locks. Recovered,
  //    superseded, or a newer generation is a stale choice: nothing is committed.
  const incident = (await transaction.query<
    { id: string; route_id: string; generation: number; status: string }
  >(
    `select id, route_id, generation, status from bakery.provider_incidents
      where organization_id = $1 and id = $2
        for update`,
    [organizationId, value.incidentId],
  )).rows[0];
  if (
    !incident || incident.status !== "open" ||
    incident.generation !== value.incidentGeneration
  ) throw refuse("incident_not_current");
  const source =
    (await transaction.query<RouteRow & { provider: string; model: string }>(
      `select id, provider, model, harness, billing_route, status, health,
            incident_id, provider_account_id
       from bakery.provider_routes
      where organization_id = $1 and id = $2
        for update`,
      [organizationId, incident.route_id],
    )).rows[0];
  if (
    !source || source.status !== "active" || source.incident_id !== incident.id
  ) {
    throw refuse("incident_not_current");
  }

  // 4. The jobs still pinned to that route. If the pin moved since the offer, the
  //    offer is stale.
  const moving = jobs.filter((job) => {
    if (TERMINAL_JOB_STATUSES.includes(job.status)) return false;
    if (job.agent_config?.harness !== source.harness) return false;
    const billing = job.billing;
    if (billing === null) {
      return source.billing_route === "subscription" &&
        job.input?.model === source.model;
    }
    return billing.provider === source.provider &&
      billing.model === source.model &&
      jobBillingRoute(source.billing_route) === billing.billingRoute;
  });
  if (moving.length === 0) throw refuse("step_not_pinned_to_route");

  // 5. The target: in this organization, eligible, and a real change of pin.
  if (value.targetRouteId === source.id) throw refuse("target_pin_unchanged");
  const target =
    (await transaction.query<RouteRow & { provider: string; model: string }>(
      `select id, provider, model, harness, billing_route, status, health,
            incident_id, provider_account_id
       from bakery.provider_routes
      where organization_id = $1 and id = $2
        for share`,
      [organizationId, value.targetRouteId],
    )).rows[0];
  if (!target) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  const reason = ineligibleReason(target, source.harness);
  if (reason !== null) throw refuse(`target_${reason}`);

  const enforced = await spendLimitsEnforced(transaction, organizationId);
  const needsPrice = enforced ||
    moving.some((job) => job.installation_reservation_id !== null);
  const pricing = await readRoutePricing(transaction, organizationId, target);
  if (
    pricing === null || (needsPrice && pricing.snapshot === null) ||
    (pricing.billingRoute !== "subscription" &&
      moving.some((job) => job.billing === null))
  ) {
    throw refuse("target_pricing_unavailable");
  }
  const { billingRoute: targetRoute, account, snapshot } = pricing;

  // 6. Every job to move, checked before any is touched.
  const plans = [];
  for (const job of moving) {
    if (job.status === "awaiting_reconciliation") {
      // Unknown effects must be settled first; a continuation would paper over them.
      throw refuse("awaiting_reconciliation");
    }
    if (job.cancel_requested_at !== null) throw refuse("cancel_requested");
    if (enforced && job.installation_reservation_id === null) {
      throw refuse("job_not_funded");
    }
    const mine = attempts.filter((attempt) => attempt.job_id === job.id);
    const live = mine.filter((attempt) =>
      LIVE_ATTEMPT_STATUSES.includes(attempt.status)
    );
    // The live attempt becomes terminal, and the new attempt needs a free one.
    if (mine.length >= job.max_attempts) {
      throw refuse("attempt_budget_exhausted");
    }

    const effects = await transaction.query(
      `select 1 from bakery.external_effects
        where organization_id = $1 and run_step_id = $2 and status = any($3::text[])
        limit 1`,
      [organizationId, value.runStepId, LIVE_EFFECT_STATUSES],
    );
    if (job.installation_reservation_id === null) {
      if (effects.rows.length > 0) throw refuse("spend_in_flight");
      plans.push({ job, live, intentId: null, replaced: null });
      continue;
    }

    if (admitter.stoppedHold?.jobId === job.id) {
      if (effects.rows.length > 0) throw refuse("spend_in_flight");
      const replaced = (await transaction.query<ReplacedIntent>(
        `select action_version, agent_version_id
           from bakery.budget_action_intents
          where organization_id = $1 and installation_reservation_id = $2
            for update`,
        [organizationId, job.installation_reservation_id],
      )).rows[0];
      if (!replaced) throw refuse("job_not_funded");
      plans.push({ job, live, intentId: null, replaced });
      continue;
    }

    const intent = (await transaction.query<{
      id: string;
      status: string;
      dedupe_key: string;
      call_status: string | null;
      provider_call_id: string | null;
    }>(
      `select intent.id, intent.status, intent.dedupe_key,
              call.status as call_status, call.provider_call_id
         from bakery.budget_action_intents as intent
         left join bakery.provider_call_intents as call
           on call.id = intent.provider_call_intent_id
        where intent.organization_id = $1
          and intent.installation_reservation_id = $2
          for update of intent`,
      [organizationId, job.installation_reservation_id],
    )).rows[0];
    if (!intent) throw refuse("job_not_funded");
    const reservations = (await transaction.query<{ status: string }>(
      `select status from bakery.budget_reservations
        where organization_id = $1 and dedupe_key = $2
          for update`,
      [organizationId, intent.dedupe_key],
    )).rows;
    const usage = await transaction.query(
      `select 1 from bakery.usage_records
        where organization_id = $1 and budget_reservation_id = $2 limit 1`,
      [organizationId, job.installation_reservation_id],
    );
    const unspent = intent.status === "held" && reservations.length > 0 &&
      reservations.every((reservation) => reservation.status === "held") &&
      intent.call_status === "pending" && intent.provider_call_id === null &&
      usage.rows.length === 0 && effects.rows.length === 0;
    if (!unspent) throw refuse("spend_in_flight");
    plans.push({ job, live, intentId: intent.id, replaced: null });
  }
  const newPinFor = (billing: Record<string, unknown>) => ({
    ...billing,
    provider: target.provider,
    model: target.model,
    billingRoute: targetRoute,
    billingAccountId: account.billing_identity,
    ...(snapshot === null
      ? {}
      : { pricingMetadataSnapshot: snapshot.pricing_metadata_snapshot }),
  });
  const firstPlan = plans[0]!;
  const newPin = pinOf(newPinFor(firstPlan.job.billing ?? {}));
  const previousPin = firstPlan.job.billing === null
    ? {
      provider: source.provider,
      model: source.model,
      billingRoute: "subscription" as const,
      billingAccountId: await billingIdentityOf(
        transaction,
        organizationId,
        source,
      ),
    }
    : pinOf(firstPlan.job.billing);
  if (
    previousPin.provider === newPin.provider &&
    previousPin.model === newPin.model &&
    previousPin.billingRoute === newPin.billingRoute &&
    previousPin.billingAccountId === newPin.billingAccountId
  ) {
    // Only the pin has an effect, so a target with the same pin changes nothing.
    throw refuse("target_pin_unchanged");
  }

  // 7. The writes. Fence, re-price and re-pin, in that order, for every job.
  for (const { job, live, intentId, replaced } of plans) {
    if (live.length > 0) {
      // The old producer stops: its attempt is lost and the fence advances, so its
      // next heartbeat, event or result is refused as `LEASE_FENCED`.
      await transaction.query(
        `update bakery.job_attempts
            set status = 'lost', ended_at = clock_timestamp(),
                updated_at = clock_timestamp(), version = version + 1
          where organization_id = $1 and job_id = $2 and status = any($3::text[])`,
        [organizationId, job.id, LIVE_ATTEMPT_STATUSES],
      );
      const requeued = await transaction.query(
        `update bakery.jobs
            set status = 'queued', current_fence = current_fence + 1,
                updated_at = clock_timestamp(), version = version + 1
          where organization_id = $1 and id = $2
            and status in ('leased', 'running')`,
        [organizationId, job.id],
      );
      if (requeued.rowCount !== 1) throw refuse("spend_in_flight");
    }
    if (job.billing === null) {
      await transaction.query(
        `update bakery.jobs
            set input = jsonb_set(input, '{model}', to_jsonb($3::text)),
                updated_at = clock_timestamp(), version = version + 1
          where organization_id = $1 and id = $2`,
        [organizationId, job.id, target.model],
      );
      continue;
    }
    const billing = newPinFor(job.billing);
    if (
      intentId !== null &&
      !await writeIntentRepin(transaction, {
        organizationId,
        intentId,
        provider: target.provider,
        billingAccountId: account.billing_identity,
        model: target.model,
        billingRoute: targetRoute,
        snapshot: snapshot!,
      })
    ) throw refuse("spend_in_flight");
    await writeJobRepin(transaction, {
      organizationId,
      jobId: job.id,
      billing,
    });
    if (replaced !== null && admitter.stoppedHold !== undefined) {
      const funded = BillingConfigSchema.safeParse(billing);
      if (!funded.success) throw refuse("target_pricing_unavailable");
      await reserveReplacementHold(transaction, {
        organizationId,
        jobId: job.id,
        runId,
        runStepId: value.runStepId,
        action: job.action,
        input: job.input,
        intent: replaced,
        billing: funded.data,
        policy: admitter.stoppedHold.budgetPolicy,
        purpose: `switch:${admitter.stoppedHold.attemptId}`,
      });
    }
  }

  // 8. The run's version moves, so a second submission naming the old version is
  //    refused; and the record, which the unique key makes one per step and
  //    generation even if the locks above were wrong.
  await transaction.query(
    `update bakery.workflow_runs
        set version = version + 1, updated_at = clock_timestamp()
      where organization_id = $1 and id = $2`,
    [organizationId, runId],
  );
  // One row records the continuation: the unique key allows one per step and
  // generation. A step has at most one claimable job (`jobs` is unique on
  // (run_step_id, action) and the claim check refuses any job whose action is not the
  // step's frozen one), so the claim matches the row by `job_id`.
  let continuation: { id: string; created_at: Date | string };
  try {
    continuation = (await transaction.query<
      { id: string; created_at: Date | string }
    >(
      `insert into bakery.route_continuations (
         organization_id, run_id, run_step_id, job_id, incident_id,
         incident_generation, source_route_id, target_route_id,
         admitted_by_principal_id
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       returning id, created_at`,
      [
        organizationId,
        runId,
        value.runStepId,
        firstPlan.job.id,
        incident.id,
        incident.generation,
        source.id,
        target.id,
        principalId,
      ],
    )).rows[0]!;
  } catch (error) {
    if (postgresErrorCode(error) === POSTGRES_UNIQUE_VIOLATION) {
      throw refuse("already_continued");
    }
    throw error;
  }

  // 9. Audited with what changed: both pins and both routes, and the pricing
  //    snapshot the step is now priced against.
  await appendAudit(transaction, {
    organizationId,
    principalId,
    operation: "routeContinuations.admit",
    resourceType: "route_continuation",
    resourceId: continuation.id,
    requestId: admitter.requestId,
    traceId: admitter.traceId,
    details: {
      runId,
      runStepId: value.runStepId,
      incidentId: incident.id,
      incidentGeneration: incident.generation,
      sourceRouteId: source.id,
      targetRouteId: target.id,
      previousProvider: previousPin.provider,
      previousModel: previousPin.model,
      previousBillingAccountId: previousPin.billingAccountId,
      newProvider: newPin.provider,
      newModel: newPin.model,
      newBillingAccountId: newPin.billingAccountId,
      pricingSnapshotId: snapshot?.id ?? null,
      jobsMoved: plans.length,
    },
  });
  await appendDomainEvent(transaction, {
    organizationId,
    applicationId: null,
    repositoryId: null,
    eventType: "routeContinuations.admitted",
    aggregateId: continuation.id,
    aggregateVersion: await nextAggregateVersion(
      transaction,
      organizationId,
      continuation.id,
      "routeContinuations.admitted",
    ),
    payload: { resourceId: continuation.id, resourceVersion: run.version + 1 },
    traceId: admitter.traceId,
  });

  return {
    id: continuation.id,
    runId,
    runStepId: value.runStepId,
    jobId: firstPlan.job.id,
    incidentId: incident.id,
    incidentGeneration: incident.generation,
    sourceRouteId: source.id,
    targetRouteId: target.id,
    previousPin,
    newPin,
    admittedAt: new Date(continuation.created_at).toISOString(),
  };
}
