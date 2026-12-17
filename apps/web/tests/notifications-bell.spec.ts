import { expect, type Page, test } from "@playwright/test";
import {
  INBOX_PRINCIPAL_ID,
  inboxFixture,
  inboxStream,
} from "./helpers/inbox-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";

registerPageHealth(test);

const inboxLink = (page: Page) =>
  page.locator('[data-slot="shell-sidebar"]').getByRole("link", {
    name: /^Inbox/,
  });

test.describe("desktop: unread count on Inbox", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the badge reads 99+ from 100 and the name keeps the true count", async ({ page }) => {
    await inboxFixture(page, { total: 120, unread: 100 });
    await page.goto("/notifications");
    await expect(inboxLink(page)).toHaveAccessibleName("Inbox 100 unread");
    await expect(inboxLink(page)).toContainText("99+");
  });

  test("at 99 unread the badge reads 99 exactly", async ({ page }) => {
    await inboxFixture(page, { total: 120, unread: 99 });
    await page.goto("/notifications");
    await expect(inboxLink(page)).toHaveAccessibleName("Inbox 99 unread");
    await expect(inboxLink(page)).not.toContainText("+");
  });

  test("a count that cannot load says so instead of looking like zero", async ({ page }) => {
    await inboxFixture(page);
    await page.route(
      /\/v1\/notifications\/count/,
      (route) => route.fulfill({ status: 403, body: "" }),
    );
    await page.goto("/notifications");
    await expect(inboxLink(page)).toHaveAccessibleName(
      "Inbox Unread count unavailable",
    );
  });

  test("with nothing unread Inbox carries no count", async ({ page }) => {
    await inboxFixture(page, { unread: 0 });
    const counted = page.waitForResponse(/\/v1\/notifications\/count/);
    await page.goto("/notifications");
    await counted;
    await expect(inboxLink(page)).toHaveAccessibleName("Inbox");
  });

  test("a notifications.inbox_changed signal updates the count and the list without a reload, and says so", async ({ page }) => {
    const { rows } = await inboxFixture(page);
    const stream = await inboxStream(page);
    await page.goto("/notifications");
    await expect(page.getByRole("tab", { name: "Unread (3)" })).toBeVisible();
    await expect(inboxLink(page)).toHaveAccessibleName("Inbox 3 unread");
    expect(stream.subscribes[0]?.scopes).toEqual([
      { type: "inbox", id: INBOX_PRINCIPAL_ID },
    ]);
    rows[10].read = false;
    stream.push();
    await expect(page.getByRole("tab", { name: "Unread (4)" })).toBeVisible();
    await expect(inboxLink(page)).toHaveAccessibleName("Inbox 4 unread");
    await expect(
      page.getByRole("status").filter({ hasText: "1 new notification" }),
    ).toHaveCount(1);
  });
});

test.describe("phone: Inbox tab", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the Inbox tab opens the inbox without reloading the app", async ({ page }) => {
    await inboxFixture(page);
    await page.goto("/tasks");
    await page.evaluate(() => {
      (globalThis as unknown as { keep: boolean }).keep = true;
    });
    await page.locator('[data-slot="bottom-nav"]')
      .getByRole("link", { name: /^Inbox/ }).click();
    await expect(page).toHaveURL(/\/notifications$/);
    expect(
      await page.evaluate(() =>
        (globalThis as unknown as { keep?: boolean }).keep
      ),
    ).toBe(true);
  });
});
