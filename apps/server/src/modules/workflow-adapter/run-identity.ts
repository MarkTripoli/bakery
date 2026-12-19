export function withRunIdentity<T extends object>(
  input: T,
  run: {
    action: string;
    startFresh: boolean;
    continueFrom?: string;
    repository: boolean;
    runId: string;
  },
): T & { startFresh?: true; continueFrom?: string; bakeryRunId?: string } {
  const implement = run.action === "harness.implement";
  const fresh = implement && run.startFresh
    ? { ...input, startFresh: true as const }
    : input;
  const continued = implement && run.repository &&
      run.continueFrom !== undefined
    ? { ...fresh, continueFrom: run.continueFrom }
    : fresh;
  return run.action.startsWith("harness.") && run.repository
    ? { ...continued, bakeryRunId: run.runId }
    : continued;
}
