import type { Locator, Page } from "@playwright/test";

export function loadFailed(scope: Page | Locator): Locator {
  return scope.locator(
    '[data-slot="load-failed"], [data-slot="list-state"][data-state-kind="error"]:not([data-slot="load-failed"] *)',
  );
}
