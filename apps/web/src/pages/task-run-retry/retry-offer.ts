const RETRYABLE_RUN_ENDINGS: readonly string[] = ["failed", "canceled"];

export function offersStepRetry(
  runStatus: string | undefined,
  step: { readonly status: string; readonly iteration: number } | undefined,
): boolean {
  return runStatus !== undefined &&
    RETRYABLE_RUN_ENDINGS.includes(runStatus) &&
    step !== undefined && step.iteration >= 0 && step.status === runStatus;
}
