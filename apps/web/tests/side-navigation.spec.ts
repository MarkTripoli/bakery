import { expect, type Page, test } from "@playwright/test";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
  mockUserPreferences,
} from "./helpers/mock-session.ts";

async function signedIn(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockAuthenticatedSession(page);
  await page.addInitScript(
    (id) => localStorage.setItem("bakery.organization.lastSelected.v1", id),
    MOCK_ORGANIZATION_ID,
  );
}

const grip = (page: Page) =>
  page.getByRole("separator", { name: "Resize the navigation" });

test("the navigation keeps the width a person drags it to", async ({ page }) => {
  await signedIn(page);
  const saved: unknown[] = [];
  await mockUserPreferences(page, {}, (body) => saved.push(body.panes));
  await page.goto("/settings/sessions");
  await expect(grip(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await grip(page).press("End");
  await expect(grip(page)).toHaveAttribute("aria-valuenow", "20");
  await expect.poll(() => saved.at(-1)).toEqual([
    { pane: "nav", width: 20, minimized: false },
  ]);
  await page.evaluate(() => localStorage.removeItem("bakery.pane.nav"));
  await page.reload();
  await expect(grip(page)).toHaveAttribute("aria-valuenow", "20");
});

test("the saved width wins over this browser's cache", async ({ page }) => {
  await signedIn(page);
  await page.addInitScript(() =>
    localStorage.setItem(
      "bakery.pane.nav",
      JSON.stringify({ width: 12, minimized: false }),
    )
  );
  await mockUserPreferences(page, {
    panes: [{ pane: "nav", width: 18, minimized: false }],
  });
  await page.goto("/settings/sessions");
  await expect(grip(page)).toHaveAttribute("aria-valuenow", "18");
});

test("Enter on the grip minimizes and leaves focus on the way back", async ({ page }) => {
  await signedIn(page);
  await page.goto("/settings/sessions");
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await grip(page).press("Enter");
  await expect(grip(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Expand sidebar" }))
    .toBeFocused();
});
