import { expect, type Locator, type Page } from "@playwright/test";

export async function expectOpensInTaskPanel(
  page: Page,
  link: Locator,
  fullPage?: string,
): Promise<Locator> {
  const before = new URL(page.url()).pathname;
  expect(before).toMatch(/^\/tasks\/[^/]+$/);
  await link.click();
  const detail = page.locator('[data-ui-region="panel-detail"]');
  await expect(detail).toBeVisible();
  if (fullPage !== undefined) {
    await expect(detail.locator('[data-slot="open-full-page"]'))
      .toHaveAttribute("href", fullPage);
  }
  expect(new URL(page.url()).pathname).toBe(before);
  return detail;
}
