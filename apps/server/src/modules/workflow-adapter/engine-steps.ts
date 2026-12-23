/**
 * Steps the engine settles itself, over time (docs/technical-design/25-one-engine.md,
 * "One engine": the core names no pack). A pack hands the engine a runner for
 * the actions it owns; the engine calls it between two short transactions and
 * records what it answered. The core knows only these three answers.
 */

/** What the engine knows about the step it hands over. */
export type EngineStepRequest = Readonly<{
  organizationId: string;
  runId: string;
  taskId: string;
  repositoryId: string | null;
  requestedBy: string;
  traceId: string;
  stepKey: string;
  iteration: number;
  retries?: number;
  action: string;
  input: unknown;
  declaredOutput?: Readonly<{ name: string; kind: string }>;
}>;

/** Done, refused with a stable code, or not yet (the engine looks again later). */
export type EngineStepResult =
  | Readonly<{ kind: "completed"; output: unknown }>
  | Readonly<
    {
      kind: "failed";
      code: string;
      message: string;
      facts?: Readonly<Record<string, string>>;
      freesHold?: boolean;
      providerRefused?: Readonly<{ reported: unknown }>;
    }
  >
  | Readonly<{ kind: "needs_human"; output: unknown }>
  | Readonly<{ kind: "pending"; reason?: string }>;

export type EngineStepPacing = Readonly<{
  retryMs: number;
  waitLimitMs: number;
}>;

export type EngineStepRunner = Readonly<{
  /** Whether this runner owns the action. */
  handles(action: string): boolean;
  pacing?(action: string): EngineStepPacing | undefined;
  /**
   * Runs the step. It must be safe to call again for the same step key after any
   * crash: the key is the one effect key of the step end to end.
   */
  run(request: EngineStepRequest): Promise<EngineStepResult>;
  afterRunEnded?(runId: string): Promise<void>;
  endedRunsAwaitingFollowUp?(limit: number): Promise<string[]>;
}>;

/**
 * One runner over several: each action goes to the runner that owns it, so a pack
 * (delivery) and the neutral kernel (tool.call) can each hand the engine theirs.
 */
export function composeEngineStepRunners(
  runners: readonly EngineStepRunner[],
): EngineStepRunner {
  const followingUp = runners.filter((runner) => runner.afterRunEnded);
  const awaiting = runners.filter((runner) => runner.endedRunsAwaitingFollowUp);
  return {
    ...(followingUp.length === 0 ? {} : {
      async afterRunEnded(runId: string) {
        for (const runner of followingUp) await runner.afterRunEnded!(runId);
      },
    }),
    ...(awaiting.length === 0 ? {} : {
      async endedRunsAwaitingFollowUp(limit: number) {
        const runIds: string[] = [];
        for (const runner of awaiting) {
          runIds.push(...await runner.endedRunsAwaitingFollowUp!(limit));
        }
        return [...new Set(runIds)];
      },
    }),
    handles: (action) => runners.some((runner) => runner.handles(action)),
    pacing: (action) =>
      runners.find((runner) => runner.handles(action))?.pacing?.(action),
    run(request) {
      const owner = runners.find((runner) => runner.handles(request.action));
      if (owner === undefined) {
        return Promise.resolve({
          kind: "failed",
          code: "ENGINE_STEP_UNAVAILABLE",
          message: "No runner owns this step's action.",
        });
      }
      return owner.run(request);
    },
  };
}
