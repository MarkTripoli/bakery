import type { DeliveryPullRequest } from "./model.ts";

const DELIVER_PRESET_ORDER = Object.freeze(
  [
    "deliver-oneshot",
    "deliver-lean",
    "deliver-full",
    "deliver-prd",
  ] as const,
);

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
    !pullRequests.some((entry) => entry.runId === runId);
}

export function openPullRequestOfRun(
  status: string,
  pullRequests: readonly DeliveryPullRequest[] | undefined,
  runId: string,
): number | null {
  if (status !== "completed") return null;
  return pullRequests?.find((entry) =>
    entry.runId === runId && entry.status === "open"
  )?.providerNumber ?? null;
}

export function runDelivers(presetId: string | null | undefined): boolean {
  return DELIVER_PRESET_ORDER.some((id) => id === presetId);
}

export function preferredDeliverPreset(
  offeredIds: readonly string[],
): string | undefined {
  return DELIVER_PRESET_ORDER.find((id) => offeredIds.includes(id));
}
