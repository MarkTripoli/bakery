import { expect, test } from "@playwright/test";
import { goOffline } from "./helpers/go-offline.ts";
import { inboxFixture } from "./helpers/inbox-fixture.ts";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";
import { usageFixture } from "./helpers/usage-fixture.ts";

registerPageHealth(test);

const OFFLINE_LINE = "You’re offline. This loads when the connection is back.";
const STAMP = "2026-10-01T00:00:00.000Z";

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

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: the organization chooser during its first read`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("swaps its loading rows for the offline line, then lists", async ({ page, context }) => {
      await mockAuthenticatedSession(page);
      const { promise: released, resolve: release } = Promise.withResolvers<
        void
      >();
      await page.route(
        (url) => url.pathname === "/v1/organizations",
        async (route) => {
          await released;
          await route.fulfill({
            json: {
              items: [{
                id: MOCK_ORGANIZATION_ID,
                name: "Fixture organization",
                slug: "fixture-organization",
                logo: null,
                defaultLocale: null,
                metadata: {},
                createdAt: STAMP,
                updatedAt: STAMP,
                version: 1,
                role: "admin",
              }],
              nextCursor: null,
            },
          });
        },
      );
      await page.goto("/organizations");
      const rows = page.getByTestId("organizations-loading");
      await expect(rows).toBeVisible();
      await goOffline(page);
      const line = page.getByTestId("offline-read");
      await expect(line).toHaveText(OFFLINE_LINE);
      await expect(page.locator("main [data-ui-component=skeleton]"))
        .toHaveCount(0);
      await expect(
        page.getByRole("heading", { name: "Where are we working?" }),
      ).toBeVisible();
      await page.emulateMedia({ colorScheme: "dark" });
      const art = page.locator('[data-ui-component="logoMark"] img:visible')
        .first();
      await expect(art).toHaveAttribute("data-logo-variant", "color-dark");
      await expect.poll(() =>
        art.evaluate((image: HTMLImageElement) => image.naturalWidth)
      ).toBeGreaterThan(0);
      await page.emulateMedia({ colorScheme: "light" });
      await page.mouse.move(8, 8);
      await still(page, "offline-organizations");
      await context.setOffline(false);
      release();
      await expect(page.getByText("Fixture organization", { exact: true }))
        .toBeVisible();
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
