import { failureKindOf, stepFaultOf } from "../task-run-wait/run-wait.ts";

export type RunMarkState =
  | "waiting"
  | "running"
  | "done"
  | "failed"
  | "skipped";

export type CanvasRunStep = Readonly<{
  id: string;
  stepKey: string;
  iteration: number;
  status: string;
  error: unknown;
}>;

export type CanvasRunState = Readonly<{
  status: string;
  workflowStop?: Readonly<{ stepId: string; reason: string }> | null;
}>;

export type StopReason =
  | Readonly<{ kind: "said"; text: string }>
  | Readonly<{ kind: "while"; failureKind: string }>
  | Readonly<{ kind: "unknown" }>;

export type RunMark = Readonly<{ state: RunMarkState; reason?: StopReason }>;

export type RunSummary =
  | Readonly<{ kind: "starting" }>
  | Readonly<{ kind: "running"; stepKey: string }>
  | Readonly<{ kind: "stopped"; stepKey: string | null; reason: StopReason }>
  | Readonly<{ kind: "finished" }>;

const MARK_OF_STATUS: Readonly<Record<string, RunMarkState>> = {
  pending: "waiting",
  running: "running",
  waiting: "running",
  needs_human: "running",
  completed: "done",
  failed: "failed",
  skipped: "skipped",
  canceled: "skipped",
};

const LIVE_RUN = new Set([
  "queued",
  "running",
  "waiting_input",
  "waiting_capacity",
  "paused",
  "canceling",
  "blocked",
  "needs_human",
]);

export function isLiveRun(status: string): boolean {
  return LIVE_RUN.has(status);
}

export function latestSteps(
  steps: readonly CanvasRunStep[],
): ReadonlyMap<string, CanvasRunStep> {
  const latest = new Map<string, CanvasRunStep>();
  for (const step of steps) {
    const known = latest.get(step.stepKey);
    if (known === undefined || step.iteration >= known.iteration) {
      latest.set(step.stepKey, step);
    }
  }
  return latest;
}

export function stopReasonOf(error: unknown): StopReason {
  const fault = stepFaultOf(error);
  if (fault.message !== null && fault.message.trim() !== "") {
    return { kind: "said", text: fault.message.trim() };
  }
  const failureKind = failureKindOf(fault);
  return failureKind === null
    ? { kind: "unknown" }
    : { kind: "while", failureKind };
}

export function runMarksOf(
  steps: readonly CanvasRunStep[],
  stepKeys: readonly string[],
): ReadonlyMap<string, RunMark> {
  const latest = latestSteps(steps);
  const marks = new Map<string, RunMark>();
  for (const key of stepKeys) {
    const step = latest.get(key);
    const state = step === undefined
      ? "waiting"
      : MARK_OF_STATUS[step.status] ?? "waiting";
    marks.set(
      key,
      state === "failed" && step !== undefined
        ? { state, reason: stopReasonOf(step.error) }
        : { state },
    );
  }
  return marks;
}

export function runFocusOf(summary: RunSummary | null): string | null {
  if (summary === null) return null;
  if (summary.kind === "running" || summary.kind === "stopped") {
    return summary.stepKey;
  }
  return null;
}

export function runSummaryOf(
  run: CanvasRunState,
  steps: readonly CanvasRunStep[],
): RunSummary {
  const latest = [...latestSteps(steps).values()];
  if (run.status === "completed") return { kind: "finished" };
  const failed = latest.find((step) => step.status === "failed");
  if (isLiveRun(run.status)) {
    const moving = latest.find((step) =>
      MARK_OF_STATUS[step.status] === "running"
    );
    return moving === undefined
      ? { kind: "starting" }
      : { kind: "running", stepKey: moving.stepKey };
  }
  const stop = run.workflowStop ?? null;
  if (stop !== null) {
    const stopper = steps.find((step) => step.id === stop.stepId);
    return {
      kind: "stopped",
      stepKey: stopper?.stepKey ?? null,
      reason: stop.reason.trim() === ""
        ? { kind: "unknown" }
        : { kind: "said", text: stop.reason.trim() },
    };
  }
  return {
    kind: "stopped",
    stepKey: failed?.stepKey ?? null,
    reason: failed === undefined
      ? { kind: "unknown" }
      : stopReasonOf(failed.error),
  };
}
