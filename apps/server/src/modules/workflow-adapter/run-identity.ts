export function withRunIdentity<T extends object>(
  input: T,
  run: {
    action: string;
    startFresh: boolean;
    repository: boolean;
    runId: string;
  },
): T & { startFresh?: true; bakeryRunId?: string } {
  const fresh = run.action === "harness.implement" && run.startFresh
    ? { ...input, startFresh: true as const }
    : input;
  return run.action.startsWith("harness.") && run.repository
    ? { ...fresh, bakeryRunId: run.runId }
    : fresh;
}
