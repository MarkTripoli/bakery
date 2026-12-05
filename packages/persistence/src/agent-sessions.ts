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
}
