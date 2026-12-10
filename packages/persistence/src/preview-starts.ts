import type { PgTransactionClient } from "./postgres.ts";

export const PREVIEW_RUN_ACTION = "preview.run";

export const PREVIEW_RUN_MAX_ATTEMPTS = 1;

export const LIVE_PREVIEW_START_STATUSES = Object.freeze(
  ["queued", "starting", "ready"] as const,
);

export const PREVIEW_START_FAILURE_CODES = Object.freeze(
  [
    "checkout_failed",
    "port_not_found",
    "command_exited",
    "tunnel_failed",
    "register_failed",
    "job_failed",
    "machine_offline",
    "kvm_missing",
    "emulator_missing",
    "adb_missing",
    "avd_missing",
    "boot_timeout",
    "emulator_exited",
  ] as const,
);

export type PreviewStartFailureCode =
  typeof PREVIEW_START_FAILURE_CODES[number];

export type PreviewRunOutcome = "completed" | "failed" | "canceled";

export async function finishPreviewStart(
  transaction: PgTransactionClient,
  input: Readonly<{
    organizationId: string;
    jobId: string;
    outcome: PreviewRunOutcome;
    failureDetail?: string | null;
  }>,
): Promise<void> {
  if (input.outcome === "failed") {
    await transaction.query(
      `update bakery.preview_starts
          set status = 'failed',
              failure_code = coalesce(failure_code, 'job_failed'),
              failure_detail = coalesce(failure_detail, $3),
              updated_at = now(), version = version + 1
        where organization_id = $1 and job_id = $2
          and status in ('queued', 'starting', 'ready')`,
      [input.organizationId, input.jobId, input.failureDetail ?? null],
    );
    return;
  }
  await transaction.query(
    `update bakery.preview_starts
        set status = 'stopped', updated_at = now(), version = version + 1
      where organization_id = $1 and job_id = $2
        and status in ('queued', 'starting', 'ready')`,
    [input.organizationId, input.jobId],
  );
}

export async function failPreviewJobAttemptsExhausted(
  transaction: PgTransactionClient,
  organizationId: string,
  jobId: string,
): Promise<boolean> {
  const failed = await transaction.query<{ version: number }>(
    `update bakery.jobs
        set status = 'failed', current_fence = current_fence + 1,
            updated_at = current_timestamp, version = version + 1
      where organization_id = $1 and id = $2
        and action = 'preview.run' and run_step_id is null
        and status not in ('completed', 'failed', 'canceled')
      returning version`,
    [organizationId, jobId],
  );
  if (!failed.rows[0]) return false;
  await finishPreviewStart(transaction, {
    organizationId,
    jobId,
    outcome: "failed",
    failureDetail: "The machine stopped answering before the preview was up.",
  });
  return true;
}
