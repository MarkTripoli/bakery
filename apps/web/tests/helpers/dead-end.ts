import { expect, type Page } from "@playwright/test";

export async function expectBackSkipsDeadEnd(
  page: Page,
  deadEnd: RegExp,
): Promise<void> {
  await page.goBack();
  await expect(page).not.toHaveURL(deadEnd);
}
