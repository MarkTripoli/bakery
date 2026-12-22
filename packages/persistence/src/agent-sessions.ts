import type { PgTransactionClient } from "./postgres.ts";

export async function endSessionsOfEndedSteps(
  transaction: PgTransactionClient,
  options: Readonly<{ organizationId: string; runId: string }>,
): Promise<void> {
  await transaction.query(
    `update bakery.agent_sessions session
        set status = case step.status
                       when 'completed' then 'finished'
                       when 'failed' then 'failed'
                       else 'interrupted'
                     end,
            updated_at = current_timestamp, version = session.version + 1
       from bakery.run_steps step
      where step.organization_id = $1 and step.run_id = $2
        and step.status in ('completed', 'failed', 'canceled')
        and session.organization_id = step.organization_id
        and session.run_step_id = step.id
        and session.status in ('starting', 'active', 'waiting')`,
    [options.organizationId, options.runId],
  );
  await closeOutputOfEndedSteps(transaction, options);
}

async function closeOutputOfEndedSteps(
  transaction: PgTransactionClient,
  options: Readonly<{ organizationId: string; runId: string }>,
): Promise<void> {
  const closed = await transaction.query<
    { id: string; writer_generation: string }
  >(
    `update bakery.session_output_streams stream
        set closed = true,
            capture = case when stream.capture = 'capturing'
                           then 'interrupted' else stream.capture end,
            reason = coalesce(stream.reason, 'source-lost'),
            archive_state = 'failed',
            archive_failure = 'finalization_authority_unavailable',
            archive_attempted_at = clock_timestamp(),
            history_expires_at = clock_timestamp() + interval '30 days'
       from bakery.jobs job
       join bakery.run_steps step
         on step.organization_id = job.organization_id
        and step.id = job.run_step_id
      where step.organization_id = $1 and step.run_id = $2
        and step.status in ('completed', 'failed', 'canceled')
        and stream.organization_id = job.organization_id
        and stream.job_id = job.id
        and stream.closed = false
      returning stream.id, stream.writer_generation::text`,
    [options.organizationId, options.runId],
  );
  for (const stream of closed.rows) {
    await transaction.query(
      `update bakery.session_output_producers
          set ended_reason = coalesce(ended_reason, 'source-lost')
        where organization_id = $1 and session_id = $2
          and writer_generation = $3`,
      [options.organizationId, stream.id, stream.writer_generation],
    );
  }
}
