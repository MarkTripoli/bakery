import type { PgTransactionClient } from "../../platform/database.ts";

export type RecordedTargetMerge = Readonly<{
  headSha: string;
  verifiedHeadSha: string;
  targetSha: string;
}>;

export async function readRecordedTargetMerge(
  transaction: Pick<PgTransactionClient, "query">,
  lookup: Readonly<{
    organizationId: string;
    runId: string;
    headSha?: string;
    verifiedHeadSha?: string;
  }>,
): Promise<RecordedTargetMerge | null> {
  const found = await transaction.query<RecordedTargetMerge>(
    `select step.output->>'headSha' as "headSha",
            step.output->>'previousHeadSha' as "verifiedHeadSha",
            step.output->>'targetSha' as "targetSha"
       from bakery.run_steps step
       join bakery.jobs job
         on job.organization_id = step.organization_id
        and job.run_step_id = step.id
      where step.organization_id = $1 and step.run_id = $2
        and job.action = 'delivery.merge_target'
        and step.status = 'completed'
        and step.output->>'headSha' <> step.output->>'previousHeadSha'
        and ($3::text is null or step.output->>'headSha' = $3)
        and ($4::text is null or step.output->>'previousHeadSha' = $4)
      order by step.iteration desc, step.position desc
      limit 1`,
    [
      lookup.organizationId,
      lookup.runId,
      lookup.headSha ?? null,
      lookup.verifiedHeadSha ?? null,
    ],
  );
  return found.rows[0] ?? null;
}
