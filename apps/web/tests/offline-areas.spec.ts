import { expect, test } from "@playwright/test";
import { goOffline } from "./helpers/go-offline.ts";
import { inboxFixture } from "./helpers/inbox-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";
import { usageFixture } from "./helpers/usage-fixture.ts";

registerPageHealth(test);

const OFFLINE_LINE = "You’re offline. This loads when the connection is back.";

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: an area first opened offline`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("a usage period nobody has read says it loads later, then loads", async ({ page, context }) => {
      await usageFixture(page);
      await page.goto("/installation/usage");
      const providers = page.getByRole("heading", { name: "By provider" });
      await expect(providers).toBeVisible();
      await goOffline(page);
      await page.getByRole("button", { name: /^Period:/ }).click();
      await page.getByRole("dialog", { name: "Period" })
        .getByText("Last 7 days", { exact: true }).click();
      const line = page.getByTestId("offline-read");
      await expect(line).toHaveText(OFFLINE_LINE);
      await expect(line.getByRole("status")).toBeVisible();
      await expect(page.getByRole("button", { name: "Period: Last 7 days" }))
        .toBeVisible();
      await expect(page.locator("main [data-ui-component=skeleton]"))
        .toHaveCount(0);
      await page.mouse.move(380, 800);
      await still(page, "offline-usage-period");
      await context.setOffline(false);
      await expect(providers).toBeVisible();
      await expect(line).toHaveCount(0);
    });
  });
}

test.describe("desktop: the bell popover first opened offline", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("says it loads later instead of drawing rows that are loading", async ({ page, context }) => {
    await inboxFixture(page);
    await page.goto("/notifications?view=mentions");
    const bell = page.getByRole("button", { name: "Notifications, 3 unread" });
    await expect(bell).toBeVisible();
    await goOffline(page);
    await bell.click();
    const popover = page.locator('[data-ui-component="notificationPopover"]');
    const line = popover.getByTestId("offline-read");
    await expect(line).toHaveText(OFFLINE_LINE);
    await expect(popover.locator("[data-ui-component=skeleton]"))
      .toHaveCount(0);
    await page.mouse.move(40, 800);
    await still(page, "offline-bell-popover");
    await context.setOffline(false);
    await expect(popover.getByText("Task 0", { exact: true })).toBeVisible();
    await expect(line).toHaveCount(0);
  });
});
