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
export const NOTHING_FOUND_POLLS = 10;

type Target = Readonly<{ organizationId: string; id: string }>;
type Api = Pick<BakeryApiClient, "workerMaintenance">;

export async function checkAgentsNow(
  api: Api,
  target: Target,
  detectedAt: () => Promise<string | null>,
  wait: () => Promise<void> = () =>
    new Promise((resolve) => setTimeout(resolve, CHECK_POLL_MS)),
): Promise<boolean> {
  const before = await detectedAt();
  if (!await refreshSucceeded(api, target, wait)) return false;
  return await newReportRead(before, detectedAt, wait);
}

export async function checkSettled(
  check: () => Promise<boolean>,
  refresh: () => Promise<unknown>,
): Promise<boolean> {
  try {
    const checked = await check();
    await refresh();
    return checked;
  } catch {
    return false;
  }
}

async function newReportRead(
  before: string | null,
  detectedAt: () => Promise<string | null>,
  wait: () => Promise<void>,
): Promise<boolean> {
  const polls = before === null ? NOTHING_FOUND_POLLS : CHECK_POLLS;
  for (let poll = 0; poll < polls; poll += 1) {
    if (await detectedAt() !== before) return true;
    await wait();
  }
  return before === null;
}

async function refreshSucceeded(
  api: Api,
  target: Target,
  wait: () => Promise<void>,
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
