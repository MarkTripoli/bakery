import { COMMIT_BOUND_ACTION, COMMIT_WRITING_ACTIONS } from "@bakery/persistence";
import type { PgTransactionClient } from "../../platform/database.ts";

export type SlotWait = Readonly<{ machine: string; place: number }>;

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

export const RUN_COMMIT_HOLDER_WAITS_SQL =
  `select distinct on (slot_run.id) slot_run.id as run_id,
            slot_host.name as machine, 1 as place
       from bakery.workflow_runs slot_run
       join bakery.run_steps slot_step
         on slot_step.organization_id = slot_run.organization_id
        and slot_step.run_id = slot_run.id
       join bakery.jobs slot_job
         on slot_job.organization_id = slot_step.organization_id
        and slot_job.run_step_id = slot_step.id
       join bakery.worker_hosts slot_host
         on slot_host.organization_id = slot_job.organization_id
        and slot_host.id = (
          select holder_attempt.worker_host_id
            from bakery.run_steps earlier_step
            join bakery.jobs earlier_job
              on earlier_job.organization_id = earlier_step.organization_id
             and earlier_job.run_step_id = earlier_step.id
            join bakery.job_attempts holder_attempt
              on holder_attempt.organization_id = earlier_job.organization_id
             and holder_attempt.job_id = earlier_job.id
           where earlier_step.organization_id = slot_step.organization_id
             and earlier_step.run_id = slot_step.run_id
             and earlier_job.id <> slot_job.id
             and earlier_job.action = any($3::text[])
             and holder_attempt.status = 'completed'
           order by holder_attempt.ended_at desc nulls last,
                    holder_attempt.created_at desc,
                    holder_attempt.id desc
           limit 1)
      where slot_run.organization_id = $1 and slot_run.id = any($2::uuid[])
        and slot_step.status = 'running'
        and slot_job.status = 'queued'
        and slot_job.action = '${COMMIT_BOUND_ACTION}'
        and slot_job.requirements->>'workerHostId' is null
        and not exists (
          select 1 from bakery.jobs claimed
           where claimed.organization_id = slot_step.organization_id
             and claimed.run_step_id = slot_step.id
             and claimed.status in ${CLAIMED_JOB_STATUSES})
        and ${MACHINE_SLOTS_FULL_SQL}
      order by slot_run.id, slot_job.priority desc,
               slot_job.available_at asc, slot_job.id asc`;

type SlotWaitRow ={ run_id: string; machine: string; place: number | string };

function isSlotWaitRow(row: Partial<SlotWaitRow>): row is SlotWaitRow {
  return typeof row.run_id === "string" && typeof row.machine === "string" &&
    Number.isInteger(Number(row.place));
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
  const waits = waitsOf(result.rows);
  const holderWaits = await transaction.query<Partial<SlotWaitRow>>(
    RUN_COMMIT_HOLDER_WAITS_SQL,
    [organizationId, [...runIds], [...COMMIT_WRITING_ACTIONS]],
  );
  for (const [runId, wait] of waitsOf(holderWaits.rows)) {
    if (!waits.has(runId)) waits.set(runId, wait);
  }
  return waits;
}

function waitsOf(rows: readonly Partial<SlotWaitRow>[]): Map<string, SlotWait> {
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
    : { slotWaitMachine: wait.machine, slotWaitPlace: wait.place };
}
