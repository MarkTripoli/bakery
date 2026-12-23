import type { PgTransactionClient } from "../../platform/database.ts";

export const KEPT_WORK_BUNDLE_MEDIA_TYPE = "application/x-git-bundle";

const TIMEOUT_FAULT_CODES_SQL =
  `('CLAUDE_HARNESS_TIMEOUT', 'CODEX_HARNESS_TIMEOUT', 'PI_HARNESS_TIMEOUT')`;

export function attemptProducedCandidateSql(alias: string): string {
  return `(${alias}.status = 'completed' or (${alias}.status = 'failed' and ${alias}.result->'fault'->>'code' in ${TIMEOUT_FAULT_CODES_SQL}))`;
}

const FULL_SHA = /^[0-9a-f]{40}$/;

export async function keptWorkHead(
  transaction: Pick<PgTransactionClient, "query">,
  step: {
    readonly organizationId: string;
    readonly runId: string;
    readonly stepKey: string;
  },
): Promise<string | null> {
  const latest = await transaction.query<
    { timed_out: boolean; head: string | null }
  >(
    `select attempt.status = 'failed'
              and attempt.result->'fault'->>'code' in ${TIMEOUT_FAULT_CODES_SQL}
              as timed_out,
            (select version.subject_revision
               from bakery.artifact_versions version
              where version.organization_id = attempt.organization_id
                and version.attempt_id = attempt.id
                and version.media_type = $4
                and version.publication_status = 'current'
                and version.purged_at is null
              order by version.created_at desc, version.id desc
              limit 1) as head
       from bakery.run_steps step
       join bakery.jobs job
         on job.organization_id = step.organization_id
        and job.run_step_id = step.id
       join bakery.job_attempts attempt
         on attempt.organization_id = job.organization_id
        and attempt.job_id = job.id
      where step.organization_id = $1 and step.run_id = $2
        and step.step_key = $3
      order by attempt.created_at desc, attempt.id desc
      limit 1`,
    [
      step.organizationId,
      step.runId,
      step.stepKey,
      KEPT_WORK_BUNDLE_MEDIA_TYPE,
    ],
  );
  const row = latest.rows[0];
  if (row === undefined || row.timed_out !== true) return null;
  return row.head !== null && FULL_SHA.test(row.head) ? row.head : null;
}
