export function withRunIdentity<T extends object>(
  input: T,
  run: {
    action: string;
    startFresh: boolean;
    continueFrom?: string;
    stepTimeLimitMs?: number;
    repository: boolean;
    runId: string;
  },
): T & {
  startFresh?: true;
  continueFrom?: string;
  stepTimeLimitMs?: number;
  bakeryRunId?: string;
} {
  const implement = run.action === "harness.implement";
  const fresh = implement && run.startFresh
    ? { ...input, startFresh: true as const }
    : input;
  const continued = implement && run.repository &&
      run.continueFrom !== undefined
    ? { ...fresh, continueFrom: run.continueFrom }
    : fresh;
  const limited = implement && run.stepTimeLimitMs !== undefined
    ? { ...continued, stepTimeLimitMs: run.stepTimeLimitMs }
    : continued;
  return run.action.startsWith("harness.") && run.repository
    ? { ...limited, bakeryRunId: run.runId }
    : limited;
}
