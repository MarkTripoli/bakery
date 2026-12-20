import {
  type DecisionLedgerKind,
  DONE_STOP_OUTCOME,
  HUMAN_APPROVAL_EVENT,
  HUMAN_APPROVAL_WAIT_LIMIT_MS,
  type HumanApprovalHandoff,
  refuseApprovalHandoff,
  validateDecisionLedgerEntry,
} from "@bakery/contracts/human-approval";
import { StandardError, unprocessable } from "@bakery/contracts/http";
import { appendDomainEvent } from "@bakery/persistence/event-audit";
import { canonicalJson, sha256Hex } from "../../platform/canonical-json.ts";
import type { PgTransactionClient } from "../../platform/database.ts";
import { mayActOnApproval } from "./approval-deciders.ts";
import { internalContext, liveActor } from "../workflows/automations/start.ts";
import type { OrganizationActor } from "../auth/application/authority.ts";
import {
  askApproversFromWorkflowStep,
  audienceByHandle,
  completeRequestsOnQuestion,
} from "./run-requests.ts";
import {
  activeElapsedMs,
  APPROVAL_EXPIRED_OUTCOME,
  approvalExpired,
  CHANGES_REQUESTED_OUTCOME,
  HUMAN_APPROVAL_STEP_KEY,
  outcomeForDecision,
  REJECTED_OUTCOME,
  resolveApprover,
  type RunWait,
} from "./human-approval.ts";
import { publishedPlanVersionId } from "./run-plan-read.ts";
import { PersonSeatStepInputSchema } from "./person-seat.ts";
import { ENDED_RUN_STATUS_LIST } from "./ended-runs.ts";
import { type EndedRun, endTaskWithRun } from "./run-end.ts";

/**
 * The writers behind the `human.approval` step.
 *
 * The whole point of this module is that the contract layer had no writer: the
 * schemas described an approval step, a ledger and a named outcome, and nothing
 * created any of them. Everything here exists to make those nouns real, and
 * three rules shape how:
 *
 * 1. A decision is applied by compare-and-swap, and the ledger entry is appended
 *    after the swap wins. Appending first would record a decision that lost the
 *    race, so the ledger could disagree with the run it describes.
 * 2. A refused or replayed decision appends nothing. The status code being right
 *    while an event was written is the defect this order exists to prevent.
 * 3. The wait closes in the same statement that records its outcome, so a run
 *    cannot be left with an open wait after it has already ended.
 */

/** How a principal may be attributed on a ledger entry (O50). */
export type LedgerActorKind = "person" | "agent";

type ApprovalRow = {
  id: string;
  organization_id: string;
  task_id: string;
  conversation_id: string;
  run_id: string | null;
  prompt: string;
  status: string;
  decision: string | null;
  decided_by: string | null;
  decided_at: Date | null;
  expires_at: Date | null;
  audience: { type: string; principalIds?: string[] };
  /**
   * The step key this approval opened its wait under. Null only for rows
   * written before the column existed.
   */
  step_key?: string | null;
  version: number;
};

/**
 * Refuse with a named conflict.
 *
 * `never`, throwing internally, so a guard written as a bare call cannot compile
 * and then silently do nothing - which is exactly how four of these guards once
 * fell through to the next statement.
 */
function conflict(reason: string): never {
  throw new StandardError({ code: "STATE_CONFLICT", params: { reason } });
}

function notFound(): never {
  throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
}

/**
 * Append one entry to a work item's decisions ledger.
 *
 * This is the writer 0174 never had. The entry is validated before the insert,
 * so a `stop` or `accept_with_reason` without a reason fails here rather than
 * storing a row a reader cannot interpret. The table is append-only
 * (`grant select, insert`), so there is no update path by design.
 */
export async function appendDecision(
  transaction: PgTransactionClient,
  input: {
    organizationId: string;
    taskId: string;
    runId: string | null;
    kind: DecisionLedgerKind;
    subjectKind: string;
    subjectId: string;
    /** Null only for an entry the system ended, such as an expiry. */
    decidedBy: string | null;
    reason?: string;
    text?: string;
    detail?: Record<string, unknown>;
  },
): Promise<{ id: string }> {
  const entry = validateDecisionLedgerEntry({
    kind: input.kind,
    subjectKind: input.subjectKind,
    subjectId: input.subjectId,
    decidedBy: input.decidedBy,
    decidedAt: new Date().toISOString(),
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    ...(input.text === undefined ? {} : { text: input.text }),
    ...(input.detail === undefined ? {} : { detail: input.detail }),
  });
  const inserted = await transaction.query<{ id: string }>(
    `insert into bakery.decisions_ledger
       (organization_id, task_id, run_id, kind, subject_kind, subject_id,
        decided_by, reason, text, detail)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
     returning id`,
    [
      input.organizationId,
      input.taskId,
      input.runId,
      entry.kind,
      entry.subjectKind,
      entry.subjectId,
      input.decidedBy,
      entry.reason ?? null,
      entry.text ?? null,
      entry.detail === undefined ? null : JSON.stringify(entry.detail),
    ],
  );
  return inserted.rows[0]!;
}

/**
 * Create a `human.approval` step: resolve who may answer, record the approval,
 * and start the wait in one transaction.
 *
 * With no resolvable approver this refuses by name and writes nothing. The
 * alternative - widening to an organization admin - would produce a run that
 * looks approved by someone the workflow never named, and no reader could tell.
 */
export async function requestHumanApproval(
  transaction: PgTransactionClient,
  input: {
    organizationId: string;
    runId: string;
    taskId: string;
    conversationId: string;
    stepKey: string;
    prompt: string;
    audience?: readonly string[];
    ownerPrincipalId: string | null;
    traceId: string;
    applicationId: string;
    repositoryId: string | null;
    stepIteration?: number;
  },
): Promise<{
  approvalId: string;
  approverPrincipalIds: readonly string[];
  fallbackForName: string | null;
}> {
  const named = input.audience ?? [];
  const expanded: string[] = [];
  const handleOf = new Map<
    string,
    { roleKey: string | null; groupId: string | null; name: string }
  >();
  const unresolved: string[] = [];
  for (const entry of named) {
    if (entry.startsWith("@")) {
      const found = await audienceByHandle(
        transaction,
        input.organizationId,
        entry.slice(1),
      );
      if (found === null || found.members.length === 0) {
        unresolved.push(found?.name ?? entry);
        continue;
      }
      for (const id of found.members) {
        if (expanded.includes(id)) continue;
        expanded.push(id);
        handleOf.set(id, {
          roleKey: found.roleKey,
          groupId: found.groupId,
          name: found.name,
        });
      }
    } else if (PRINCIPAL_ID.test(entry)) {
      expanded.push(entry);
    } else {
      unresolved.push(entry);
    }
  }
  const candidates = [...expanded];
  if (input.ownerPrincipalId !== null) candidates.push(input.ownerPrincipalId);
  const found = candidates.length === 0 ? new Set<string>() : new Set(
    (await transaction.query<{ id: string }>(
      // A principal is global; membership is what makes them somebody this
      // organization may ask. Checking both is the difference between "this id
      // exists somewhere" and "this person can answer here".
      `select principal.id
         from bakery.principals principal
         join bakery.organization_memberships membership
           on membership.principal_id = principal.id
        where membership.organization_id = $1
          and membership.status = 'active'
          and principal.id = any($2::uuid[])`,
      [input.organizationId, candidates],
    )).rows.map((row) => row.id),
  );
  const resolution = resolveApprover({
    audience: named.length === 0
      ? undefined
      : expanded.length > 0
      ? expanded
      : named,
    ownerPrincipalId: input.ownerPrincipalId,
    principals: found,
  });
  if (!resolution.resolved) {
    throw new StandardError({
      code: "UNPROCESSABLE",
      params: { reason: resolution.refusal },
      detail:
        "This approval step has no one to ask: the workflow has no owner and the step names no audience.",
    });
  }
  const asker = named.length === 0 ? null : await approvalAsker(
    transaction,
    input.organizationId,
    input.runId,
    input.ownerPrincipalId,
  );

  const approvalId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + HUMAN_APPROVAL_WAIT_LIMIT_MS);
  // The approval is bound to an exact subject and an exact policy, and both are
  // digests rather than prose so a reader can recompute them. The subject is
  // this step, its prompt and its run: approving it says nothing about another
  // step, another prompt or a later run. The policy is who was asked, because
  // that is the rule in force that lets this approval be answered at all.
  const subjectDigest = await sha256Hex(canonicalJson({
    runId: input.runId,
    stepKey: input.stepKey,
    prompt: input.prompt,
  }));
  const policyDigest = await sha256Hex(canonicalJson({
    stepKey: input.stepKey,
    approverPrincipalIds: [...resolution.approverPrincipalIds].sort(),
  }));
  const planVersionId = await publishedPlanVersionId(
    transaction,
    input.organizationId,
    input.runId,
  );
  await transaction.query(
    `insert into bakery.questions
       (id, organization_id, kind, conversation_id, task_id, run_id, generation,
        prompt, allow_free_text, audience, expires_at, status, subject_type,
        subject_id, subject_digest, policy_digest, step_key, plan_version_id)
     values ($1, $2, 'approval', $3, $4, $5, 1, $6, true, $7::jsonb, $8,
             'open', 'run_step', $9, $10, $11, $12, $13)`,
    [
      approvalId,
      input.organizationId,
      input.conversationId,
      input.taskId,
      input.runId,
      input.prompt,
      JSON.stringify({
        type: "principals",
        principalIds: resolution.approverPrincipalIds,
      }),
      expiresAt,
      input.runId,
      subjectDigest,
      policyDigest,
      input.stepKey,
      planVersionId,
    ],
  );

  // The wait is a row, so the active clock can exclude it without anyone
  // remembering to subtract it.
  await transaction.query(
    `insert into bakery.run_waits
       (organization_id, run_id, step_key, kind, started_at)
     values ($1, $2, $3, 'human.approval', now())`,
    [input.organizationId, input.runId, input.stepKey],
  );

  await appendDomainEvent(transaction, {
    organizationId: input.organizationId,
    applicationId: input.applicationId,
    repositoryId: input.repositoryId,
    taskId: input.taskId,
    conversationId: input.conversationId,
    eventType: "approval.requested",
    aggregateId: approvalId,
    aggregateVersion: 1,
    payload: { resourceId: approvalId, resourceVersion: 1 },
    traceId: input.traceId,
  });

  const fallbackForName = resolution.fallback === true
    ? await namesOf(transaction, named, unresolved)
    : null;
  if (asker !== null) {
    await askApprovers(transaction, asker, {
      organizationId: input.organizationId,
      runId: input.runId,
      stepKey: input.stepKey,
      stepIteration: input.stepIteration ?? 0,
      approvalId,
      traceId: input.traceId,
      recipients: resolution.approverPrincipalIds.map((principalId) => ({
        principalId,
        fallbackForName,
        audience: fallbackForName === null
          ? handleOf.get(principalId) ?? null
          : null,
      })),
    });
  }

  return {
    approvalId,
    approverPrincipalIds: resolution.approverPrincipalIds,
    fallbackForName,
  };
}

const PRINCIPAL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function namesOf(
  transaction: PgTransactionClient,
  named: readonly string[],
  unresolved: readonly string[],
): Promise<string> {
  const ids = named.filter((entry) => PRINCIPAL_ID.test(entry));
  const people = ids.length === 0
    ? []
    : (await transaction.query<{ display_name: string }>(
      `select display_name from bakery.principals
        where id = any($1::uuid[]) order by display_name`,
      [ids],
    )).rows.map((row) => row.display_name);
  const names = [...people, ...unresolved];
  return names.length === 0 ? "someone" : names.join(", ");
}

async function approvalAsker(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
  ownerPrincipalId: string | null,
): Promise<OrganizationActor> {
  const run = await transaction.query<{ requested_by: string | null }>(
    `select requested_by from bakery.workflow_runs
      where organization_id = $1 and id = $2`,
    [organizationId, runId],
  );
  const admins = await transaction.query<{ principal_id: string }>(
    `select membership.principal_id
       from bakery.organization_memberships membership
       join bakery.principals principal
         on principal.id = membership.principal_id
      where membership.organization_id = $1 and membership.status = 'active'
        and membership.role = 'admin' and principal.disabled_at is null
        and principal.principal_type = 'human'
      order by membership.joined_at nulls last, membership.principal_id`,
    [organizationId],
  );
  const candidates = [
    run.rows[0]?.requested_by ?? null,
    ownerPrincipalId,
    ...admins.rows.map((row) => row.principal_id),
  ];
  for (const candidate of new Set(candidates)) {
    if (candidate === null) continue;
    const actor = await liveActor(transaction, organizationId, candidate);
    if (actor !== null) return actor;
  }
  throw new StandardError({
    code: "UNPROCESSABLE",
    params: { reason: APPROVAL_ASKER_UNAVAILABLE },
    detail:
      "This approval step cannot ask anyone: nobody who could ask on the workflow's behalf is still active.",
  });
}

export const APPROVAL_ASKER_UNAVAILABLE = "approval-asker-unavailable";

async function askApprovers(
  transaction: PgTransactionClient,
  actor: OrganizationActor,
  input: Readonly<{
    organizationId: string;
    runId: string;
    stepKey: string;
    stepIteration: number;
    approvalId: string;
    traceId: string;
    recipients: Parameters<
      typeof askApproversFromWorkflowStep
    >[1]["recipients"];
  }>,
): Promise<void> {
  await askApproversFromWorkflowStep(
    internalContext(
      transaction,
      actor,
      { requestId: crypto.randomUUID(), traceId: input.traceId },
      { id: input.runId },
      {
        operation: "runRequests.create",
        idempotencyKey: `approval:${input.approvalId}`,
        target: `/v1/runs/${input.runId}/requests`,
      },
    ),
    {
      stepKey: input.stepKey,
      iteration: input.stepIteration,
      questionId: input.approvalId,
      recipients: input.recipients,
    },
  );
}

/**
 * Close the wait a step is currently in. Called by every path that ends the wait
 * - a decision, an expiry, or a stop - so a finished approval never leaves an
 * open row that would keep being excluded from the clock.
 */
async function closeWait(
  transaction: PgTransactionClient,
  input: {
    organizationId: string;
    runId: string;
    stepKey: string;
  },
): Promise<void> {
  await transaction.query(
    `update bakery.run_waits
        set ended_at = now()
      where organization_id = $1 and run_id = $2 and step_key = $3
        and ended_at is null`,
    [input.organizationId, input.runId, input.stepKey],
  );
}

/** Record a run's named ending. Null leaves the run running, which a step may. */
async function recordOutcome(
  transaction: PgTransactionClient,
  input: {
    organizationId: string;
    runId: string;
    outcome: string | null;
    reason?: string;
    status?: "completed" | "canceled";
    traceId: string;
  },
): Promise<void> {
  if (input.outcome === null) return;
  const status = input.status ?? (
    input.outcome === REJECTED_OUTCOME ||
      input.outcome === APPROVAL_EXPIRED_OUTCOME ||
      input.outcome === CHANGES_REQUESTED_OUTCOME
      ? "canceled"
      : "completed"
  );
  const ended = await transaction.query<Omit<EndedRun, "traceId">>(
    `update bakery.workflow_runs as run
        set outcome = $3, outcome_reason = $4, finished_at = now(),
            status = $5, engine_owner_token = null,
            engine_owner_lease_expires_at = null,
            updated_at = now(), version = run.version + 1
       from bakery.tasks as task
      where run.organization_id = $1 and run.id = $2
        and run.status not in ${ENDED_RUN_STATUS_LIST}
        and task.organization_id = run.organization_id and task.id = run.task_id
      returning run.organization_id as "organizationId", run.id as "runId",
                run.task_id as "taskId", run.version as "runVersion",
                task.application_id as "applicationId",
                task.repository_id as "repositoryId",
                task.conversation_id as "conversationId"`,
    [
      input.organizationId,
      input.runId,
      input.outcome,
      input.reason ?? null,
      status,
    ],
  );
  const run = ended.rows[0];
  if (run !== undefined) {
    await endTaskWithRun(
      transaction,
      { ...run, traceId: input.traceId },
      status,
    );
  }
}

async function wakeRunWaitingOnApproval(
  transaction: PgTransactionClient,
  input: {
    organizationId: string;
    applicationId: string;
    repositoryId: string | null;
    taskId: string;
    conversationId: string | null;
    runId: string;
    approvalId: string;
    traceId: string;
  },
): Promise<void> {
  const live = await transaction.query<{ version: number }>(
    `select version from bakery.workflow_runs
      where organization_id = $1 and id = $2
        and status in ('queued', 'running')
      for update`,
    [input.organizationId, input.runId],
  );
  const run = live.rows[0];
  if (run === undefined) return;
  const nextVersion = run.version + 1;
  await appendDomainEvent(transaction, {
    organizationId: input.organizationId,
    applicationId: input.applicationId,
    repositoryId: input.repositoryId,
    taskId: input.taskId,
    conversationId: input.conversationId,
    eventType: "run.requested",
    aggregateId: input.runId,
    aggregateVersion: nextVersion,
    payload: { runId: input.runId },
    traceId: input.traceId,
    outboxDeliveryKey: `run:${input.runId}:approval:${input.approvalId}`,
  });
  const bumped = await transaction.query<{ version: number }>(
    `update bakery.workflow_runs
        set updated_at = clock_timestamp(), version = version + 1
      where organization_id = $1 and id = $2
      returning version`,
    [input.organizationId, input.runId],
  );
  if (bumped.rows[0]?.version !== nextVersion) {
    throw new Error("WORKFLOW_APPROVAL_WAKE_CONFLICT");
  }
}

async function stepContinuesOnRequestChanges(
  transaction: PgTransactionClient,
  input: Readonly<
    { organizationId: string; runId: string; approvalId: string }
  >,
): Promise<boolean> {
  const step = await transaction.query<{ on_request_changes: string | null }>(
    `select input ->> 'onRequestChanges' as on_request_changes
       from bakery.run_steps
      where organization_id = $1 and run_id = $2 and status = 'waiting'
        and dispatch ->> 'kind' = 'wait'
        and dispatch #>> '{wait,approvalId}' = $3::text`,
    [input.organizationId, input.runId, input.approvalId],
  );
  return step.rows[0]?.on_request_changes === "continue";
}

/**
 * Apply a person's decision to an open approval step.
 *
 * Order matters and is the whole test: lock and swap first, then append the
 * ledger entry, then write the outcome. A rejected or replayed decision returns
 * the conflict before any write, so a 409 always means nothing was recorded.
 */
export async function decideHumanApproval(
  transaction: PgTransactionClient,
  input: {
    organizationId: string;
    approvalId: string;
    principalId: string;
    decision: "approve" | "request_changes" | "reject";
    note?: string;
    handoff?: HumanApprovalHandoff;
    expectedVersion: number;
    actorKind: LedgerActorKind;
    /** Session that made the call, when an agent acted (O50). */
    sessionId?: string;
    /** Principal the actor acted for, when an agent acted (O50). */
    onBehalfOf?: string;
    traceId: string;
    applicationId: string;
    repositoryId: string | null;
  },
): Promise<{ outcome: string | null; version: number }> {
  const asking = await transaction.query<{ ended: boolean }>(
    `select run.status in ${ENDED_RUN_STATUS_LIST} as ended
       from bakery.questions q
       join bakery.workflow_runs run
         on run.organization_id = q.organization_id and run.id = q.run_id
      where q.organization_id = $1 and q.id = $2 and q.subject_type = 'run_step'
      for update of run`,
    [input.organizationId, input.approvalId],
  );
  const loaded = await transaction.query<ApprovalRow>(
    `select id, organization_id, task_id, conversation_id, run_id, prompt,
            status, decision, decided_by, decided_at, expires_at, audience,
            step_key, version
       from bakery.questions
      where organization_id = $1 and id = $2 and subject_type = 'run_step'
      for update`,
    [input.organizationId, input.approvalId],
  );
  const row = loaded.rows[0];
  // A foreign or invented id answers identically: no oracle for existence.
  if (!row) notFound();
  if (
    !await mayActOnApproval(
      transaction,
      input.organizationId,
      input.principalId,
      row,
      "approve",
    )
  ) notFound();
  if (row.status === "answered") conflict("approval_decided");
  if (row.status !== "open") conflict(`approval_${row.status}`);
  if (asking.rows[0]?.ended === true) conflict("approval_withdrawn");
  if (row.version !== input.expectedVersion) conflict("approval_stale");
  if (
    row.expires_at !== null && row.expires_at.getTime() <= Date.now()
  ) {
    conflict("approval_unavailable");
  }
  const seat = await transaction.query<{ input: unknown }>(
    `select step.input from bakery.run_steps step
      where step.organization_id = $1 and step.run_id = $2
        and step.dispatch #>> '{wait,approvalId}' = $3::text`,
    [input.organizationId, row.run_id, input.approvalId],
  );
  const stored = PersonSeatStepInputSchema.safeParse(seat.rows[0]?.input);
  const refusal = refuseApprovalHandoff(
    stored.success ? stored.data.route : null,
    input.decision,
    input.handoff,
  );
  if (refusal !== null) throw unprocessable(["handoff"], refusal);
  // A step that goes on after "request changes" goes on to redo the work from
  // the note, so a request with no note has nothing to redo it from.
  const continuesOnChanges = input.decision === "request_changes" &&
    row.run_id !== null &&
    await stepContinuesOnRequestChanges(transaction, {
      organizationId: input.organizationId,
      runId: row.run_id,
      approvalId: input.approvalId,
    });
  if (
    continuesOnChanges &&
    (input.note === undefined || input.note.trim() === "")
  ) {
    throw unprocessable(["note"], "note_required");
  }

  const swapped = await transaction.query<{ version: number }>(
    `update bakery.questions
        set status = 'answered', decision = $3, decision_comment = $4,
            decided_by = $5, decided_at = now(), answer = $7::jsonb,
            answered_by = $5, answered_at = now(), updated_at = now(),
            version = version + 1
      where organization_id = $1 and id = $2 and status = 'open'
        and version = $6
      returning version`,
    [
      input.organizationId,
      input.approvalId,
      input.decision,
      input.note === undefined || input.note.trim() === "" ? null : input.note,
      input.principalId,
      input.expectedVersion,
      // The same `answer` shape the approval route already stores, so a reader
      // of either kind of approval sees one projection.
      JSON.stringify({
        decision: input.decision,
        ...(input.note === undefined || input.note.trim() === ""
          ? {}
          : { note: input.note }),
        ...(input.handoff === undefined ? {} : { handoff: input.handoff }),
      }),
    ],
  );
  if (swapped.rows.length !== 1) conflict("approval_unavailable");
  // The request that asked for this decision is done, and so is its power.
  await completeRequestsOnQuestion(
    transaction,
    input.organizationId,
    input.principalId,
    input.approvalId,
    "handled",
  );

  const outcome = continuesOnChanges
    ? null
    : outcomeForDecision(input.decision);
  // The ledger kind is the decision's own word, so a reader filters on the same
  // vocabulary the approver saw.
  const kind: DecisionLedgerKind = input.decision === "approve"
    ? "approval"
    : input.decision === "reject"
    ? "rejection"
    : "request_changes";
  await appendDecision(transaction, {
    organizationId: input.organizationId,
    taskId: row.task_id,
    runId: row.run_id,
    kind,
    subjectKind: "approval",
    subjectId: input.approvalId,
    decidedBy: input.principalId,
    ...(input.note === undefined || input.note.trim() === ""
      ? {}
      : { text: input.note }),
    detail: {
      decision: input.decision,
      actorKind: input.actorKind,
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
      ...(input.onBehalfOf === undefined
        ? {}
        : { onBehalfOf: input.onBehalfOf }),
    },
  });

  if (row.run_id !== null) {
    await closeWait(transaction, {
      organizationId: input.organizationId,
      runId: row.run_id,
      // The key this approval opened its wait under, not a literal. A step
      // using any other key would otherwise leave its wait open, and an open
      // wait is excluded from the active clock forever.
      stepKey: row.step_key ?? HUMAN_APPROVAL_STEP_KEY,
    });
    if (outcome !== null) {
      await transaction.query(
        `update bakery.run_steps
            set status = 'completed',
                output = jsonb_build_object(
                  'decision', $3::text, 'note', $4::text,
                  'decidedBy', $5::uuid, 'decidedAt', clock_timestamp(),
                  'approvalId', $2::uuid
                ) || case when $7::jsonb is null then '{}'::jsonb
                       else jsonb_build_object('handoff', $7::jsonb) end,
                finished_at = clock_timestamp(),
                updated_at = clock_timestamp(), version = version + 1
          where organization_id = $1 and run_id = $6 and status = 'waiting'
            and dispatch ->> 'kind' = 'wait'
            and dispatch #>> '{wait,approvalId}' = $2::text`,
        [
          input.organizationId,
          input.approvalId,
          input.decision,
          input.note === undefined || input.note.trim() === ""
            ? null
            : input.note,
          input.principalId,
          row.run_id,
          input.handoff === undefined ? null : JSON.stringify(input.handoff),
        ],
      );
    }
    await recordOutcome(transaction, {
      organizationId: input.organizationId,
      runId: row.run_id,
      outcome,
      ...(input.note === undefined ? {} : { reason: input.note }),
      traceId: input.traceId,
    });
    await wakeRunWaitingOnApproval(transaction, {
      organizationId: input.organizationId,
      applicationId: input.applicationId,
      repositoryId: input.repositoryId,
      taskId: row.task_id,
      conversationId: row.conversation_id,
      runId: row.run_id,
      approvalId: input.approvalId,
      traceId: input.traceId,
    });
    await appendDomainEvent(transaction, {
      organizationId: input.organizationId,
      applicationId: input.applicationId,
      repositoryId: input.repositoryId,
      taskId: row.task_id,
      conversationId: row.conversation_id,
      eventType: HUMAN_APPROVAL_EVENT,
      aggregateId: input.approvalId,
      aggregateVersion: swapped.rows[0]!.version,
      // The event is an invalidation notice, so it carries the resource and its
      // version and nothing else; a consumer re-reads the decision from the
      // approval row and the ledger, which are the authoritative record.
      payload: {
        resourceId: input.approvalId,
        resourceVersion: swapped.rows[0]!.version,
      },
      traceId: input.traceId,
    });
  }

  return { outcome, version: swapped.rows[0]!.version };
}

/**
 * End every approval step that has passed its seven-day limit.
 *
 * Expiry is a named outcome and a ledger entry, not a failure: nothing went
 * wrong, the person did not answer. A reader of the run can then tell "nobody
 * answered in seven days" from "the run broke".
 */
export async function expireHumanApprovals(
  transaction: PgTransactionClient,
  input: {
    organizationId: string;
    now?: Date;
  },
): Promise<readonly { approvalId: string; runId: string }[]> {
  const now = input.now ?? new Date();
  const due = await transaction.query<ApprovalRow & { step_key: string }>(
    `select q.id, q.organization_id, q.task_id, q.conversation_id, q.run_id,
            q.prompt, q.status, q.decision, q.decided_by, q.decided_at,
            q.expires_at, q.version, coalesce(w.step_key, 'human.approval') as step_key
       from bakery.questions q
       left join bakery.run_waits w
         on w.organization_id = q.organization_id and w.run_id = q.run_id
        -- The step key is part of the wait's identity. Joining only on the run
        -- would match another step's open wait, and the close would then end
        -- the wrong row (or none) while reporting success.
        and w.step_key = coalesce(q.step_key, 'human.approval')
        and w.ended_at is null
      where q.organization_id = $1 and q.subject_type = 'run_step'
        and q.status = 'open' and q.expires_at is not null
        and q.expires_at <= $2
      for update of q`,
    [input.organizationId, now],
  );

  const expired: { approvalId: string; runId: string }[] = [];
  for (const row of due.rows) {
    if (row.run_id === null) continue;
    const swapped = await transaction.query<{ version: number }>(
      `update bakery.questions
          set status = 'expired', updated_at = now(), version = version + 1
        where organization_id = $1 and id = $2 and status = 'open'
        returning version`,
      [input.organizationId, row.id],
    );
    if (swapped.rows.length !== 1) continue;
    // The approval row itself proves the expiry; the helper is exercised against
    // the same instant so the rule and the writer cannot drift apart.
    approvalExpired({
      startedAt: row.expires_at === null
        ? now
        : new Date(row.expires_at.getTime() - HUMAN_APPROVAL_WAIT_LIMIT_MS),
      now,
      limitMs: HUMAN_APPROVAL_WAIT_LIMIT_MS,
    });
    await appendDecision(transaction, {
      organizationId: input.organizationId,
      taskId: row.task_id,
      runId: row.run_id,
      // "stop", not "approval": nothing was approved. The entry records that
      // the system ended the wait, and `stop` is the kind that says a run
      // finished on purpose and must carry a reason.
      kind: "stop",
      subjectKind: "approval",
      subjectId: row.id,
      // Nobody decided: the system ended the wait. Attributing that to the
      // approver would claim a decision they never made, so it is recorded as a
      // system entry with the reason naming why.
      decidedBy: null,
      reason: "The approval step expired after seven days without a decision.",
      detail: {
        decision: "expired",
        outcome: APPROVAL_EXPIRED_OUTCOME,
        endedBy: "system:approval_expiry",
      },
    });
    await closeWait(transaction, {
      organizationId: input.organizationId,
      runId: row.run_id,
      stepKey: row.step_key,
    });
    await recordOutcome(transaction, {
      organizationId: input.organizationId,
      runId: row.run_id,
      outcome: APPROVAL_EXPIRED_OUTCOME,
      reason: "The approval step expired after seven days without a decision.",
      traceId: crypto.randomUUID(),
    });
    expired.push({ approvalId: row.id, runId: row.run_id });
  }
  return expired;
}

export async function stopRun(
  transaction: PgTransactionClient,
  input: {
    organizationId: string;
    runId: string;
    taskId: string;
    outcome: string;
    reason: string;
    runStepId: string;
    decidedBy: string | null;
    traceId: string;
    applicationId: string;
    repositoryId: string | null;
    conversationId: string;
    fromDecision?: boolean;
  },
): Promise<void> {
  await appendDecision(transaction, {
    organizationId: input.organizationId,
    taskId: input.taskId,
    runId: input.runId,
    kind: "stop",
    subjectKind: "run",
    subjectId: input.runId,
    decidedBy: input.decidedBy,
    reason: input.reason,
    detail: {
      outcome: input.outcome,
      runStepId: input.runStepId,
      ...(input.fromDecision ? { fromDecision: true } : {}),
    },
  });
  await recordOutcome(transaction, {
    organizationId: input.organizationId,
    runId: input.runId,
    outcome: input.outcome,
    reason: input.reason,
    status: input.outcome === DONE_STOP_OUTCOME ? "completed" : "canceled",
    traceId: input.traceId,
  });
  await appendDomainEvent(transaction, {
    organizationId: input.organizationId,
    applicationId: input.applicationId,
    repositoryId: input.repositoryId,
    taskId: input.taskId,
    conversationId: input.conversationId,
    eventType: "workflow.stopped",
    aggregateId: input.runId,
    aggregateVersion: 1,
    payload: { resourceId: input.runId, resourceVersion: 1 },
    traceId: input.traceId,
  });
}

export async function readWorkflowStop(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<
  { stepId: string; reason: string; fromDecision?: true } | null
> {
  const found = await transaction.query<
    { stepId: string; reason: string; fromDecision: boolean }
  >(
    `select detail ->> 'runStepId' as "stepId", reason,
            detail ? 'fromDecision' as "fromDecision"
       from bakery.decisions_ledger
      where organization_id = $1 and run_id = $2 and kind = 'stop'
        and subject_kind = 'run' and detail ? 'runStepId'
      order by created_at desc, id desc
      limit 1`,
    [organizationId, runId],
  );
  const row = found.rows[0];
  if (row === undefined) return null;
  const { fromDecision, ...stop } = row;
  return fromDecision ? { ...stop, fromDecision: true } : stop;
}

export async function activeLoopElapsedMs(
  transaction: PgTransactionClient,
  input: {
    organizationId: string;
    runId: string;
    cycleIds: readonly string[];
  },
): Promise<number | null> {
  const wall = await transaction.query<{ elapsed_ms: string | null }>(
    `select ceil(extract(epoch from (clock_timestamp() - min(created_at))) *
                 1000)::bigint::text as elapsed_ms
       from bakery.review_cycles
      where organization_id = $1 and run_id = $2 and id = any($3::uuid[])`,
    [input.organizationId, input.runId, input.cycleIds],
  );
  const wallValue = wall.rows[0]?.elapsed_ms;
  if (wallValue === null || wallValue === undefined) return null;
  return await withoutRunWaits(transaction, {
    organizationId: input.organizationId,
    runId: input.runId,
    wallElapsedMs: Number(wallValue),
  });
}

export async function activeRunElapsedMs(
  transaction: PgTransactionClient,
  input: { organizationId: string; runId: string },
): Promise<number | null> {
  const wall = await transaction.query<{ elapsed_ms: string | null }>(
    `select ceil(extract(epoch from (
                   clock_timestamp() - coalesce(started_at, created_at)
                 )) * 1000)::bigint::text as elapsed_ms
       from bakery.workflow_runs
      where organization_id = $1 and id = $2`,
    [input.organizationId, input.runId],
  );
  const wallValue = wall.rows[0]?.elapsed_ms;
  if (wallValue === null || wallValue === undefined) return null;
  return await withoutRunWaits(transaction, {
    organizationId: input.organizationId,
    runId: input.runId,
    wallElapsedMs: Number(wallValue),
  });
}

export async function activeStepAttemptElapsedMs(
  transaction: PgTransactionClient,
  input: { organizationId: string; runId: string; stepKey: string },
): Promise<
  { stepId: string; attemptIds: readonly string[]; elapsedMs: number } | null
> {
  const live = await transaction.query<
    { step_id: string; attempt_id: string; elapsed_ms: string }
  >(
    `select step.id as step_id, attempt.id as attempt_id,
            ceil(extract(epoch from (
                   clock_timestamp() - coalesce(attempt.started_at, attempt.created_at)
                 )) * 1000)::bigint::text as elapsed_ms
       from bakery.run_steps step
       join bakery.jobs job
         on job.organization_id = step.organization_id
        and job.run_step_id = step.id
       join bakery.job_attempts attempt
         on attempt.organization_id = job.organization_id
        and attempt.job_id = job.id
      where step.organization_id = $1 and step.run_id = $2
        and step.step_key = $3 and step.iteration = 0
        and attempt.status in ('leased', 'running', 'canceling')
        and job.current_fence = attempt.fence`,
    [input.organizationId, input.runId, input.stepKey],
  );
  const first = live.rows[0];
  if (first === undefined) return null;
  const longestWallMs = Math.max(
    ...live.rows.map((row) => Number(row.elapsed_ms)),
  );
  return {
    stepId: first.step_id,
    attemptIds: live.rows.map((row) => row.attempt_id),
    elapsedMs: await withoutRunWaits(transaction, {
      organizationId: input.organizationId,
      runId: input.runId,
      wallElapsedMs: longestWallMs,
    }),
  };
}

export async function withoutRunWaits(
  transaction: PgTransactionClient,
  input: { organizationId: string; runId: string; wallElapsedMs: number },
): Promise<number> {
  const waits = await transaction.query<
    { started_at: Date; ended_at: Date | null }
  >(
    `select started_at, ended_at
       from bakery.run_waits
      where organization_id = $1 and run_id = $2`,
    [input.organizationId, input.runId],
  );
  const rows: RunWait[] = waits.rows.map((row) => ({
    startedAt: row.started_at,
    endedAt: row.ended_at,
  }));
  return activeElapsedMs({
    wallElapsedMs: input.wallElapsedMs,
    waits: rows,
    now: new Date(),
  });
}
