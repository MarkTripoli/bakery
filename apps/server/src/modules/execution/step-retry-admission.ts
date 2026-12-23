export const RETRYABLE_RUN_ENDINGS = ["failed", "canceled"] as const;

export type RetryableRunEnding = typeof RETRYABLE_RUN_ENDINGS[number];

export type RetryRefusal =
  | "run_not_failed"
  | "run_stopped"
  | "plan_runs_only"
  | "step_not_current"
  | "step_not_failed";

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
