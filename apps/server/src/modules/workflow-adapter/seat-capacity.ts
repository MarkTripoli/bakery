import {
  buildWorkflowPlan,
  compileWorkflowDocumentDetailed,
  parseStepKey,
  routeSeatCapacities,
} from "@bakery/contracts/workflow-compiler";
import type { WorkflowSemanticDocument } from "@bakery/contracts/workflow-compiler";
import { defaultWorkflowCompilerCatalog } from "@bakery/contracts/workflow-compiler/default-catalog";
import type { PgTransactionClient } from "../../platform/database.ts";
import { requestRunStart } from "../work/run-start.ts";
import { loadCalledWorkflows } from "../workflows/called-workflows.ts";

export type SeatPlace = Readonly<{
  stepKey: string;
  seat: string;
  capacity: number;
}>;

export type SeatWait = Readonly<
  { seat: string; capacity: number; inUse: number }
>;

const LIVE_STEP_STATUSES = ["pending", "running", "waiting"] as const;
const ENDED_RUN_STATUSES = [
  "completed",
  "failed",
  "canceled",
  "blocked",
  "needs_human",
] as const;
const IN_LINE_STATUSES = ["queued", "running", "waiting_capacity"] as const;

const REGEX_META = /[.*+?^${}()|[\]\\]/g;

export function seatKeyPattern(stepKey: string): string {
  const escaped = stepKey.replace(REGEX_META, (char) => `\\${char}`);
  return `^${escaped.replace(/@[0-9]+/g, "@[0-9]+")}$`;
}

export function seatCapacityOf(
  runSnapshot: unknown,
  stepKey: string,
): SeatPlace | undefined {
  const document = (runSnapshot as {
    runtime?: { document?: unknown };
  } | null)?.runtime?.document;
  if (typeof document !== "object" || document === null) return undefined;
  const { qualifiedId } = parseStepKey(stepKey);
  const capacity = routeSeatCapacities(document as WorkflowSemanticDocument)
    .get(qualifiedId);
  return capacity === undefined
    ? undefined
    : { stepKey, seat: stepKey.split(".").at(-1)!, capacity };
}

async function otherActiveDocument(
  transaction: PgTransactionClient,
  input: Readonly<
    { organizationId: string; workflowId: string; workflowVersionId: string }
  >,
): Promise<WorkflowSemanticDocument | undefined> {
  const found = await transaction.query<{ spec: unknown }>(
    `select version.normalized_spec as spec
       from bakery.workflow_definitions definition
       join bakery.workflow_versions version
         on version.organization_id = definition.organization_id
        and version.id = definition.active_version_id
      where definition.organization_id = $1 and definition.id = $2
        and definition.active_version_id <> $3`,
    [input.organizationId, input.workflowId, input.workflowVersionId],
  );
  const row = found.rows[0];
  if (!row) return undefined;
  const { result } = await compileWorkflowDocumentDetailed(row.spec, {
    catalog: defaultWorkflowCompilerCatalog(),
    workflows: await loadCalledWorkflows(
      transaction,
      input.organizationId,
      row.spec,
    ),
  });
  return result.ok ? result.document : undefined;
}

async function seatInForce(
  transaction: PgTransactionClient,
  run: Readonly<
    { organizationId: string; workflowId: string; workflowVersionId: string }
  >,
  own: SeatPlace,
): Promise<SeatPlace | undefined> {
  const active = await otherActiveDocument(transaction, run);
  if (!active) return own;
  const { qualifiedId } = parseStepKey(own.stepKey);
  const stillHasSeat = buildWorkflowPlan(active).steps.some((step) =>
    step.qualifiedId === qualifiedId
  );
  if (!stillHasSeat) return own;
  const capacity = routeSeatCapacities(active).get(qualifiedId);
  if (capacity === undefined) return undefined;
  return capacity > own.capacity ? { ...own, capacity } : own;
}

async function workflowIdOf(
  transaction: PgTransactionClient,
  organizationId: string,
  workflowVersionId: string,
): Promise<string> {
  const found = await transaction.query<{ workflowId: string }>(
    `select workflow_id as "workflowId" from bakery.workflow_versions
      where organization_id = $1 and id = $2`,
    [organizationId, workflowVersionId],
  );
  const row = found.rows[0];
  if (!row) throw new Error("SEAT_CAPACITY_WORKFLOW_MISSING");
  return row.workflowId;
}

export async function countLiveSeatVisits(
  transaction: PgTransactionClient,
  input: Readonly<
    { organizationId: string; workflowId: string; stepKey: string }
  >,
): Promise<number> {
  const counted = await transaction.query<{ live: number }>(
    `select count(*)::integer as live
       from bakery.run_steps step
       join bakery.workflow_runs run
         on run.organization_id = step.organization_id and run.id = step.run_id
       join bakery.workflow_versions version
         on version.organization_id = run.organization_id
        and version.id = run.workflow_version_id
      where step.organization_id = $1 and version.workflow_id = $2
        and step.step_key ~ $3
        and step.status = any($4::text[])
        and run.status <> all($5::text[])`,
    [
      input.organizationId,
      input.workflowId,
      seatKeyPattern(input.stepKey),
      [...LIVE_STEP_STATUSES],
      [...ENDED_RUN_STATUSES],
    ],
  );
  return counted.rows[0]?.live ?? 0;
}

async function countAheadInLine(
  transaction: PgTransactionClient,
  input: Readonly<{
    organizationId: string;
    workflowId: string;
    stepKey: string;
    runId: string;
    turn: string | null;
  }>,
): Promise<number> {
  const counted = await transaction.query<{ ahead: number }>(
    `select count(*)::integer as ahead
       from bakery.workflow_runs run
       join bakery.workflow_versions version
         on version.organization_id = run.organization_id
        and version.id = run.workflow_version_id
      where run.organization_id = $1 and version.workflow_id = $2
        and run.seat_turn is not null
        and run.seat_wait ->> 'stepKey' ~ $3
        and run.status = any($4::text[])
        and run.id <> $5
        and ($6::bigint is null or run.seat_turn < $6::bigint)
        and (run.status = 'waiting_capacity' or not exists (
              select 1 from bakery.run_steps step
               where step.organization_id = run.organization_id
                 and step.run_id = run.id
                 and step.status = any($7::text[])))`,
    [
      input.organizationId,
      input.workflowId,
      seatKeyPattern(input.stepKey),
      [...IN_LINE_STATUSES],
      input.runId,
      input.turn,
      [...LIVE_STEP_STATUSES],
    ],
  );
  return counted.rows[0]?.ahead ?? 0;
}

async function turnAt(
  transaction: PgTransactionClient,
  input: Readonly<{ organizationId: string; runId: string; stepKey: string }>,
): Promise<string | null> {
  const found = await transaction.query<{ turn: string }>(
    `select seat_turn::text as turn from bakery.workflow_runs
      where organization_id = $1 and id = $2
        and seat_turn is not null and seat_wait ->> 'stepKey' ~ $3`,
    [input.organizationId, input.runId, seatKeyPattern(input.stepKey)],
  );
  return found.rows[0]?.turn ?? null;
}

async function countPlacesSpokenFor(
  transaction: PgTransactionClient,
  input: Readonly<{
    organizationId: string;
    workflowId: string;
    stepKey: string;
    runId: string;
  }>,
): Promise<number> {
  const live = await countLiveSeatVisits(transaction, input);
  const ahead = await countAheadInLine(transaction, {
    ...input,
    turn: await turnAt(transaction, input),
  });
  return live + ahead;
}

async function leaveSeatLine(
  transaction: PgTransactionClient,
  run: Readonly<{ organizationId: string; runId: string }>,
): Promise<void> {
  await transaction.query(
    `update bakery.workflow_runs
        set seat_wait = null, seat_turn = null
      where organization_id = $1 and id = $2 and seat_turn is not null`,
    [run.organizationId, run.runId],
  );
}

async function lockSeat(
  transaction: PgTransactionClient,
  organizationId: string,
  workflowId: string,
  stepKey: string,
): Promise<void> {
  await transaction.query(
    `select pg_advisory_xact_lock(
       hashtextextended($1::text || ':' || $2::text || ':' || $3::text, 0))`,
    [organizationId, workflowId, seatKeyPattern(stepKey)],
  );
}

export type SeatAdmission<Planned> = Readonly<{
  admitted: readonly Planned[];
  waiting?: SeatPlace;
}>;

export async function admitSeatVisits<Planned extends { key: string }>(
  transaction: PgTransactionClient,
  run: Readonly<{
    organizationId: string;
    runId: string;
    workflowVersionId: string;
    runSnapshot: unknown;
  }>,
  planned: readonly Planned[],
): Promise<SeatAdmission<Planned>> {
  const limited = planned.map((step) => ({
    step,
    place: seatCapacityOf(run.runSnapshot, step.key),
  }));
  if (limited.every(({ place }) => place === undefined)) {
    return { admitted: planned };
  }
  const workflowId = await workflowIdOf(
    transaction,
    run.organizationId,
    run.workflowVersionId,
  );
  const admitted: Planned[] = [];
  const blocked: SeatPlace[] = [];
  const reserved = new Map<string, number>();
  for (const { step, place } of limited) {
    if (place === undefined) {
      admitted.push(step);
      continue;
    }
    await lockSeat(transaction, run.organizationId, workflowId, place.stepKey);
    const own = await transaction.query(
      `select 1 from bakery.run_steps
        where organization_id = $1 and run_id = $2 and step_key = $3`,
      [run.organizationId, run.runId, place.stepKey],
    );
    if (own.rows.length > 0) {
      admitted.push(step);
      continue;
    }
    const inForce = await seatInForce(
      transaction,
      { ...run, workflowId },
      place,
    );
    const seat = seatKeyPattern(place.stepKey);
    const alongside = reserved.get(seat) ?? 0;
    if (
      inForce !== undefined &&
      await countPlacesSpokenFor(transaction, {
              organizationId: run.organizationId,
              workflowId,
              stepKey: place.stepKey,
              runId: run.runId,
            }) + alongside >= inForce.capacity
    ) {
      blocked.push(inForce);
      continue;
    }
    reserved.set(seat, alongside + 1);
    admitted.push(step);
  }
  const waiting = await placeHoldingTurn(transaction, run, blocked);
  if (waiting === undefined) {
    await leaveSeatLine(transaction, run);
    return { admitted };
  }
  if (admitted.length > 0) await standInLine(transaction, run, waiting);
  return { admitted, waiting };
}

async function placeHoldingTurn(
  transaction: PgTransactionClient,
  run: Readonly<{ organizationId: string; runId: string }>,
  blocked: readonly SeatPlace[],
): Promise<SeatPlace | undefined> {
  for (const place of blocked) {
    const turn = await turnAt(transaction, {
      organizationId: run.organizationId,
      runId: run.runId,
      stepKey: place.stepKey,
    });
    if (turn !== null) return place;
  }
  return blocked[0];
}

const TAKE_TURN_SQL = `seat_wait = $3::jsonb,
            seat_turn = case
              when seat_turn is not null and seat_wait ->> 'stepKey' ~ $4
                then seat_turn
              else nextval('bakery.run_seat_turn')
            end`;

function takeTurnParams(
  run: Readonly<{ organizationId: string; runId: string }>,
  place: SeatPlace,
): unknown[] {
  return [
    run.organizationId,
    run.runId,
    JSON.stringify({
      stepKey: place.stepKey,
      seat: place.seat,
      capacity: place.capacity,
    }),
    seatKeyPattern(place.stepKey),
  ];
}

async function standInLine(
  transaction: PgTransactionClient,
  run: Readonly<{ organizationId: string; runId: string }>,
  place: SeatPlace,
): Promise<void> {
  await transaction.query(
    `update bakery.workflow_runs
        set ${TAKE_TURN_SQL}
      where organization_id = $1 and id = $2`,
    takeTurnParams(run, place),
  );
}

export async function readSeatWait(
  transaction: PgTransactionClient,
  input: Readonly<{ organizationId: string; runId: string }>,
): Promise<SeatWait | null> {
  const found = await transaction.query<
    {
      workflowId: string;
      workflowVersionId: string;
      seatWait: SeatPlace | null;
    }
  >(
    `select version.workflow_id as "workflowId",
            run.workflow_version_id as "workflowVersionId",
            run.seat_wait as "seatWait"
       from bakery.workflow_runs run
       join bakery.workflow_versions version
         on version.organization_id = run.organization_id
        and version.id = run.workflow_version_id
      where run.organization_id = $1 and run.id = $2`,
    [input.organizationId, input.runId],
  );
  const row = found.rows[0];
  if (!row?.seatWait) return null;
  const inForce = await seatInForce(
    transaction,
    { ...row, organizationId: input.organizationId },
    row.seatWait,
  );
  if (!inForce) return null;
  const spokenFor = await countPlacesSpokenFor(transaction, {
    organizationId: input.organizationId,
    workflowId: row.workflowId,
    stepKey: row.seatWait.stepKey,
    runId: input.runId,
  });
  return {
    seat: inForce.seat,
    capacity: inForce.capacity,
    inUse: Math.min(spokenFor, inForce.capacity),
  };
}

export async function parkRunForSeat(
  transaction: PgTransactionClient,
  run: Readonly<{ organizationId: string; runId: string }>,
  place: SeatPlace,
): Promise<number | undefined> {
  const parked = await transaction.query<{ version: number }>(
    `update bakery.workflow_runs
        set status = 'waiting_capacity', ${TAKE_TURN_SQL},
            updated_at = clock_timestamp(), version = version + 1
      where organization_id = $1 and id = $2
        and status in ('queued', 'running')
      returning version`,
    takeTurnParams(run, place),
  );
  return parked.rows[0]?.version;
}

type Waiter = Readonly<{
  runId: string;
  taskId: string;
  applicationId: string | null;
  repositoryId: string | null;
  conversationId: string | null;
  traceId: string;
  seat: SeatPlace;
}>;

export async function listSeatWaitingWorkflows(
  database: PgTransactionClient,
): Promise<readonly Readonly<{ organizationId: string; runId: string }>[]> {
  const found = await database.query<
    { organizationId: string; runId: string }
  >(
    `select distinct on (run.organization_id, version.workflow_id)
            run.organization_id as "organizationId", run.id as "runId"
       from bakery.workflow_runs run
       join bakery.workflow_versions version
         on version.organization_id = run.organization_id
        and version.id = run.workflow_version_id
      where run.status = 'waiting_capacity' and run.seat_turn is not null
      order by run.organization_id, version.workflow_id, run.seat_turn`,
  );
  return found.rows;
}

export async function wakeSeatWaiters(
  transaction: PgTransactionClient,
  input: Readonly<{ organizationId: string; runId: string }>,
): Promise<number> {
  const waiting = await transaction.query<
    {
      workflowId: string;
      workflowVersionId: string;
      runId: string;
      taskId: string;
      applicationId: string | null;
      repositoryId: string | null;
      conversationId: string | null;
      traceId: string | null;
      seatWait: SeatPlace;
    }
  >(
    `select version.workflow_id as "workflowId", run.id as "runId",
            run.workflow_version_id as "workflowVersionId",
            run.task_id as "taskId",
            task.application_id as "applicationId",
            task.repository_id as "repositoryId",
            task.conversation_id as "conversationId",
            original_request.trace_id as "traceId",
            run.seat_wait as "seatWait"
       from bakery.workflow_runs run
       join bakery.workflow_versions version
         on version.organization_id = run.organization_id
        and version.id = run.workflow_version_id
       join bakery.tasks task
         on task.organization_id = run.organization_id and task.id = run.task_id
       left join lateral (
         select event.trace_id
           from bakery.domain_events event
          where event.organization_id = run.organization_id
            and event.aggregate_id = run.id
            and event.event_type = 'run.requested'
          order by event.organization_sequence asc
          limit 1
       ) original_request on true
      where run.organization_id = $1
        and version.workflow_id = (
          select own_version.workflow_id
            from bakery.workflow_runs own_run
            join bakery.workflow_versions own_version
              on own_version.organization_id = own_run.organization_id
             and own_version.id = own_run.workflow_version_id
           where own_run.organization_id = $1 and own_run.id = $2)
        and run.status = 'waiting_capacity' and run.seat_turn is not null
        and (run.engine_owner_token is null
             or run.engine_owner_lease_expires_at <= clock_timestamp())
      order by run.seat_turn asc
        for update of run skip locked`,
    [input.organizationId, input.runId],
  );
  let woken = 0;
  for (const row of waiting.rows) {
    if (row.traceId === null) continue;
    await lockSeat(
      transaction,
      input.organizationId,
      row.workflowId,
      row.seatWait.stepKey,
    );
    const inForce = await seatInForce(
      transaction,
      { ...row, organizationId: input.organizationId },
      row.seatWait,
    );
    if (
      inForce !== undefined &&
      await countPlacesSpokenFor(transaction, {
          organizationId: input.organizationId,
          workflowId: row.workflowId,
          stepKey: row.seatWait.stepKey,
          runId: row.runId,
        }) >= inForce.capacity
    ) continue;
    await wakeRun(transaction, input.organizationId, {
      runId: row.runId,
      taskId: row.taskId,
      applicationId: row.applicationId,
      repositoryId: row.repositoryId,
      conversationId: row.conversationId,
      traceId: row.traceId,
      seat: row.seatWait,
    });
    woken += 1;
  }
  return woken;
}

async function wakeRun(
  transaction: PgTransactionClient,
  organizationId: string,
  waiter: Waiter,
): Promise<void> {
  const woken = await transaction.query<{ version: number }>(
    `update bakery.workflow_runs
        set status = 'queued',
            updated_at = clock_timestamp(), version = version + 1
      where organization_id = $1 and id = $2
        and status = 'waiting_capacity'
      returning version`,
    [organizationId, waiter.runId],
  );
  const version = woken.rows[0]?.version;
  if (version === undefined) return;
  await requestRunStart(transaction, {
    organizationId,
    applicationId: waiter.applicationId,
    repositoryId: waiter.repositoryId,
    taskId: waiter.taskId,
    conversationId: waiter.conversationId,
    runId: waiter.runId,
    runVersion: version,
    traceId: waiter.traceId,
  });
}
