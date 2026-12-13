import { choosePullRequest, type DeliveryPullRequest } from "./model.ts";

const DELIVER_PRESET_ORDER = Object.freeze(
  [
    "deliver-oneshot",
    "deliver-lean",
    "deliver-full",
    "deliver-prd",
  ] as const,
);

export function finishedWithoutPullRequest(
  status: string,
  pullRequests: readonly DeliveryPullRequest[] | undefined,
  runId: string,
): boolean {
  return status === "completed" && pullRequests !== undefined &&
    choosePullRequest(pullRequests, runId) === undefined;
}

export function preferredDeliverPreset(
  offeredIds: readonly string[],
): string | undefined {
  return DELIVER_PRESET_ORDER.find((id) => offeredIds.includes(id));
}
