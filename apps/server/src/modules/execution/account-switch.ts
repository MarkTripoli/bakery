import {
  type AccountSwitchingDecision,
  chooseSwitchTarget,
  conditionForIncidentReason,
  evaluateAccountSwitching,
  type SwitchCandidate,
} from "@bakery/contracts/behaviour-rules";
import { StandardError } from "@bakery/contracts/http";
import { appendAudit } from "@bakery/persistence";
import type { PgTransactionClient } from "../../platform/database.ts";
import { type BudgetPolicy, closeStoppedActionHold } from "../work/budget.ts";
import { readAccountSwitchingRules } from "../agents/account-switching-rules.ts";
import { classifyAttemptFault } from "./attempt-route-evidence.ts";
import type { ProbeResult } from "./provider-incidents.ts";
import {
  admitRouteContinuationFor,
  type StoppedHold,
} from "./route-continuation-admit.ts";
import { ineligibleReason, readRoutePricing } from "./route-continuations.ts";

export type FailedAttempt = Readonly<{
  organizationId: string;
  jobId: string;
  attemptId: string;
  principalId: string;
  fault: unknown;
  routeEvidence: readonly ProbeResult[];
  requestId: string;
  traceId: string;
  stoppedHold?: StoppedHold;
}>;

export type StoppedAttempt = Readonly<{
  held: Omit<Parameters<typeof closeStoppedActionHold>[1], "usage"> | null;
  usage: Parameters<typeof closeStoppedActionHold>[1]["usage"];
  switchable: FailedAttempt | null;
  budgetPolicy: BudgetPolicy | undefined;
}>;

export async function closeHoldThenSwitchAccount(
  transaction: PgTransactionClient,
  stopped: StoppedAttempt,
) {
  const { held, switchable } = stopped;
  const hold = held === null
    ? null
    : await closeStoppedActionHold(transaction, {
      ...held,
      usage: stopped.usage,
    });
  const accountSwitch = switchable === null
    ? null
    : await applyAccountSwitchingRules(transaction, {
      ...switchable,
      stoppedHold: held === null ? undefined : {
        jobId: switchable.jobId,
        attemptId: held.attemptId,
        budgetPolicy: stopped.budgetPolicy,
      },
    });
  return { hold, accountSwitch };
}

export type AccountSwitchRecord = Readonly<{
  id: string;
  decision: AccountSwitchingDecision;
  targetRouteId: string | null;
  routeContinuationId: string | null;
  refusedReason: string | null;
}>;

type StepRow = {
  run_id: string;
  run_step_id: string;
  run_version: number;
  requested_by: string | null;
  task_id: string | null;
  task_type: string | null;
};

type SourceRow = {
  id: string;
  provider: string;
  model: string;
  harness: string;
  provider_account_id: string | null;
};

type CandidateRow = {
  id: string;
  provider: string;
  model: string;
  harness: string;
  billing_route: string;
  status: string;
  health: string;
  provider_account_id: string | null;
  owner_principal_id: string | null;
};

const SAVEPOINT = "account_switch";

function openIncidentOf(evidence: readonly ProbeResult[]) {
  for (const result of evidence) {
    if (
      (result.kind === "opened" || result.kind === "updated") &&
      result.incidentId !== null
    ) {
      return { incidentId: result.incidentId, generation: result.generation };
    }
  }
  return null;
}

async function readStep(
  transaction: PgTransactionClient,
  organizationId: string,
  jobId: string,
): Promise<StepRow | undefined> {
  return (await transaction.query<StepRow>(
    `select s.run_id, s.id as run_step_id, r.version as run_version,
            r.requested_by, r.task_id, t.task_type
       from bakery.jobs as j
       join bakery.run_steps as s
         on s.organization_id = j.organization_id and s.id = j.run_step_id
       join bakery.workflow_runs as r
         on r.organization_id = s.organization_id and r.id = s.run_id
       left join bakery.tasks as t
         on t.organization_id = r.organization_id and t.id = r.task_id
      where j.organization_id = $1 and j.id = $2`,
    [organizationId, jobId],
  )).rows[0];
}

async function findSwitchTarget(
  transaction: PgTransactionClient,
  organizationId: string,
  incidentId: string,
  decision: AccountSwitchingDecision,
  requesterPrincipalId: string | null,
): Promise<string | null> {
  const source = (await transaction.query<SourceRow>(
    `select pr.id, pr.provider, pr.model, pr.harness, pr.provider_account_id
       from bakery.provider_incidents as i
       join bakery.provider_routes as pr
         on pr.organization_id = i.organization_id and pr.id = i.route_id
      where i.organization_id = $1 and i.id = $2`,
    [organizationId, incidentId],
  )).rows[0];
  if (!source) return null;
  const rows = (await transaction.query<CandidateRow>(
    `select pr.id, pr.provider, pr.model, pr.harness, pr.billing_route,
            pr.status, pr.health, pr.provider_account_id, a.owner_principal_id
       from bakery.provider_routes as pr
       join bakery.model_provider_accounts as a
         on a.organization_id = pr.organization_id
        and a.id = pr.provider_account_id
      where pr.organization_id = $1 and pr.provider = $2 and pr.model = $3
        and pr.id <> $4 and pr.provider_account_id is distinct from $5
      order by pr.id`,
    [
      organizationId,
      source.provider,
      source.model,
      source.id,
      source.provider_account_id,
    ],
  )).rows;
  const candidates: SwitchCandidate[] = [];
  for (const row of rows) {
    if (ineligibleReason(row, source.harness) !== null) continue;
    if (
      row.billing_route !== "api_metered" &&
      row.billing_route !== "subscription"
    ) continue;
    const pricing = await readRoutePricing(transaction, organizationId, row);
    candidates.push({
      routeId: row.id,
      billingRoute: row.billing_route,
      accountOwnerPrincipalId: row.owner_principal_id,
      health: row.health as SwitchCandidate["health"],
      priced: pricing !== null,
    });
  }
  return chooseSwitchTarget(decision, candidates, requesterPrincipalId)
    ?.routeId ?? null;
}

function refusalOf(error: StandardError): string {
  const reason = error.params?.reason;
  return typeof reason === "string" ? reason : error.code;
}

export async function applyAccountSwitchingRules(
  transaction: PgTransactionClient,
  attempt: FailedAttempt,
): Promise<AccountSwitchRecord | null> {
  const failure = classifyAttemptFault(attempt.fault);
  if (failure === null) return null;
  const condition = conditionForIncidentReason(failure.reason);
  if (condition === null) return null;
  const { organizationId } = attempt;
  const { rules } = await readAccountSwitchingRules(
    transaction,
    organizationId,
  );
  if (rules.length === 0) return null;
  const step = await readStep(transaction, organizationId, attempt.jobId);
  if (!step) return null;
  const pipeline = step.task_type ?? "";
  const decision = evaluateAccountSwitching(rules, { pipeline, condition });

  let targetRouteId: string | null = null;
  let routeContinuationId: string | null = null;
  let refusedReason: string | null = null;
  if (decision.outcome === "switch") {
    const incident = openIncidentOf(attempt.routeEvidence);
    targetRouteId = incident === null ? null : await findSwitchTarget(
      transaction,
      organizationId,
      incident.incidentId,
      decision,
      step.requested_by,
    );
    if (incident === null) refusedReason = "no_open_incident";
    else if (targetRouteId === null) refusedReason = "no_allowed_account";
    else {
      await transaction.query(`savepoint ${SAVEPOINT}`);
      try {
        const admitted = await admitRouteContinuationFor(transaction, {
          organizationId,
          principalId: attempt.principalId,
          runId: step.run_id,
          requestId: attempt.requestId,
          traceId: attempt.traceId,
          stoppedHold: attempt.stoppedHold,
        }, {
          runStepId: step.run_step_id,
          runVersion: step.run_version,
          incidentId: incident.incidentId,
          incidentGeneration: incident.generation,
          targetRouteId,
        });
        await transaction.query(`release savepoint ${SAVEPOINT}`);
        routeContinuationId = admitted.id;
      } catch (error) {
        if (!(error instanceof StandardError)) throw error;
        await transaction.query(`rollback to savepoint ${SAVEPOINT}`);
        refusedReason = refusalOf(error);
      }
    }
  }

  const id = crypto.randomUUID();
  await transaction.query(
    `insert into bakery.account_switching_decisions (
       id, organization_id, run_id, run_step_id, job_id, attempt_id, task_id,
       pipeline, decision, target_route_id, route_continuation_id,
       refused_reason
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12)`,
    [
      id,
      organizationId,
      step.run_id,
      step.run_step_id,
      attempt.jobId,
      attempt.attemptId,
      step.task_id,
      step.task_type,
      JSON.stringify(decision),
      targetRouteId,
      routeContinuationId,
      refusedReason,
    ],
  );
  await appendAudit(transaction, {
    organizationId,
    principalId: attempt.principalId,
    operation: "accountSwitching.decided",
    resourceType: "account_switching_decision",
    resourceId: id,
    requestId: attempt.requestId,
    traceId: attempt.traceId,
    details: {
      runId: step.run_id,
      runStepId: step.run_step_id,
      attemptId: attempt.attemptId,
      outcome: decision.outcome,
      condition: decision.condition,
      appliedRuleId: decision.appliedRule?.id ?? null,
      targetRouteId,
      routeContinuationId,
      refusedReason,
    },
  });
  return { id, decision, targetRouteId, routeContinuationId, refusedReason };
}
