import { takesStartRevision } from "@bakery/contracts/continued-pull-request";

export function withRunIdentity<T extends object>(
  input: T,
  run: {
    action: string;
    startFresh: boolean;
    continueFrom?: string;
    startRevision?: string;
    stepTimeLimitMs?: number;
    repository: boolean;
    runId: string;
  },
): T & {
  startFresh?: true;
  continueFrom?: string;
  startRevision?: string;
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
  const started = run.repository && run.startRevision !== undefined &&
      takesStartRevision(run.action, input)
    ? { ...continued, startRevision: run.startRevision }
    : continued;
  const limited = implement && run.stepTimeLimitMs !== undefined
    ? { ...started, stepTimeLimitMs: run.stepTimeLimitMs }
    : started;
  return run.action.startsWith("harness.") && run.repository
    ? { ...limited, bakeryRunId: run.runId }
    : limited;
}
