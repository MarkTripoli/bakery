import { expect } from "@playwright/test";
import { laneBudgetMs } from "./lane-budget.ts";

export async function readsSettled(count: () => number, quietMs = 2_000) {
  let seen = count();
  let since = Date.now();
  await expect.poll(() => {
    if (count() !== seen) {
      seen = count();
      since = Date.now();
    }
    return Date.now() - since;
  }, { timeout: laneBudgetMs(30_000) }).toBeGreaterThan(quietMs);
}
