import { expect, type Locator, type Page } from "@playwright/test";

export async function pressEscapeRepeatedly(page: Page, dialog: Locator) {
  for (let press = 0; press < 4; press += 1) {
    await page.keyboard.press("Escape");
    await page.evaluate(() =>
      new Promise((resolve) => setTimeout(resolve, 150))
    );
    await expect(dialog).toBeVisible();
  }
}
