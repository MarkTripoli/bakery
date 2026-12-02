import { BLOCKED_RESUME_CODES } from "../../../../scripts/deploy/release-contract.mjs";
import type { PgTransactionClient } from "./database.ts";

type Query = Pick<PgTransactionClient, "query">;

export type RunCheckpoint = {
  readonly id: string;
  readonly status: string;
  readonly steps: readonly string[];
  readonly pauseRequested: boolean;
  readonly cancelRequested: boolean;
  readonly reservedUsd: string;
  readonly settledUsd: string;
  readonly consumedApprovalIds: readonly string[];
};

export type UpdateState = {
  readonly runs: readonly RunCheckpoint[];
  readonly questionIds: readonly string[];
  readonly approvalIds: readonly string[];
  readonly uncertainEffectIds: readonly string[];
};

export type UpdateCheckpointSnapshot = UpdateState & {
  readonly fencedAttemptIds: readonly string[];
  readonly heldEffectIds?: readonly string[];
};

export type UpdateCheckpointStatus = "open" | "resumed" | "blocked";

export type UpdateCheckpoint = {
  readonly id: string;
  readonly status: UpdateCheckpointStatus;
  readonly blockedCode: string | null;
  readonly snapshot: UpdateCheckpointSnapshot;
};

export type UpdateStateMovement =
  (typeof BLOCKED_RESUME_CODES)[keyof typeof BLOCKED_RESUME_CODES];

const ids = async (transaction: Query, sql: string): Promise<string[]> =>
  (await transaction.query<{ id: string }>(sql)).rows.map((row) => row.id);

export async function readUpdateState(
  transaction: Query,
): Promise<UpdateState> {
  const runs = await transaction.query<RunCheckpoint>(
    `select run.id::text as "id", run.status,
            coalesce((
              select array_agg(
                step.step_key || ':' || step.iteration || ':' || step.status
                order by step.position, step.iteration, step.step_key)
                from bakery.run_steps step
               where step.organization_id = run.organization_id
                 and step.run_id = run.id
            ), '{}'::text[]) as "steps",
            exists (
              select 1 from bakery.ticket_requests request
               where request.organization_id = run.organization_id
                 and request.workflow_run_id = run.id
                 and request.pause_requested_at is not null
            ) as "pauseRequested",
            exists (
              select 1 from bakery.jobs job
                join bakery.run_steps step
                  on step.organization_id = job.organization_id
                 and step.id = job.run_step_id
               where step.organization_id = run.organization_id
                 and step.run_id = run.id
                 and job.cancel_requested_at is not null
            ) as "cancelRequested",
            coalesce((
              select sum(account.reserved_usd) from bakery.budget_accounts account
               where account.organization_id = run.organization_id
                 and account.run_id = run.id
            ), 0)::text as "reservedUsd",
            coalesce((
              select sum(account.settled_usd) from bakery.budget_accounts account
               where account.organization_id = run.organization_id
                 and account.run_id = run.id
            ), 0)::text as "settledUsd",
            coalesce((
              select array_agg(approval.id::text order by approval.id)
                from bakery.questions approval
               where approval.organization_id = run.organization_id
                 and approval.consumed_by_run_id = run.id
            ), '{}'::text[]) as "consumedApprovalIds"
       from bakery.workflow_runs run
      where run.finished_at is null
      order by run.id`,
  );
  return {
    runs: runs.rows,
    questionIds: await ids(
      transaction,
      `select id::text as "id" from bakery.questions
        where status = 'open' and kind <> 'approval' order by id`,
    ),
    approvalIds: await ids(
      transaction,
      `select id::text as "id" from bakery.questions
        where status = 'open' and kind = 'approval' order by id`,
    ),
    uncertainEffectIds: await ids(
      transaction,
      `select id::text as "id" from bakery.external_effects
        where status = 'uncertain' order by id`,
    ),
  };
}

const canonical = (
  state: UpdateState,
  held: ReadonlySet<string>,
): string =>
  JSON.stringify([
    state.runs.map((run) => [
      run.id,
      run.status,
      run.steps,
      run.pauseRequested,
      run.cancelRequested,
      run.reservedUsd,
      run.settledUsd,
      run.consumedApprovalIds,
    ]),
    state.questionIds,
    state.approvalIds,
    state.uncertainEffectIds.filter((id) => !held.has(id)),
  ]);

export function heldEffectsUnreconciled(
  checkpoint: Pick<UpdateCheckpointSnapshot, "heldEffectIds">,
  live: UpdateState,
): readonly string[] {
  const unsure = new Set(live.uncertainEffectIds);
  return (checkpoint.heldEffectIds ?? []).filter((id) => unsure.has(id));
}

export function updateStateMovement(
  checkpoint: UpdateState & Pick<UpdateCheckpointSnapshot, "heldEffectIds">,
  live: UpdateState,
): UpdateStateMovement | null {
  const known = new Set(checkpoint.uncertainEffectIds);
  if (
    heldEffectsUnreconciled(checkpoint, live).length > 0 ||
    live.uncertainEffectIds.some((id) => !known.has(id))
  ) {
    return BLOCKED_RESUME_CODES.UPDATE_EFFECT_UNCERTAIN;
  }
  const held = new Set(checkpoint.heldEffectIds ?? []);
  return canonical(checkpoint, held) === canonical(live, held)
    ? null
    : BLOCKED_RESUME_CODES.UPDATE_STATE_MOVED;
}

export async function writeUpdateCheckpoint(
  transaction: Query,
  snapshot: UpdateCheckpointSnapshot,
  id: string = crypto.randomUUID(),
): Promise<string> {
  await transaction.query(
    `insert into bakery.update_checkpoints (id, pause_entered_at, snapshot)
     select $1, entered_at, $2::jsonb from bakery.installation_maintenance
      where id = true`,
    [id, JSON.stringify(snapshot)],
  );
  return id;
}

export async function readUpdateCheckpoint(
  transaction: Query,
): Promise<UpdateCheckpoint | undefined> {
  const found = await transaction.query<UpdateCheckpoint>(
    `select checkpoint.id::text as "id", checkpoint.status,
            checkpoint.blocked_code as "blockedCode", checkpoint.snapshot
       from bakery.update_checkpoints checkpoint
       join bakery.installation_maintenance hold
         on hold.id = true and hold.entered_at = checkpoint.pause_entered_at
      order by checkpoint.created_at desc, checkpoint.id desc
      limit 1
      for update of checkpoint`,
  );
  return found.rows[0];
}

export async function closeUpdateCheckpoint(
  transaction: Query,
  id: string,
  outcome:
    | { readonly status: "resumed" }
    | { readonly status: "blocked"; readonly code: UpdateStateMovement },
): Promise<void> {
  await transaction.query(
    `update bakery.update_checkpoints
        set status = $2, blocked_code = $3, resolved_at = clock_timestamp()
      where id = $1`,
    [id, outcome.status, outcome.status === "blocked" ? outcome.code : null],
  );
}

export async function settleLapsedUpdatePause(
  transaction: Query,
): Promise<void> {
  const lapsed = `select 1 from bakery.installation_maintenance hold
     join bakery.update_checkpoints checkpoint
       on checkpoint.pause_entered_at = hold.entered_at
    where hold.id = true and hold.reason = 'update' and hold.state <> 'off'
      and hold.lease_expires_at <= clock_timestamp()
      and checkpoint.status = 'open'`;
  if ((await transaction.query(lapsed)).rows.length === 0) return;
  const held = await transaction.query(
    `select 1 from bakery.installation_maintenance hold
      where hold.id = true and hold.reason = 'update' and hold.state <> 'off'
        and hold.lease_expires_at <= clock_timestamp()
      for update`,
  );
  if (held.rows.length === 0) return;
  const checkpoint = await readUpdateCheckpoint(transaction);
  if (checkpoint?.status !== "open") return;
  const moved = updateStateMovement(
    checkpoint.snapshot,
    await readUpdateState(transaction),
  );
  if (moved !== null) {
    await closeUpdateCheckpoint(transaction, checkpoint.id, {
      status: "blocked",
      code: moved,
    });
    return;
  }
  await closeUpdateCheckpoint(transaction, checkpoint.id, {
    status: "resumed",
  });
  await transaction.query(
    `update bakery.installation_maintenance
        set state = 'off', version = version + 1
      where id = true and reason = 'update' and state <> 'off'`,
  );
}
