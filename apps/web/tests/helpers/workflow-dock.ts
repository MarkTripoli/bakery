import type { Page } from "@playwright/test";

export const onPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 744;

export async function openDraftHistory(page: Page) {
  if (onPhone(page)) {
    await page.getByTestId("editor-dock-card").click();
    await page.getByTestId("editor-versions-sheet")
      .getByRole("button", { name: "History", exact: true }).click();
    return;
  }
  await page.getByTestId("editor-dock")
    .getByRole("button", { name: "History", exact: true }).click();
}
