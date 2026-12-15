import type { Locator, Page } from "@playwright/test";

const SHELL_LOAD_FAILED = '[data-slot="load-failed"]';
const LEGACY_ERROR_STATE = '[data-ui-component="errorState"]';

export function loadFailed(scope: Page | Locator): Locator {
  return scope.locator(SHELL_LOAD_FAILED);
}

export function anyLoadFailure(scope: Page | Locator): Locator {
  return scope.locator(`${SHELL_LOAD_FAILED}, ${LEGACY_ERROR_STATE}`);
}
