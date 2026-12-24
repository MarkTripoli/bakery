import {
  COMMIT_BOUND_ACTION,
  COMMIT_WRITING_ACTIONS,
  PLACEMENT_FAULT_CODES,
  runHolderCanTake,
  runHolderHostSql,
} from "@bakery/persistence";
import type { PgTransactionClient } from "../../platform/database.ts";

export type SlotWait = Readonly<{ machine: string; place?: number }>;

const LIVE_ATTEMPT_STATUSES = "('leased', 'running', 'canceling')";
const CLAIMED_JOB_STATUSES = "('leased', 'running', 'awaiting_reconciliation')";

export const MACHINE_SLOTS_FULL_SQL = `(select count(*)
           from bakery.job_attempts live_attempt
          where live_attempt.organization_id = slot_host.organization_id
            and live_attempt.worker_host_id = slot_host.id
            and live_attempt.status in ${LIVE_ATTEMPT_STATUSES}
            and live_attempt.lease_expires_at > clock_timestamp()
        ) >= slot_host.slots`;

export const PLACE_IN_LINE_SQL = `(1 + (select count(*)
           from bakery.jobs ahead
          where ahead.organization_id = slot_job.organization_id
            and ahead.id <> slot_job.id
            and ahead.status = 'queued'
            and jsonb_typeof(ahead.requirements) = 'object'
            and ahead.requirements->>'workerHostId' = slot_job.requirements->>'workerHostId'
            and (ahead.priority > slot_job.priority
              or (ahead.priority = slot_job.priority
                and (ahead.available_at, ahead.id) < (slot_job.available_at, slot_job.id)))
        ))::integer`;

function slotWaitingJobsSql(scope: string): string {
  return `from bakery.workflow_runs slot_run
       join bakery.run_steps slot_step
         on slot_step.organization_id = slot_run.organization_id
        and slot_step.run_id = slot_run.id
       join bakery.jobs slot_job
         on slot_job.organization_id = slot_step.organization_id
        and slot_job.run_step_id = slot_step.id
       join bakery.worker_hosts slot_host
         on slot_host.organization_id = slot_job.organization_id
        and slot_host.id::text = slot_job.requirements->>'workerHostId'
      where ${scope}
        and slot_step.status = 'running'
        and slot_job.status = 'queued'
        and jsonb_typeof(slot_job.requirements) = 'object'
        and not exists (
          select 1 from bakery.jobs claimed
           where claimed.organization_id = slot_step.organization_id
             and claimed.run_step_id = slot_step.id
             and claimed.status in ${CLAIMED_JOB_STATUSES})
        and ${MACHINE_SLOTS_FULL_SQL}`;
}

export function runWaitsForSlotSql(runAlias: string): string {
  return `exists (select 1 ${
    slotWaitingJobsSql(
      `slot_run.organization_id = ${runAlias}.organization_id
        and slot_run.id = ${runAlias}.id`,
    )
  })`;
}

export const RUN_SLOT_WAITS_SQL =
  `select distinct on (slot_run.id) slot_run.id as run_id,
            slot_host.name as machine, ${PLACE_IN_LINE_SQL} as place
       ${
    slotWaitingJobsSql(
      "slot_run.organization_id = $1 and slot_run.id = any($2::uuid[])",
    )
  }
      order by slot_run.id, slot_job.priority desc,
               slot_job.available_at asc, slot_job.id asc`;

const NO_REQUESTING_MACHINE_SQL =
  "'00000000-0000-0000-0000-000000000000'::uuid";

export const RUN_COMMIT_HOLDER_WAITS_SQL =
  `select slot_run.id as run_id, slot_host.id as holder_id,
            slot_host.name as machine, slot_job.action,
            slot_job.requirements, slot_job.agent_config, slot_job.input
       from bakery.workflow_runs slot_run
       join bakery.run_steps slot_step
         on slot_step.organization_id = slot_run.organization_id
        and slot_step.run_id = slot_run.id
       join bakery.jobs slot_job
         on slot_job.organization_id = slot_step.organization_id
        and slot_job.run_step_id = slot_step.id
       join bakery.worker_hosts slot_host
         on slot_host.organization_id = slot_job.organization_id
        and slot_host.id = ${
    runHolderHostSql(
      "slot_job",
      NO_REQUESTING_MACHINE_SQL,
      "$3::text[]",
      "$4::text[]",
    )
  }
      where slot_run.organization_id = $1 and slot_run.id = any($2::uuid[])
        and slot_step.status = 'running'
        and slot_job.status = 'queued'
        and slot_job.action = '${COMMIT_BOUND_ACTION}'
        and not exists (
          select 1 from bakery.jobs claimed
           where claimed.organization_id = slot_step.organization_id
             and claimed.run_step_id = slot_step.id
             and claimed.status in ${CLAIMED_JOB_STATUSES})
      order by slot_run.id, slot_job.priority desc,
               slot_job.available_at asc, slot_job.id asc`;

type SlotWaitRow = { run_id: string; machine: string; place: number | string };

function isSlotWaitRow(row: Partial<SlotWaitRow>): row is SlotWaitRow {
  return typeof row.run_id === "string" && typeof row.machine === "string" &&
    Number.isInteger(Number(row.place));
}

type HolderWaitRow = {
  run_id: string;
  machine: string;
  holder_id: string;
  action: string;
  requirements: unknown;
  agent_config: unknown;
  input: unknown;
};

function isHolderWaitRow(row: Partial<HolderWaitRow>): row is HolderWaitRow {
  return typeof row.run_id === "string" && typeof row.machine === "string" &&
    typeof row.holder_id === "string" && typeof row.action === "string";
}

async function addCommitHolderWaits(
  transaction: Pick<PgTransactionClient, "query">,
  organizationId: string,
  runIds: readonly string[],
  waits: Map<string, SlotWait>,
): Promise<void> {
  const held = await transaction.query<Partial<HolderWaitRow>>(
    RUN_COMMIT_HOLDER_WAITS_SQL,
    [
      organizationId,
      [...runIds],
      [...COMMIT_WRITING_ACTIONS],
      [...PLACEMENT_FAULT_CODES],
    ],
  );
  for (const row of held.rows.filter(isHolderWaitRow)) {
    if (waits.has(row.run_id)) continue;
    const holderCanTake = await runHolderCanTake(
      transaction,
      organizationId,
      row.holder_id,
      {
        action: row.action,
        requirements: row.requirements,
        agentConfig: row.agent_config,
        input: row.input,
      },
    );
    if (holderCanTake) waits.set(row.run_id, { machine: row.machine });
  }
}

export async function readRunSlotWaits(
  transaction: Pick<PgTransactionClient, "query">,
  organizationId: string,
  runIds: readonly string[],
): Promise<Map<string, SlotWait>> {
  if (runIds.length === 0) return new Map();
  const result = await transaction.query<Partial<SlotWaitRow>>(
    RUN_SLOT_WAITS_SQL,
    [organizationId, [...runIds]],
  );
  const waits = waitsForFullSlots(result.rows);
  await addCommitHolderWaits(transaction, organizationId, runIds, waits);
  return waits;
}

function waitsForFullSlots(
  rows: readonly Partial<SlotWaitRow>[],
): Map<string, SlotWait> {
  return new Map(
    rows.filter(isSlotWaitRow).map((row) => [row.run_id, {
      machine: row.machine,
      place: Number(row.place),
    }]),
  );
}

export function slotWaitFields(
  wait: SlotWait | undefined,
): { slotWaitMachine?: string; slotWaitPlace?: number } {
  return wait === undefined
    ? {}
    : wait.place === undefined
    ? { slotWaitMachine: wait.machine }
    : { slotWaitMachine: wait.machine, slotWaitPlace: wait.place };
}
