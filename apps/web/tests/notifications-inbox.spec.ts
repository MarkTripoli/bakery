import { expect, test } from "@playwright/test";
import {
  inboxFixture,
  inboxRowId,
  inboxRowSelector,
} from "./helpers/inbox-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: notifications page`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });
    const rowsOf = (page: import("@playwright/test").Page) =>
      page.locator("[data-ui-component=notificationRow]");

    test("Show more adds the next rows under the ones already read", async ({ page }) => {
      await inboxFixture(page);
      await page.goto("/notifications");
      await expect(rowsOf(page)).toHaveCount(30);
      await page.getByRole("button", { name: "Show more" }).click();
      await expect(rowsOf(page)).toHaveCount(60);
      await expect(page.locator(inboxRowSelector(0))).toBeVisible();
      await page.getByRole("button", { name: "Show more" }).click();
      await expect(rowsOf(page)).toHaveCount(70);
      await expect(page.getByRole("button", { name: "Show more" })).toHaveCount(
        0,
      );
    });

    test("each card opens its item from one button, and a gone item has none", async ({ page }) => {
      await inboxFixture(page, { unavailable: [1] });
      await page.goto("/notifications");
      await expect(page.getByRole("heading", { level: 1, name: "Inbox" }))
        .toBeVisible();
      const card = page.locator(inboxRowSelector(0));
      const open = card.getByRole("link", { name: "Open task", exact: true });
      await expect(open).toHaveAttribute(
        "href",
        `/notifications?open=${inboxRowId(0)}&r=1`,
      );
      await expect(open).toHaveAccessibleDescription(/mentioned you/);
      const destination = await card.locator(
        '[data-ui-part="notificationDestination"]',
      ).innerText();
      await expect(open).toHaveAccessibleDescription(
        new RegExp(destination.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      );
      const secondary = page.getByRole("button", { name: "Mark all read" });
      for (
        const property of ["background-color", "border-top-color", "font"]
      ) {
        await expect(open).toHaveCSS(
          property,
          await secondary.evaluate(
            (element, name) => getComputedStyle(element).getPropertyValue(name),
            property,
          ),
        );
      }
      expect((await open.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await expect(page.locator(inboxRowSelector(1)).getByRole("link"))
        .toHaveCount(0);
      await expect(
        page.getByRole("button", { name: /Approve|Answer|Dismiss/ }),
      ).toHaveCount(0);
      await still(page, "notifications-cards");
    });

    test("unread headlines are heavier, and Mark all read leaving does not move the views", async ({ page }) => {
      await inboxFixture(page);
      await page.goto("/notifications");
      const weight = (state: "true" | "false") =>
        page.locator(
          `[data-appearance="card"][data-unread="${state}"] .ui-notification-row__headline`,
        ).first().evaluate((element) =>
          Number(getComputedStyle(element).fontWeight)
        );
      expect(await weight("true")).toBe(600);
      expect(await weight("false")).toBe(400);
      const views = page.getByRole("radio", { name: "Mentions" });
      const before = (await views.boundingBox())!.y;
      await page.getByRole("button", { name: "Mark all read" }).click();
      await expect(page.getByRole("button", { name: "Mark all read" }))
        .toHaveCount(0);
      expect(Math.abs((await views.boundingBox())!.y - before))
        .toBeLessThanOrEqual(1);
    });

    test("at 320px no headline is clipped", async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 800 });
      await inboxFixture(page);
      await page.goto("/notifications");
      const headlines = page.locator(".ui-notification-row__headline");
      await expect(headlines.first()).toBeVisible();
      expect(
        await headlines.evaluateAll((elements) =>
          elements.filter((element) =>
            element.scrollHeight > element.clientHeight
          ).length
        ),
      ).toBe(0);
    });

    test("a list that never loaded says the inbox could not load and offers Try again", async ({ page }) => {
      await inboxFixture(page, { failList: true });
      await page.goto("/notifications");
      await expect(page.getByRole("alert")).toContainText(
        "Your inbox could not load.",
      );
      const retry = page.getByRole("button", { name: "Try again" });
      await expect(retry).toBeVisible();
      const [block, button] = await Promise.all([
        page.getByRole("alert").boundingBox(),
        retry.boundingBox(),
      ]);
      expect(
        Math.abs(
          button!.x + button!.width / 2 - (block!.x + block!.width / 2),
        ),
      ).toBeLessThanOrEqual(1);
      const option = page.getByText("All", { exact: true });
      const [segment, label] = await Promise.all([
        option.boundingBox(),
        option.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const { x, width } = range.getBoundingClientRect();
          return { x, width };
        }),
      ]);
      expect(
        Math.abs(
          label.x + label.width / 2 - (segment!.x + segment!.width / 2),
        ),
      ).toBeLessThanOrEqual(1);
      await still(page, "notifications-load-failed");
    });

    test("marking a row read changes it and the Unread count at once", async ({ page }) => {
      const { calls } = await inboxFixture(page);
      await page.goto("/notifications");
      await expect(page.getByRole("radio", { name: "Unread (3)" }))
        .toBeVisible();
      await page.locator(inboxRowSelector(0)).getByRole("button", {
        name: "More for this notification",
      }).click();
      await page.getByRole("button", { name: "Mark read" }).click();
      await expect(page.getByRole("radio", { name: "Unread (2)" }))
        .toBeVisible();
      expect(calls.patches).toHaveLength(1);
    });

    test("the row menu has one item: Mark read on an unread row, Mark unread on a read one", async ({ page }) => {
      await inboxFixture(page);
      await page.goto("/notifications");
      await page.locator(inboxRowSelector(0)).getByRole("button", {
        name: "More for this notification",
      }).click();
      await expect(page.getByRole("button", { name: "Mark read" })).toHaveCount(
        1,
      );
      await expect(page.getByRole("button", { name: "Mark unread" }))
        .toHaveCount(0);
      await page.keyboard.press("Escape");
      await page.locator(inboxRowSelector(5)).getByRole("button", {
        name: "More for this notification",
      }).click();
      await expect(page.getByRole("button", { name: "Mark unread" }))
        .toHaveCount(
          1,
        );
      await page.mouse.move(700, 800);
      await still(page, "notifications-row-menu");
    });

    test("a row never prints an anchor: a step reads A step failed, a version reads Version 3", async ({ page }) => {
      await inboxFixture(page, { unavailable: [8] });
      await page.goto("/notifications");
      await expect(page.getByText("A step failed", { exact: true }).first())
        .toBeVisible();
      await expect(page.getByText("Task 2", { exact: true })).toBeVisible();
      await expect(page.getByText("Task 3 · Version 3")).toBeVisible();
      await expect(page.getByText("step:")).toHaveCount(0);
      await expect(page.getByText("version:")).toHaveCount(0);
      const unavailable = page.locator(inboxRowSelector(8));
      await expect(unavailable.getByText("No longer available")).toBeVisible();
      await expect(unavailable.getByText(/Version \d/)).toHaveCount(0);
      await page.mouse.move(700, 800);
      await still(page, "notifications-row-words");
    });

    test("a run Bakery stopped says why, and one out of reach only says it stopped", async ({ page }) => {
      await inboxFixture(page, {
        stopped: {
          0: "The fix and the review disagree.",
          1: "The plan needs changes. The review asked for them, so nothing was built. Read the review, then start a new run.",
          2: null,
          3: "The run ran out of working time. It had 4 days, not counting time spent waiting for a person. Start a new run to carry on.",
          4: "A step ran past its time limit. Build had 2 hours, so Bakery stopped the run. Read the step, then start a new run.",
        },
        unavailable: [2],
      });
      await page.goto("/notifications");
      await expect(page.locator(inboxRowSelector(0))).toContainText(
        "Your task stopped: The fix and the review disagree.",
      );
      await expect(page.locator(inboxRowSelector(1))).toContainText(
        "Your task stopped: The plan needs changes.",
      );
      await expect(page.locator(inboxRowSelector(1))).not.toContainText(
        "Read the review",
      );
      await expect(page.locator(inboxRowSelector(3))).toContainText(
        "Your task stopped: The run ran out of working time.",
      );
      await expect(page.locator(inboxRowSelector(3))).not.toContainText(
        "not counting time",
      );
      await expect(page.locator(inboxRowSelector(4))).toContainText(
        "Your task stopped: A step ran past its time limit.",
      );
      await expect(page.locator(inboxRowSelector(4))).not.toContainText(
        "Read the step",
      );
      const unreachable = page.locator(inboxRowSelector(2));
      await expect(unreachable).toContainText("Your task stopped");
      await expect(unreachable).not.toContainText("Your task stopped:");
      await expect(unreachable.getByText("No longer available")).toBeVisible();
      await page.mouse.move(700, 800);
      await still(page, "notifications-run-stopped");
    });

    test("a row that could not be saved says so", async ({ page }) => {
      await inboxFixture(page, { failRead: true });
      await page.goto("/notifications");
      await page.locator(inboxRowSelector(0)).getByRole("button", {
        name: "More for this notification",
      }).click();
      await page.getByRole("button", { name: "Mark read" }).click();
      await expect(page.getByText("That could not be saved. Try again."))
        .toBeVisible();
    });

    test("Mark all read offers Undo for ten seconds and Undo restores exactly what it marked", async ({ page }) => {
      const { calls } = await inboxFixture(page);
      await page.goto("/notifications");
      await page.getByRole("button", { name: "Mark all read" }).click();
      await expect(page.getByText("Marked 3 read.")).toBeVisible();
      await expect(page.getByRole("radio", { name: "Unread", exact: true }))
        .toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "notifications-undo-toast");
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(page.getByText("Restored 3 notifications to unread."))
        .toBeVisible();
      await expect(page.getByRole("radio", { name: "Unread (3)" }))
        .toBeVisible();
      expect(calls.undo).toHaveLength(1);
    });

    test("Mark all read that fails says so above the list and Try again sends it again", async ({ page }) => {
      const { calls } = await inboxFixture(page, { failMarkAll: true });
      await page.goto("/notifications");
      await expect(rowsOf(page).first()).toBeVisible();
      await page.getByRole("button", { name: "Mark all read" }).click();
      await expect(page.getByText("Could not mark all as read.")).toBeVisible();
      await expect(
        page.getByText("That could not be saved. Try again."),
      ).toHaveCount(0);
      await expect(page.getByRole("radio", { name: "Unread (3)" }))
        .toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "notifications-mark-all-failed");
      await page.getByRole("button", { name: "Try again" }).click();
      await expect.poll(() => calls.markAll.length).toBe(2);
      await expect(rowsOf(page).first()).toBeVisible();
    });

    test("with nothing unread there is no Mark all read to press", async ({ page }) => {
      await inboxFixture(page, { unread: 0 });
      await page.goto("/notifications");
      await expect(rowsOf(page).first()).toBeVisible();
      await expect(page.getByRole("button", { name: "Mark all read" }))
        .toHaveCount(0);
    });

    test("offline, the list says it may be out of date", async ({ page, context }) => {
      await inboxFixture(page);
      await page.goto("/notifications");
      await expect(rowsOf(page).first()).toBeVisible();
      await context.setOffline(true);
      await expect(
        page.getByText("You are offline. This list may be out of date."),
      ).toBeVisible({ timeout: 20000 });
    });

    test("an address with ?item= scrolls to that row and outlines it", async ({ page }) => {
      await inboxFixture(page);
      await page.goto(`/notifications?item=${inboxRowId(25)}`);
      await expect(page.locator(inboxRowSelector(25))).toBeInViewport();
      await expect(page.locator(inboxRowSelector(25))).toHaveAttribute(
        "data-highlighted",
        "true",
      );
      await expect(page.locator(inboxRowSelector(25))).not.toHaveAttribute(
        "data-highlighted",
        "true",
        { timeout: 10000 },
      );
    });

    test("times read in words from the translations", async ({ page }) => {
      await inboxFixture(page);
      await page.goto("/notifications");
      await expect(page.getByText("5 min ago").first()).toBeVisible();
      await expect(page.getByText("45 min ago").first()).toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "notifications-all");
    });

    test("an item that is gone puts Back to inbox first, with Mark read beside it", async ({ page }) => {
      const { calls } = await inboxFixture(page, { targetGone: true });
      await page.goto(`/notifications?open=${inboxRowId(0)}&r=1`);
      const back = page.getByRole("button", { name: "Back to inbox" });
      await expect(back).toBeVisible();
      const markRead = page.getByRole("button", { name: "Mark read" });
      await expect(markRead).toBeVisible();
      const [backBox, markBox] = await Promise.all([
        back.boundingBox(),
        markRead.boundingBox(),
      ]);
      expect(backBox!.x).toBeLessThan(markBox!.x);
      await still(page, "notifications-gone");
      await markRead.click();
      await expect(page.getByText("Marked read.")).toBeVisible();
      expect(calls.patches).toHaveLength(1);
    });

    test("an unknown notification in the link shows the list with a notice and drops open from the address", async ({ page }) => {
      await inboxFixture(page, { targetMissing: true });
      await page.goto(`/notifications?open=${inboxRowId(0)}&r=1`);
      await expect(
        page.getByText(
          "That notification wasn't found. It may have been removed.",
        ),
      ).toBeVisible();
      await expect(rowsOf(page).first()).toBeVisible();
      await expect.poll(() => new URL(page.url()).search).toBe("");
      await expect(page.getByRole("button", { name: "Try again" }))
        .toHaveCount(0);
      await still(page, "notifications-unknown");
      await page.reload();
      await expect(rowsOf(page).first()).toBeVisible();
      await expect(
        page.getByText(
          "That notification wasn't found. It may have been removed.",
        ),
      ).toHaveCount(0);
    });

    test("Back from an opened row returns to the rows already read, where they were", async ({ page }) => {
      await inboxFixture(page, { targetGone: true });
      await page.goto("/notifications");
      await page.getByRole("button", { name: "Show more" }).click();
      await expect(rowsOf(page)).toHaveCount(60);
      const row = page.locator(inboxRowSelector(45));
      await row.scrollIntoViewIfNeeded();
      const before = await page.evaluate(() => globalThis.scrollY);
      await row.getByRole("link").first().click();
      await expect(
        page.getByRole("button", { name: "Back to inbox" }),
      ).toBeVisible();
      await page.goBack();
      await expect(rowsOf(page)).toHaveCount(60);
      await expect(page.locator(inboxRowSelector(45))).toBeInViewport();
      const after = await page.evaluate(() => globalThis.scrollY);
      expect(Math.abs(after - before)).toBeLessThan(200);
    });
  });
}
