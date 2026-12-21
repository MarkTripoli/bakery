import { expect, type Locator, type Page } from "@playwright/test";

export const runTool = (page: Page): Locator =>
  page.locator('[data-ui-region="run-tool"]');

export const rawOutput = (page: Page): Locator =>
  page.locator('[data-ui-region="run-raw-output"]');

export const runDetails = (page: Page): Locator => page.locator("#run-details");

export const runState = (page: Page): Locator =>
  page.locator('[data-slot="run-state"]');

export const runStepsToggle = (page: Page): Locator =>
  page.locator('[data-slot="run-steps-toggle"]');

export const runStepRows = (page: Page): Locator =>
  page.locator('[data-ui-component="runTimeline"] > li');

export async function openRunTool(page: Page): Promise<Locator> {
  const panel = page.locator('[data-ui-region="tool-panel"]');
  const buttons = page.locator('[data-ui-region="tool-buttons"]');
  await expect(panel.or(buttons).first()).toBeVisible();
  if (await panel.count() === 0) {
    if (await buttons.getAttribute("role") === "group") {
      await buttons.getByRole("button", { name: "Run", exact: true }).click();
    } else {
      await buttons.click();
    }
  }
  await expect(panel).toBeVisible();
  if (await panel.getAttribute("data-tool") !== "run") {
    await panel.getByRole("tab", { name: "Run", exact: true }).click();
  }
  await expect(panel).toHaveAttribute("data-tool", "run");
  return runTool(page);
}

export async function openPanelTab(page: Page, name: string): Promise<Locator> {
  const panel = page.locator('[data-ui-region="tool-panel"]');
  if (await panel.count() === 0) {
    const buttons = page.locator('[data-ui-region="tool-buttons"]');
    await expect(buttons).toBeVisible();
    if (await buttons.getAttribute("role") === "group") {
      await buttons.getByRole("button", { name, exact: true }).click();
    } else {
      await buttons.click();
    }
  }
  await expect(panel).toBeVisible();
  const tab = panel.getByRole("tab", { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  return panel;
}

export async function closeTools(page: Page): Promise<void> {
  const panel = page.locator('[data-ui-region="tool-panel"]');
  if (await panel.count() === 0) return;
  await panel.getByRole("button", { name: "Close tools", exact: true }).click();
  await expect(panel).toHaveCount(0);
}

export async function backToThread(page: Page): Promise<void> {
  const sheet = page.locator(
    '[role="dialog"] [data-ui-region="tool-panel"], [role="dialog"][data-ui-region="tool-panel"]',
  );
  if (await sheet.count() > 0) await closeTools(page);
}

export async function showRunSteps(page: Page): Promise<void> {
  await backToThread(page);
  const toggle = runStepsToggle(page);
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute("aria-expanded") !== "true") {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

export async function showRunStepDetails(page: Page): Promise<void> {
  await showRunSteps(page);
  const closed = page.locator(
    '[data-ui-component="runTimeline"] > li [data-slot="collapsible-trigger"][aria-expanded="false"]',
  );
  while (await closed.count() > 0) await closed.first().click();
}
