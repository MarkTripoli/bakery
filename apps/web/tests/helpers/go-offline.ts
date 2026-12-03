import type { Page } from "@playwright/test";

export function followInApp(page: Page, path: string) {
  return page.evaluate((to) => {
    history.pushState({}, "", to);
    dispatchEvent(new PopStateEvent("popstate"));
  }, path);
}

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
