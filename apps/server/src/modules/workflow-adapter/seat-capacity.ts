import {
  buildWorkflowPlan,
  compileWorkflowDocumentDetailed,
  parseStepKey,
  routeSeatCapacities,
  routeTeamLimits,
} from "@bakery/contracts/workflow-compiler";
import type {
  WorkflowCounterKey,
  WorkflowSemanticDocument,
} from "@bakery/contracts/workflow-compiler";
import { defaultWorkflowCompilerCatalog } from "@bakery/contracts/workflow-compiler/default-catalog";
import type { PgTransactionClient } from "../../platform/database.ts";
import { requestRunStart } from "../work/run-start.ts";
import { loadCalledWorkflows } from "../workflows/called-workflows.ts";
import { readCounter } from "./counter-sources.ts";

export type LimitKind = "seat" | "runs" | "sessions" | "counter";

export type TeamLimit = Readonly<{
  stepKey: string;
  team: string;
  seat: string;
  limit: LimitKind;
  counter?: WorkflowCounterKey;
  counterSeats?: string[];
  capacity: number;
}>;

export type SeatWait = Readonly<
  Omit<TeamLimit, "stepKey"> & { inUse: number }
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

const NO_RUN_ID = "00000000-0000-0000-0000-000000000000";

const REGEX_META = /[.*+?^${}()|[\]\\]/g;

export function seatKeyPattern(stepKey: string): string {
  return `^${keySource(stepKey)}$`;
}

function keySource(stepKey: string): string {
  const escaped = stepKey.replace(REGEX_META, (char) => `\\${char}`);
  return escaped.replace(/@[0-9]+/g, "@[0-9]+");
}

function teamPrefix(stepKey: string): string {
  return stepKey.slice(0, stepKey.lastIndexOf("."));
}

export function teamKeyPattern(stepKey: string): string {
  return seatsPattern(stepKey, "[a-z][a-z0-9_]*");
}

function seatsPattern(stepKey: string, seats: string): string {
  return `^${keySource(teamPrefix(stepKey))}\\.${seats}$`;
}

export function teamLimitsOf(
  runSnapshot: unknown,
  stepKey: string,
): readonly TeamLimit[] {
  const document = (runSnapshot as {
    runtime?: { document?: unknown };
  } | null)?.runtime?.document;
  if (typeof document !== "object" || document === null) return [];
  return limitsIn(document as WorkflowSemanticDocument, stepKey);
}

function limitsIn(
  semantic: WorkflowSemanticDocument,
  stepKey: string,
): readonly TeamLimit[] {
  const { qualifiedId } = parseStepKey(stepKey);
  const cut = qualifiedId.lastIndexOf(".");
  if (cut < 0) return [];
  const team = qualifiedId.slice(0, cut);
  const seat = qualifiedId.slice(cut + 1);
  const base = { stepKey, team: team.split(".").at(-1)!, seat };
  const found: TeamLimit[] = [];
  const places = routeSeatCapacities(semantic).get(qualifiedId);
  if (places !== undefined) {
    found.push({ ...base, limit: "seat", capacity: places });
  }
  const limits = routeTeamLimits(semantic).get(team);
  if (limits?.maxSessions !== undefined) {
    found.push({ ...base, limit: "sessions", capacity: limits.maxSessions });
  }
  if (limits?.maxActiveItems !== undefined) {
    found.push({ ...base, limit: "runs", capacity: limits.maxActiveItems });
  }
  for (const counted of limits?.counterLimits ?? []) {
    if (!counted.seats.includes(seat)) continue;
    found.push({
      ...base,
      limit: "counter",
      counter: counted.counter,
      counterSeats: [...counted.seats],
      capacity: counted.max,
    });
  }
  return found;
}

type TeamRun = Readonly<{
  organizationId: string;
  runId: string;
  workflowId: string;
  workflowVersionId: string;
}>;

async function otherActiveDocument(
  transaction: PgTransactionClient,
  run: TeamRun,
): Promise<WorkflowSemanticDocument | undefined> {
  const found = await transaction.query<{ spec: unknown }>(
    `select version.normalized_spec as spec
       from bakery.workflow_definitions definition
       join bakery.workflow_versions version
         on version.organization_id = definition.organization_id
        and version.id = definition.active_version_id
      where definition.organization_id = $1 and definition.id = $2
        and definition.active_version_id <> $3`,
    [run.organizationId, run.workflowId, run.workflowVersionId],
  );
  const row = found.rows[0];
  if (!row) return undefined;
  const { result } = await compileWorkflowDocumentDetailed(row.spec, {
    catalog: defaultWorkflowCompilerCatalog(),
    workflows: await loadCalledWorkflows(
      transaction,
      run.organizationId,
      row.spec,
    ),
  });
  return result.ok ? result.document : undefined;
}

async function limitsInForce(
  transaction: PgTransactionClient,
  run: TeamRun,
  own: readonly TeamLimit[],
): Promise<readonly TeamLimit[]> {
  if (own.length === 0) return own;
  const active = await otherActiveDocument(transaction, run);
  if (!active) return own;
  const stepIds = new Set(
    buildWorkflowPlan(active).steps.map((step) => step.qualifiedId),
  );
  return own.flatMap((limit) => {
    if (!stepIds.has(parseStepKey(limit.stepKey).qualifiedId)) return [limit];
    const now = limitsIn(active, limit.stepKey).find((candidate) =>
      candidate.limit === limit.limit && candidate.counter === limit.counter
    );
    if (!now) return [];
    return [{ ...limit, capacity: Math.max(limit.capacity, now.capacity) }];
  });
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

async function countAcrossRuns(
  transaction: PgTransactionClient,
  run: TeamRun,
  what: "visits" | "runs",
  pattern: string,
): Promise<number> {
  const visits = what === "visits";
  const counted = await transaction.query<{ total: number }>(
    `select count(${visits ? "*" : "distinct run.id"})::integer as total
       from bakery.run_steps step
       join bakery.workflow_runs run
         on run.organization_id = step.organization_id and run.id = step.run_id
       join bakery.workflow_versions version
         on version.organization_id = run.organization_id
        and version.id = run.workflow_version_id
      where step.organization_id = $1 and version.workflow_id = $2
        and step.step_key ~ $3
        and run.status <> all($4::text[])
        ${visits ? "and step.status = any($5::text[])" : ""}`,
    [
      run.organizationId,
      run.workflowId,
      pattern,
      [...ENDED_RUN_STATUSES],
      ...(visits ? [[...LIVE_STEP_STATUSES]] : []),
    ],
  );
  return counted.rows[0]?.total ?? 0;
}

function limitScope(limit: TeamLimit): string {
  return limit.limit === "seat"
    ? seatKeyPattern(limit.stepKey)
    : teamKeyPattern(limit.stepKey);
}

async function countAheadInLine(
  transaction: PgTransactionClient,
  run: TeamRun,
  limit: TeamLimit,
  turn: string | null,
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
        and run.seat_wait ->> 'limit' = $4
        and run.seat_wait ->> 'counter' is not distinct from $5::text
        and run.status = any($6::text[])
        and run.id <> $7
        and ($8::bigint is null or run.seat_turn < $8::bigint)
        and (run.status = 'waiting_capacity' or not exists (
              select 1 from bakery.run_steps step
               where step.organization_id = run.organization_id
                 and step.run_id = run.id
                 and step.status = any($9::text[])))`,
    [
      run.organizationId,
      run.workflowId,
      limitScope(limit),
      limit.limit,
      limit.counter ?? null,
      [...IN_LINE_STATUSES],
      run.runId,
      turn,
      [...LIVE_STEP_STATUSES],
    ],
  );
  return counted.rows[0]?.ahead ?? 0;
}

async function turnAt(
  transaction: PgTransactionClient,
  run: TeamRun,
  stepKey: string,
): Promise<string | null> {
  const found = await transaction.query<{ turn: string }>(
    `select seat_turn::text as turn from bakery.workflow_runs
      where organization_id = $1 and id = $2
        and seat_turn is not null and seat_wait ->> 'stepKey' ~ $3`,
    [run.organizationId, run.runId, seatKeyPattern(stepKey)],
  );
  return found.rows[0]?.turn ?? null;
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

async function measureLimit(
  transaction: PgTransactionClient,
  run: TeamRun,
  limit: TeamLimit,
): Promise<number> {
  switch (limit.limit) {
    case "seat":
      return await countAcrossRuns(
        transaction,
        run,
        "visits",
        seatKeyPattern(limit.stepKey),
      );
    case "sessions":
      return await countAcrossRuns(
        transaction,
        run,
        "visits",
        teamKeyPattern(limit.stepKey),
      );
    case "runs":
      return await countAcrossRuns(
        transaction,
        run,
        "runs",
        teamKeyPattern(limit.stepKey),
      );
    case "counter":
      return await readTeamCounter(transaction, limit, run);
  }
}

function readTeamCounter(
  transaction: PgTransactionClient,
  limit: TeamLimit,
  run: TeamRun,
): Promise<number> {
  return readCounter(transaction, limit.counter!, {
    ...run,
    limitedSteps: seatsPattern(
      limit.stepKey,
      `(${limit.counterSeats!.join("|")})`,
    ),
  });
}

function reservationKey(limit: TeamLimit): string {
  return `${limit.limit}:${limit.counter ?? ""}:${limitScope(limit)}`;
}

function reserve(
  reserved: Map<string, number>,
  limits: readonly TeamLimit[],
): void {
  for (const limit of limits) {
    const key = reservationKey(limit);
    reserved.set(key, (reserved.get(key) ?? 0) + 1);
  }
}

function countsEveryVisit(limit: TeamLimit): boolean {
  return limit.limit === "seat" || limit.limit === "sessions";
}

async function holdsPlaceInTeam(
  transaction: PgTransactionClient,
  run: TeamRun,
  stepKey: string,
): Promise<boolean> {
  const found = await transaction.query(
    `select 1 from bakery.run_steps
      where organization_id = $1 and run_id = $2 and step_key ~ $3 limit 1`,
    [run.organizationId, run.runId, teamKeyPattern(stepKey)],
  );
  return found.rows.length > 0;
}

async function limitsToTake(
  transaction: PgTransactionClient,
  run: TeamRun,
  limits: readonly TeamLimit[],
): Promise<readonly TeamLimit[]> {
  const places = limits.find((limit) => limit.limit === "runs");
  if (
    places === undefined ||
    !await holdsPlaceInTeam(transaction, run, places.stepKey)
  ) return limits;
  return limits.filter((limit) => limit !== places);
}

async function isAlreadyCounted(
  transaction: PgTransactionClient,
  run: TeamRun,
  limit: TeamLimit,
  countedForOthers: number,
): Promise<boolean> {
  if (limit.limit !== "counter") return false;
  const countedForAll = await readTeamCounter(transaction, limit, {
    ...run,
    runId: NO_RUN_ID,
  });
  return countedForAll > countedForOthers;
}

async function placesTaken(
  transaction: PgTransactionClient,
  run: TeamRun,
  limits: readonly TeamLimit[],
): Promise<readonly TeamLimit[]> {
  const taken: TeamLimit[] = [];
  for (const limit of limits) {
    const used = await measureLimit(transaction, run, limit);
    if (!await isAlreadyCounted(transaction, run, limit, used)) {
      taken.push(limit);
    }
  }
  return taken;
}

async function countPlaces(
  transaction: PgTransactionClient,
  run: TeamRun,
  limit: TeamLimit,
  turn: string | null,
  alongside = 0,
): Promise<{ used: number; owedAhead: number }> {
  const used = await measureLimit(transaction, run, limit);
  if (await isAlreadyCounted(transaction, run, limit, used)) {
    return { used, owedAhead: 0 };
  }
  const waiting = await countAheadInLine(transaction, run, limit, turn);
  return { used, owedAhead: waiting + alongside };
}

async function firstFullLimit(
  transaction: PgTransactionClient,
  run: TeamRun,
  limits: readonly TeamLimit[],
  reserved: ReadonlyMap<string, number>,
  turn: string | null,
): Promise<TeamLimit | undefined> {
  for (const limit of limits) {
    const { used, owedAhead } = await countPlaces(
      transaction,
      run,
      limit,
      turn,
      reserved.get(reservationKey(limit)),
    );
    if (used + owedAhead >= limit.capacity) return limit;
  }
  return undefined;
}

async function lockTeam(
  transaction: PgTransactionClient,
  run: TeamRun,
  stepKey: string,
): Promise<void> {
  await transaction.query(
    `select pg_advisory_xact_lock(
       hashtextextended($1::text || ':' || $2::text || ':' || $3::text, 0))`,
    [run.organizationId, run.workflowId, teamKeyPattern(stepKey)],
  );
}

export type SeatAdmission<Planned> = Readonly<{
  admitted: readonly Planned[];
  waiting?: TeamLimit;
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
    limits: teamLimitsOf(run.runSnapshot, step.key),
  }));
  if (limited.every(({ limits }) => limits.length === 0)) {
    return { admitted: planned };
  }
  const teamRun: TeamRun = {
    organizationId: run.organizationId,
    runId: run.runId,
    workflowId: await workflowIdOf(
      transaction,
      run.organizationId,
      run.workflowVersionId,
    ),
    workflowVersionId: run.workflowVersionId,
  };
  const admitted: Planned[] = [];
  const blocked: TeamLimit[] = [];
  const reserved = new Map<string, number>();
  for (const { step, limits } of limited) {
    if (limits.length === 0) {
      admitted.push(step);
      continue;
    }
    await lockTeam(transaction, teamRun, step.key);
    const own = await transaction.query(
      `select 1 from bakery.run_steps
        where organization_id = $1 and run_id = $2 and step_key = $3`,
      [run.organizationId, run.runId, step.key],
    );
    if (own.rows.length > 0) {
      admitted.push(step);
      continue;
    }
    const wanted = await limitsToTake(
      transaction,
      teamRun,
      await limitsInForce(transaction, teamRun, limits),
    );
    const full = await firstFullLimit(
      transaction,
      teamRun,
      wanted,
      reserved,
      await turnAt(transaction, teamRun, step.key),
    );
    if (full !== undefined) {
      blocked.push(full);
      continue;
    }
    reserve(reserved, wanted.filter(countsEveryVisit));
    admitted.push(step);
  }
  const waiting = await limitHoldingTurn(transaction, teamRun, blocked);
  if (waiting === undefined) {
    await leaveSeatLine(transaction, run);
    return { admitted };
  }
  if (admitted.length > 0) await standInLine(transaction, run, waiting);
  return { admitted, waiting };
}

async function limitHoldingTurn(
  transaction: PgTransactionClient,
  run: TeamRun,
  blocked: readonly TeamLimit[],
): Promise<TeamLimit | undefined> {
  for (const limit of blocked) {
    if (await turnAt(transaction, run, limit.stepKey) !== null) return limit;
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
  full: TeamLimit,
): unknown[] {
  return [
    run.organizationId,
    run.runId,
    JSON.stringify(full),
    seatKeyPattern(full.stepKey),
  ];
}

async function standInLine(
  transaction: PgTransactionClient,
  run: Readonly<{ organizationId: string; runId: string }>,
  full: TeamLimit,
): Promise<void> {
  await transaction.query(
    `update bakery.workflow_runs
        set ${TAKE_TURN_SQL}
      where organization_id = $1 and id = $2`,
    takeTurnParams(run, full),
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
      seatWait: TeamLimit | null;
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
  const run = {
    ...input,
    workflowId: row.workflowId,
    workflowVersionId: row.workflowVersionId,
  };
  const [limit] = await limitsInForce(transaction, run, [row.seatWait]);
  if (!limit) return null;
  const { stepKey, ...wait } = limit;
  const { used, owedAhead } = await countPlaces(
    transaction,
    run,
    limit,
    await turnAt(transaction, run, stepKey),
  );
  return {
    ...wait,
    inUse: Math.max(used, Math.min(used + owedAhead, wait.capacity)),
  };
}

export async function parkRunForSeat(
  transaction: PgTransactionClient,
  run: Readonly<{ organizationId: string; runId: string }>,
  full: TeamLimit,
): Promise<number | undefined> {
  const parked = await transaction.query<{ version: number }>(
    `update bakery.workflow_runs
        set status = 'waiting_capacity', ${TAKE_TURN_SQL},
            updated_at = clock_timestamp(), version = version + 1
      where organization_id = $1 and id = $2
        and status in ('queued', 'running')
      returning version`,
    takeTurnParams(run, full),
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
}>;

async function moveToLine(
  transaction: PgTransactionClient,
  run: TeamRun,
  full: TeamLimit,
): Promise<void> {
  await transaction.query(
    `update bakery.workflow_runs
        set seat_wait = $3::jsonb, updated_at = clock_timestamp()
      where organization_id = $1 and id = $2
        and status = 'waiting_capacity'`,
    [run.organizationId, run.runId, JSON.stringify(full)],
  );
}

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
      runSnapshot: unknown;
      seatWait: TeamLimit;
    }
  >(
    `select version.workflow_id as "workflowId", run.id as "runId",
            run.workflow_version_id as "workflowVersionId",
            run.task_id as "taskId",
            task.application_id as "applicationId",
            task.repository_id as "repositoryId",
            task.conversation_id as "conversationId",
            original_request.trace_id as "traceId",
            run.snapshot as "runSnapshot",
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
  const reserved = new Map<string, number>();
  let woken = 0;
  for (const row of waiting.rows) {
    if (row.traceId === null) continue;
    const { stepKey } = row.seatWait;
    const teamRun = {
      organizationId: input.organizationId,
      runId: row.runId,
      workflowId: row.workflowId,
      workflowVersionId: row.workflowVersionId,
    };
    await lockTeam(transaction, teamRun, stepKey);
    const wanted = await limitsToTake(
      transaction,
      teamRun,
      await limitsInForce(
        transaction,
        teamRun,
        teamLimitsOf(row.runSnapshot, stepKey),
      ),
    );
    const full = await firstFullLimit(
      transaction,
      teamRun,
      wanted,
      reserved,
      await turnAt(transaction, teamRun, stepKey),
    );
    const lineKey = reservationKey(row.seatWait);
    if (full !== undefined) {
      if (reservationKey(full) !== lineKey) {
        await moveToLine(transaction, teamRun, full);
      }
      continue;
    }
    reserve(
      reserved,
      await placesTaken(
        transaction,
        teamRun,
        wanted.filter((limit) => reservationKey(limit) !== lineKey),
      ),
    );
    await wakeRun(transaction, input.organizationId, {
      runId: row.runId,
      taskId: row.taskId,
      applicationId: row.applicationId,
      repositoryId: row.repositoryId,
      conversationId: row.conversationId,
      traceId: row.traceId,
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
