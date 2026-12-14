import type { Locator, Page } from "@playwright/test";

const LOAD_FAILED =
  '[data-slot="load-failed"], [data-ui-component="errorState"]';

export function loadFailed(scope: Page | Locator): Locator {
  return scope.locator(LOAD_FAILED);
}
