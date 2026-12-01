import { expect, test } from "@playwright/test";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";

const UNBROKEN_NAME = "laptop".repeat(40);
const SPACED_NAME = Array.from({ length: 30 }, () => "fingerprint reader").join(
  " ",
);

for (
  const [label, name] of [["unbroken", UNBROKEN_NAME], ["spaced", SPACED_NAME]]
) {
  test(`a ${label} long passkey name wraps in the list and never scrolls the page sideways`, async ({ page }) => {
    await mockAuthenticatedSession(page);
    await page.route(
      "**/api/auth/passkey/list-user-passkeys",
      (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify([{
            id: "passkey-long-1",
            name,
            createdAt: "2026-02-03T10:00:00.000Z",
            credentialID: "credential-long-1",
            deviceType: "multiDevice",
            backedUp: true,
            transports: "internal",
          }]),
        }),
    );
    await page.goto("/settings/security/passkeys");
    await expect(page.getByRole("list", { name: "Your passkeys" }))
      .toContainText(name.slice(0, 40));
    const widths = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth,
      window: document.documentElement.clientWidth,
    }));
    expect(widths.page).toBeLessThanOrEqual(widths.window);
    for (
      const [action, heading] of [
        [/^Rename$/, "Rename passkey"],
        [/^Remove$/, "Remove this passkey?"],
      ] as const
    ) {
      await page.goto("/settings/security/passkeys");
      await page.locator("a, button").filter({ hasText: action }).first()
        .click();
      await expect(page.getByRole("heading", { name: heading })).toBeVisible();
      const opened = await page.evaluate(() => ({
        page: document.documentElement.scrollWidth,
        window: document.documentElement.clientWidth,
      }));
      expect(opened.page).toBeLessThanOrEqual(opened.window);
    }
  });
}
