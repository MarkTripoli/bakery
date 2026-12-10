import { test } from "@playwright/test";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";
import { still } from "./helpers/stills.ts";
test("settings landing", async ({ page }) => {
  await mockAuthenticatedSession(page);
  await page.goto("/settings");
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(2000);
  await still(page, "settings-landing");
});
