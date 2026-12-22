import type { PgTransactionClient } from "@bakery/persistence";

export type StepTranscriptLink = Readonly<{
  sessionId: string | null;
  outputStreamIds: readonly string[];
}>;

type TranscriptQuery = Pick<PgTransactionClient, "query">;

export async function readStepTranscriptLink(
  transaction: TranscriptQuery,
  organizationId: string,
  runStepId: string,
): Promise<StepTranscriptLink | null> {
  const session = await transaction.query<{ id: string }>(
    `select session.id
       from bakery.agent_sessions session
      where session.organization_id = $1 and session.run_step_id = $2
      order by session.created_at desc, session.id desc
      limit 1`,
    [organizationId, runStepId],
  );
  const streams = await transaction.query<{ id: string }>(
    `select stream.id
       from bakery.session_output_streams stream
       join bakery.jobs job
         on job.organization_id = stream.organization_id
        and job.id = stream.job_id
      where stream.organization_id = $1 and job.run_step_id = $2
      order by stream.id`,
    [organizationId, runStepId],
  );
  const sessionId = session.rows[0]?.id ?? null;
  const outputStreamIds = streams.rows.map((row) => row.id);
  if (sessionId === null && outputStreamIds.length === 0) return null;
  return { sessionId, outputStreamIds };
}

export function withTranscriptLink(
  fault: unknown,
  link: StepTranscriptLink | null,
): unknown {
  if (
    link === null || fault === null || typeof fault !== "object" ||
    Array.isArray(fault)
  ) return fault;
  return { ...fault, transcript: link };
}
