import type { Page } from "@playwright/test";

export async function goOffline(page: Page) {
  await page.evaluate(() =>
    addEventListener(
      "offline",
      () => {
        document.documentElement.dataset.connectionDropped = "true";
      },
      { once: true },
    )
  );
  await page.context().setOffline(true);
  await page.waitForFunction(() =>
    document.documentElement.dataset.connectionDropped === "true"
  );
}
