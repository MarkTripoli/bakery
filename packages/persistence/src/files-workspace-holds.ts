import type { PgTransactionClient } from "./postgres.ts";

export function writtenFolderSql(
  stepKeySql: string,
  runSnapshotSql: string,
): string {
  return `(${runSnapshotSql} -> 'filesWriters'
    ->> regexp_replace(${stepKeySql}, '@[0-9]+', '', 'g'))`;
}

export function otherLiveFolderWriterSql(
  organizationIdSql: string,
  folderIdsSql: string,
  runStepIdSql: string,
): string {
  return `exists (
    select 1
      from bakery.job_attempts holder
      join bakery.jobs holder_job
        on holder_job.organization_id = holder.organization_id
       and holder_job.id = holder.job_id
      join bakery.run_steps holder_step
        on holder_step.organization_id = holder_job.organization_id
       and holder_step.id = holder_job.run_step_id
      join bakery.workflow_runs holder_run
        on holder_run.organization_id = holder_step.organization_id
       and holder_run.id = holder_step.run_id
     where holder.organization_id = ${organizationIdSql}
       and holder.status in ('leased', 'running', 'canceling')
       and holder.lease_expires_at > clock_timestamp()
       and holder_step.id is distinct from ${runStepIdSql}
       and ${writtenFolderSql("holder_step.step_key", "holder_run.snapshot")}
           = any(${folderIdsSql})
  )`;
}

const folderLockKeySql = (folderIdSql: string) =>
  `hashtextextended('files-workspace-folder:' || ${folderIdSql}, 0)`;

export async function otherStepWritesFolders(
  transaction: Pick<PgTransactionClient, "query">,
  input: Readonly<{
    organizationId: string;
    folderIds: readonly string[];
    runStepId: string | null;
  }>,
): Promise<boolean> {
  const found = await transaction.query<{ held: boolean }>(
    `select ${
      otherLiveFolderWriterSql("$1", "$2::text[]", "$3::uuid")
    } as held`,
    [input.organizationId, [...input.folderIds], input.runStepId],
  );
  return found.rows[0]?.held === true;
}

export async function takeFilesFolder(
  transaction: Pick<PgTransactionClient, "query">,
  input: Readonly<{
    organizationId: string;
    folderId: string;
    runStepId: string;
  }>,
): Promise<boolean> {
  const lock = await transaction.query<{ taken: boolean }>(
    `select pg_try_advisory_xact_lock(${
      folderLockKeySql("$1::text")
    }) as taken`,
    [input.folderId],
  );
  if (lock.rows[0]?.taken !== true) return false;
  return !await otherStepWritesFolders(transaction, {
    organizationId: input.organizationId,
    folderIds: [input.folderId],
    runStepId: input.runStepId,
  });
}

export async function waitForFilesFolder(
  transaction: Pick<PgTransactionClient, "query">,
  input: Readonly<{
    organizationId: string;
    folderId: string;
    runStepId: string;
  }>,
): Promise<boolean> {
  await transaction.query(
    `select pg_advisory_xact_lock(${folderLockKeySql("$1::text")})`,
    [input.folderId],
  );
  return !await otherStepWritesFolders(transaction, {
    organizationId: input.organizationId,
    folderIds: [input.folderId],
    runStepId: input.runStepId,
  });
}

export async function takeStepFilesFolder(
  transaction: Pick<PgTransactionClient, "query">,
  input: Readonly<{ organizationId: string; runStepId: string }>,
): Promise<boolean> {
  const found = await transaction.query<{ folder_id: string | null }>(
    `select ${writtenFolderSql("step.step_key", "run.snapshot")} as folder_id
       from bakery.run_steps step
       join bakery.workflow_runs run
         on run.organization_id = step.organization_id and run.id = step.run_id
      where step.organization_id = $1 and step.id = $2`,
    [input.organizationId, input.runStepId],
  );
  const folderId = found.rows[0]?.folder_id;
  if (!folderId) return true;
  return await takeFilesFolder(transaction, { ...input, folderId });
}

export async function shareFilesFoldersForAttempt(
  transaction: Pick<PgTransactionClient, "query">,
  input: Readonly<{
    organizationId: string;
    folderIds: readonly string[];
    attemptId: string;
  }>,
): Promise<boolean> {
  const lock = await transaction.query<{ shared: boolean }>(
    `select coalesce(
              bool_and(pg_try_advisory_xact_lock_shared(
                ${folderLockKeySql("folder_id")})),
              true) as shared
       from unnest($1::text[]) as folder_id`,
    [[...input.folderIds]],
  );
  if (lock.rows[0]?.shared !== true) return false;
  const own = await transaction.query<{ run_step_id: string | null }>(
    `select job.run_step_id
       from bakery.job_attempts attempt
       join bakery.jobs job
         on job.organization_id = attempt.organization_id
        and job.id = attempt.job_id
      where attempt.organization_id = $1 and attempt.id = $2`,
    [input.organizationId, input.attemptId],
  );
  return !await otherStepWritesFolders(transaction, {
    organizationId: input.organizationId,
    folderIds: input.folderIds,
    runStepId: own.rows[0]?.run_step_id ?? null,
  });
}
