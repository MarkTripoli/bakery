import { expect, type Page } from "@playwright/test";

const PHONE_MAX_WIDTH = 743;

const stepPanel = (page: Page) => page.locator("#editor-step-panel");

const onPhone = (page: Page) =>
  (page.viewportSize()?.width ?? 0) <= PHONE_MAX_WIDTH;

export async function openStepSheet(page: Page): Promise<void> {
  if (!onPhone(page) || await stepPanel(page).isVisible()) return;
  await page.getByTestId("editor-step-bar").click();
  await expect(stepPanel(page)).toBeVisible();
  await stepPanel(page).evaluate(async (panel) => {
    const sheet = panel.closest("[data-slot='sheet-content']") ?? panel;
    await Promise.all(
      sheet.getAnimations({ subtree: true }).map((motion) => motion.finished),
    );
  });
}

export async function selectStep(page: Page, id: string): Promise<void> {
  await page.locator(`[data-card='${id}']`).getByRole("button").first()
    .click();
  await openStepSheet(page);
}

export async function closeStepSheet(page: Page): Promise<void> {
  if (!onPhone(page) || !(await stepPanel(page).isVisible())) return;
  await page.keyboard.press("Escape");
  await expect(stepPanel(page)).toBeHidden();
}
