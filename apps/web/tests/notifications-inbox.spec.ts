import { expect, test } from "@playwright/test";
import {
  inboxFixture,
  inboxRowId,
  inboxStream,
  inboxRowSelector,
} from "./helpers/inbox-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still, wideWindow } from "./helpers/stills.ts";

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

    test("long tab labels scroll inside the tab strip, never the page", async ({ page }) => {
      await inboxFixture(page);
      await page.goto("/notifications");
      const tabs = page.getByRole("tab");
      await expect(tabs.first()).toBeVisible();
      await page.evaluate(() => {
        for (const tab of document.querySelectorAll("[role=tab]")) {
          tab.append(" Benachrichtigungseinstellungsverwaltungsübersicht");
        }
      });
      const overflow = await page.evaluate(() =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
      );
      expect(overflow).toBeLessThanOrEqual(0);
      const last = tabs.last();
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport();
      await last.click();
      await expect(last).toHaveAttribute("aria-selected", "true");
      if (test.info().project.name === "desktop") await wideWindow(page);
      await still(page, "inbox-long-tabs");
    });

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

    test("marking a row read changes it and the Unread count at once", async ({ page }) => {
      const { calls } = await inboxFixture(page);
      await page.goto("/notifications");
      await expect(page.getByRole("tab", { name: "Unread (3)" })).toBeVisible();
      await page.locator(inboxRowSelector(0)).getByRole("button", {
        name: "Mark read",
      }).click();
      await expect(page.getByRole("tab", { name: "Unread (2)" })).toBeVisible();
      expect(calls.patches).toHaveLength(1);
    });

    test("a row's read switch says what it will do: Mark read when unread, Mark unread when read", async ({ page }) => {
      await inboxFixture(page);
      await page.goto("/notifications");
      await expect(
        page.locator(inboxRowSelector(0)).getByRole("button", {
          name: "Mark read",
        }),
      ).toHaveCount(1);
      await expect(
        page.locator(inboxRowSelector(0)).getByRole("button", {
          name: "Mark unread",
        }),
      ).toHaveCount(0);
      await expect(
        page.locator(inboxRowSelector(5)).getByRole("button", {
          name: "Mark unread",
        }),
      ).toHaveCount(1);
      await page.mouse.move(700, 800);
      await still(page, "notifications-row-switch");
    });

    test("a question waiting for the person says so on its own line", async ({ page }) => {
      await inboxFixture(page);
      await page.goto("/notifications");
      await expect(page.locator(inboxRowSelector(4))).toContainText(
        "Waiting for you",
      );
      await expect(page.locator(inboxRowSelector(1))).not.toContainText(
        "Waiting for you",
      );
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
      await expect(
        unavailable.getByText("No longer available", { exact: true }),
      ).toBeVisible();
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
      await expect(
        unreachable.getByText("No longer available", { exact: true }),
      ).toBeVisible();
      await page.mouse.move(700, 800);
      await still(page, "notifications-run-stopped");
    });

    test("a row that could not be saved says so", async ({ page }) => {
      await inboxFixture(page, { failRead: true });
      await page.goto("/notifications");
      await page.locator(inboxRowSelector(0)).getByRole("button", {
        name: "Mark read",
      }).click();
      await expect(page.getByText("That could not be saved. Try again."))
        .toBeVisible();
    });

    test("Mark all read offers Undo for ten seconds and Undo restores exactly what it marked", async ({ page }) => {
      const { calls } = await inboxFixture(page);
      await page.goto("/notifications");
      await page.getByRole("button", { name: "Mark all read" }).click();
      await expect(page.getByText("Marked 3 read.")).toBeVisible();
      await expect(page.getByRole("tab", { name: "Unread", exact: true }))
        .toBeVisible();
      await page.mouse.move(700, 700);
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(page.getByText("Restored 3 notifications to unread."))
        .toBeVisible();
      await still(page, "notifications-undo-toast");
      await expect(page.getByRole("tab", { name: "Unread (3)" })).toBeVisible();
      expect(calls.undo).toHaveLength(1);
    });

    test("Undo of Mark all read announces only the restore, never new arrivals", async ({ page }) => {
      await inboxFixture(page);
      await page.clock.install();
      await page.goto("/notifications");
      await page.getByRole("button", { name: "Mark all read" }).click();
      await expect(page.getByText("Marked 3 read.")).toBeVisible();
      await page.mouse.move(700, 700);
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(page.getByText("Restored 3 notifications to unread."))
        .toBeVisible();
      await expect(page.getByRole("tab", { name: "Unread (3)" })).toBeVisible();
      await page.clock.runFor(1200);
      await expect(page.getByText(/new notification/)).toHaveCount(0);
    });

    test("a real arrival after Undo of Mark all read is announced as 1 new notification", async ({ page }) => {
      const { rows } = await inboxFixture(page);
      const stream = await inboxStream(page);
      await page.goto("/notifications");
      await page.getByRole("button", { name: "Mark all read" }).click();
      await expect(page.getByText("Marked 3 read.")).toBeVisible();
      await page.mouse.move(700, 700);
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(page.getByRole("tab", { name: "Unread (3)" })).toBeVisible();
      rows[10].read = false;
      stream.push();
      await expect(page.getByRole("tab", { name: "Unread (4)" })).toBeVisible();
      await expect(
        page.getByRole("status").filter({ hasText: "1 new notification" }),
      ).toHaveCount(1);
    });

    test("an arrival that lands with the Undo restore is still announced as 1 new notification", async ({ page }) => {
      const { rows } = await inboxFixture(page);
      await page.goto("/notifications");
      await page.getByRole("button", { name: "Mark all read" }).click();
      await expect(page.getByText("Marked 3 read.")).toBeVisible();
      await page.mouse.move(700, 700);
      rows[10].read = false;
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(page.getByRole("tab", { name: "Unread (4)" })).toBeVisible();
      await expect(
        page.getByRole("status").filter({ hasText: "1 new notification" }),
      ).toHaveCount(1);
    });

    test("two rows about one task have checkboxes and read switches with different names", async ({ page }) => {
      await inboxFixture(page, {
        sharedTitle: { rows: [0, 1], title: "Fix login" },
      });
      await page.goto("/notifications");
      const first = page.locator(inboxRowSelector(0));
      const second = page.locator(inboxRowSelector(1));
      const firstBox = await first.getByRole("checkbox").getAttribute(
        "aria-label",
      );
      const secondBox = await second.getByRole("checkbox").getAttribute(
        "aria-label",
      );
      expect(firstBox).toMatch(/^Select: .+, Fix login$/);
      expect(secondBox).toMatch(/^Select: .+, Fix login$/);
      expect(firstBox).not.toBe(secondBox);
      const firstToggle = await first.getByRole("button", {
        name: /^Mark read: /,
      }).getAttribute("aria-label");
      const secondToggle = await second.getByRole("button", {
        name: /^Mark read: /,
      }).getAttribute("aria-label");
      expect(firstToggle).not.toBe(secondToggle);
    });

    test("the focused list panel shows a focus ring", async ({ page }) => {
      await inboxFixture(page);
      await page.goto("/notifications");
      const panel = page.getByRole("tabpanel");
      await expect(page.locator(inboxRowSelector(0))).toBeVisible();
      const unreadTab = page.getByRole("tab", { name: "Unread (3)" });
      const markAllRead = page.getByRole("button", { name: "Mark all read" });
      await unreadTab.focus();
      await expect(unreadTab).toHaveAttribute("aria-selected", "true");
      await expect(page.locator(inboxRowSelector(0))).toBeVisible();
      await expect(markAllRead).toBeVisible();
      await unreadTab.focus();
      await page.keyboard.press("Tab");
      if (
        await markAllRead.evaluate((element) =>
          element === globalThis.document.activeElement
        )
      ) {
        await page.keyboard.press("Tab");
      }
      await expect(panel).toBeFocused();
      const ring = await panel.evaluate((element) => {
        const style = globalThis.getComputedStyle(element);
        return { outline: style.outlineStyle, shadow: style.boxShadow };
      });
      expect(ring.outline !== "none" || ring.shadow !== "none").toBe(true);
      await still(page, "notifications-panel-focus");
    });

    const bulk = (page: import("@playwright/test").Page) =>
      page.getByRole("toolbar", { name: "Selected notifications" });

    const tick = async (
      page: import("@playwright/test").Page,
      ...rows: number[]
    ) => {
      for (const row of rows) {
        await page.getByRole("checkbox", {
          name: new RegExp(`^Select: .+, Task ${row}$`),
        })
          .check();
      }
    };

    test("ticking rows swaps the filter for a bar that says how many are selected", async ({ page }) => {
      await inboxFixture(page);
      await page.goto("/notifications");
      await expect(rowsOf(page).first()).toBeVisible();
      await expect(
        page.getByRole("checkbox", { name: "Select all notifications" }),
      )
        .not.toBeChecked();
      await tick(page, 0, 1, 2);
      await expect(page.getByText("3 selected").locator("visible=true"))
        .toBeVisible();
      await expect(
        page.getByRole("toolbar", { name: "Selected notifications" }),
      )
        .toBeVisible();
      await expect(page.locator(inboxRowSelector(1))).toHaveAttribute(
        "data-selected",
        "true",
      );
      await expect(bulk(page).getByRole("button", { name: "Mark unread" }))
        .toBeDisabled();
      await expect(bulk(page).getByRole("button", { name: "Mark read" }))
        .toBeEnabled();
      await page.mouse.move(700, 880);
      await still(page, "notifications-selected");
    });

    test("ticking a row does not open it", async ({ page }) => {
      await inboxFixture(page);
      await page.goto("/notifications");
      await tick(page, 0);
      await expect(page).toHaveURL(/\/notifications$/);
    });

    test("Mark read on three ticked rows is one request, one toast, and Undo puts them back", async ({ page }) => {
      const { calls } = await inboxFixture(page);
      await page.goto("/notifications");
      await tick(page, 0, 1, 2);
      await bulk(page).getByRole("button", { name: "Mark read" }).click();
      await expect(page.getByText("Marked 3 read.")).toBeVisible();
      await expect(page.getByRole("tab", { name: "Unread", exact: true }))
        .toBeVisible();
      expect(calls.readMany).toHaveLength(1);
      expect(calls.readMany[0].read).toBe(true);
      expect(calls.readMany[0].ids).toHaveLength(3);
      await expect(
        page.getByRole("toolbar", { name: "Selected notifications" }),
      )
        .toHaveCount(0);
      await page.mouse.move(700, 700);
      await still(page, "notifications-bulk-toast");
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(page.getByText("Restored 3 notifications to unread."))
        .toBeVisible();
      await expect(page.getByRole("tab", { name: "Unread (3)" })).toBeVisible();
      expect(calls.undo).toHaveLength(1);
    });

    test("Mark unread on read rows says Marked 3 unread and Undo restores them to read", async ({ page }) => {
      const { calls } = await inboxFixture(page);
      await page.goto("/notifications");
      await tick(page, 5, 6, 7);
      await expect(bulk(page).getByRole("button", { name: "Mark read" }))
        .toBeDisabled();
      await bulk(page).getByRole("button", { name: "Mark unread" }).click();
      await expect(page.getByText("Marked 3 unread.")).toBeVisible();
      await expect(page.getByRole("tab", { name: "Unread (6)" })).toBeVisible();
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(page.getByText("Restored 3 notifications to read."))
        .toBeVisible();
      await expect(page.getByRole("tab", { name: "Unread (3)" })).toBeVisible();
      expect(calls.readMany).toHaveLength(1);
    });

    test("select all ticks every loaded row, shows a partial box for some, and Escape clears", async ({ page }) => {
      await inboxFixture(page);
      await page.goto("/notifications");
      const all = page.getByRole("checkbox", {
        name: "Select all notifications",
      });
      await tick(page, 0);
      await expect(all).toHaveAttribute("aria-checked", "mixed");
      await all.check();
      await expect(page.getByText("30 selected").locator("visible=true"))
        .toBeVisible();
      await page.mouse.move(700, 880);
      await still(page, "notifications-all-selected");
      await page.keyboard.press("Escape");
      await expect(
        page.getByRole("toolbar", { name: "Selected notifications" }),
      )
        .toHaveCount(0);
      await expect(all).not.toBeChecked();
    });

    test("Show more keeps the selection, and on a phone a new filter clears it", async ({ page }) => {
      await inboxFixture(page);
      await page.goto("/notifications");
      await tick(page, 0, 1);
      await page.getByRole("button", { name: "Show more" }).click();
      await expect(rowsOf(page)).toHaveCount(60);
      await expect(page.getByText("2 selected").locator("visible=true"))
        .toBeVisible();
      if (viewport.name === "phone") {
        await page.getByRole("tab", { name: "Mentions" }).click();
        await expect(bulk(page)).toHaveCount(0);
      }
    });

    test("a bulk change that fails says so and keeps the rows ticked", async ({ page }) => {
      await inboxFixture(page, { failReadMany: true });
      await page.goto("/notifications");
      await tick(page, 0, 1, 2);
      await bulk(page).getByRole("button", { name: "Mark read" }).click();
      await expect(
        page.getByText("Couldn't mark 3 notifications read. Try again."),
      ).toBeVisible();
      await expect(page.getByText("3 selected").locator("visible=true"))
        .toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "notifications-bulk-failed");
    });

    test("offline, the bulk buttons are disabled", async ({ page, context }) => {
      await inboxFixture(page);
      await page.goto("/notifications");
      await tick(page, 0, 1);
      await context.setOffline(true);
      await expect(bulk(page).getByRole("button", { name: "Mark read" }))
        .toBeDisabled({ timeout: 20000 });
      await expect(bulk(page).getByRole("button", { name: "Mark unread" }))
        .toBeDisabled();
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
      await expect(page.getByRole("tab", { name: "Unread (3)" })).toBeVisible();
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
      await expect(page.getByText("5 min ago").locator("visible=true").first())
        .toBeVisible();
      await expect(page.getByText("45 min ago").locator("visible=true").first())
        .toBeVisible();
      await page.mouse.move(700, 700);
      await still(page, "notifications-all");
    });

    test("an item that is gone puts Back to notifications first, with Mark read beside it", async ({ page }) => {
      const { calls } = await inboxFixture(page, { targetGone: true });
      await page.goto(`/notifications?open=${inboxRowId(0)}&r=1`);
      const back = page.getByRole("button", { name: "Back to notifications" });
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
        page.getByRole("button", { name: "Back to notifications" }),
      ).toBeVisible();
      await page.goBack();
      await expect(rowsOf(page)).toHaveCount(60);
      await expect(page.locator(inboxRowSelector(45))).toBeInViewport();
      const after = await page.evaluate(() => globalThis.scrollY);
      expect(Math.abs(after - before)).toBeLessThan(200);
    });

    for (
      const opening of [
        {
          how: "click",
          open: (link: import("@playwright/test").Locator) => link.click(),
        },
        {
          how: "Enter",
          open: async (link: import("@playwright/test").Locator) => {
            await link.focus();
            await link.press("Enter");
          },
        },
      ]
    ) {
      test(`opening an unread row by ${opening.how} lands on its page and marks it read`, async ({ page }) => {
        const { calls, rows } = await inboxFixture(page);
        await page.route(/\/v1\/tasks\/[0-9a-f-]{36}$/, () => {});
        await page.goto("/notifications");
        await expect(page.getByRole("tab", { name: "Unread (3)" }))
          .toBeVisible();
        await opening.open(
          page.locator(inboxRowSelector(0)).getByRole("link").first(),
        );
        await expect(page).toHaveURL(/\/tasks\//);
        await expect.poll(() => rows[0]!.read).toBe(true);
        expect(calls.patches).toEqual([
          expect.objectContaining({ read: true }),
        ]);
        await page.goBack();
        await expect(page.getByRole("tab", { name: "Unread (2)" }))
          .toBeVisible();
        await expect(page.locator(inboxRowSelector(0))).toHaveAttribute(
          "data-unread",
          "false",
        );
      });
    }

    test("opening a row whose read save fails still lands and leaves it unread", async ({ page }) => {
      const { calls } = await inboxFixture(page, { failRead: true });
      await page.route(/\/v1\/tasks\/[0-9a-f-]{36}$/, () => {});
      await page.goto("/notifications");
      await page.locator(inboxRowSelector(0)).getByRole("link").first()
        .click();
      await expect(page).toHaveURL(/\/tasks\//);
      await expect.poll(() => calls.patches.length).toBe(1);
      await page.goBack();
      await expect(page.getByRole("tab", { name: "Unread (3)" }))
        .toBeVisible();
      await expect(page.getByText("could not be saved")).toHaveCount(0);
      await expect(page.locator(inboxRowSelector(0))).toHaveAttribute(
        "data-unread",
        "true",
      );
    });

    test("the title counts the unread things that need you", async ({ page }) => {
      await inboxFixture(page);
      await page.goto("/notifications");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "3 things need you",
      );
    });

    test("with nothing unread the title says nothing needs you", async ({ page }) => {
      await inboxFixture(page, { unread: 0 });
      await page.goto("/notifications");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "Nothing needs you",
      );
    });

    test("before the count answers the title reads Inbox", async ({ page }) => {
      await inboxFixture(page);
      await page.route("**/v1/notifications/count*", () => {});
      await page.goto("/notifications");
      await expect(rowsOf(page).first()).toBeVisible();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Inbox");
    });
  });
}
