import { choosePullRequest, type DeliveryPullRequest } from "./model.ts";

const DELIVER_PRESET_ORDER = Object.freeze(
  [
    "deliver-oneshot",
    "deliver-lean",
    "deliver-full",
    "deliver-prd",
  ] as const,
);

const DELIVER_STEP_KEYS: ReadonlySet<string> = new Set([
  "plan",
  "plan_size",
  "questions",
  "research",
  "outline",
  "phases",
  "push_run_branch",
  "open_pull_request",
]);

export type FinishedOffer = Readonly<{
  delivers: boolean;
  workflow: string | null;
  onStartRun: (() => void) | null;
  onOpenChanges: (() => void) | null;
}>;

export function finishedWithoutPullRequest(
  status: string,
  pullRequests: readonly DeliveryPullRequest[] | undefined,
  runId: string,
): boolean {
  return status === "completed" && pullRequests !== undefined &&
    choosePullRequest(pullRequests, runId) === undefined;
}

export function runDelivers(
  steps: readonly Readonly<{ stepKey: string }>[],
): boolean {
  return steps.some((step) => DELIVER_STEP_KEYS.has(step.stepKey));
}

export function preferredDeliverPreset(
  offeredIds: readonly string[],
): string | undefined {
  return DELIVER_PRESET_ORDER.find((id) => offeredIds.includes(id));
}
