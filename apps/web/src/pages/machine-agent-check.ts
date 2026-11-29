import type { BakeryApiClient } from "../api/client.ts";

const FINISHED: ReadonlySet<string> = new Set([
  "succeeded",
  "failed",
  "canceled",
  "expired",
  "needs_attention",
]);

export const CHECK_POLL_MS = 2_000;
export const CHECK_POLLS = 30;

export async function checkAgentsNow(
  api: Pick<BakeryApiClient, "workerMaintenance">,
  target: Readonly<{ organizationId: string; id: string }>,
  wait: () => Promise<void> = () =>
    new Promise((resolve) => setTimeout(resolve, CHECK_POLL_MS)),
): Promise<boolean> {
  let result = await api.workerMaintenance.refreshInventory({
    ...target,
    idempotencyKey: crypto.randomUUID(),
  });
  for (let poll = 0; poll < CHECK_POLLS; poll += 1) {
    if (!result.ok) return false;
    if (FINISHED.has(result.data.phase)) {
      return result.data.phase === "succeeded";
    }
    await wait();
    result = await api.workerMaintenance.get({
      ...target,
      operationId: result.data.id,
    });
  }
  return false;
}
