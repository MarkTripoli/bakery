export const RETRYABLE_RUN_ENDINGS = ["failed", "canceled"] as const;

export type RetryableRunEnding = typeof RETRYABLE_RUN_ENDINGS[number];

export type RetryRefusal =
  | "run_not_failed"
  | "run_stopped"
  | "plan_runs_only"
  | "step_not_current"
  | "step_not_failed"
  | "step_not_waiting_for_machine";

const CLAIMED_JOB_STATUSES = ["leased", "running", "awaiting_reconciliation"];

export function machineRequeueRefusal(
  run: { readonly status: string; readonly stopped: boolean },
  step: { readonly status: string; readonly iteration: number },
  jobStatuses: readonly string[],
): RetryRefusal | null {
  if (run.status !== "running" || run.stopped) return "run_not_failed";
  if (step.iteration !== 0) return "step_not_current";
  const waiting = step.status === "running" &&
    jobStatuses.includes("queued") &&
    !jobStatuses.some((status) => CLAIMED_JOB_STATUSES.includes(status));
  return waiting ? null : "step_not_waiting_for_machine";
}

export function isRetryableRunEnding(
  status: string,
): status is RetryableRunEnding {
  return (RETRYABLE_RUN_ENDINGS as readonly string[]).includes(status);
}

export type RunRetryAdmission =
  | { readonly admitted: true; readonly ending: RetryableRunEnding }
  | { readonly admitted: false; readonly refusal: RetryRefusal };

export function admitRunRetry(run: {
  readonly status: string;
  readonly stopped: boolean;
  readonly carriesPlan: boolean;
}): RunRetryAdmission {
  if (!isRetryableRunEnding(run.status)) {
    return { admitted: false, refusal: "run_not_failed" };
  }
  if (run.stopped) return { admitted: false, refusal: "run_stopped" };
  if (!run.carriesPlan) return { admitted: false, refusal: "plan_runs_only" };
  return { admitted: true, ending: run.status };
}

export function stepRetryRefusal(
  runEnding: RetryableRunEnding,
  step: {
    readonly status: string;
    readonly iteration: number;
  },
): RetryRefusal | null {
  if (step.iteration !== 0) return "step_not_current";
  if (step.status !== runEnding && step.status !== "failed") {
    return "step_not_failed";
  }
  return null;
}
