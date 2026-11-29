import { expect, test } from "@playwright/test";
import { IDS, skillsFixture } from "./helpers/skills-fixture.ts";

test.use({ viewport: { width: 1440, height: 900 } });

test("harness: turn-off dialog with no organization in scope", async ({ page }) => {
  await skillsFixture(page);
  await page.goto("/zz-harness.html?skill=" + IDS.houseStyle);
  await page.getByRole("button", { name: /More/ }).click({ timeout: 60000 });
  await page.getByRole("dialog", { name: /More actions for/ }).getByRole("button", { name: "Turn off" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByText("Turn off House style?")).toBeVisible();
  await page.evaluate(() => (globalThis as unknown as { dropOrganization: () => void }).dropOrganization());
  await page.waitForTimeout(2000);
  await page.screenshot({ path: process.env.STILL });
  await expect(dialog.getByText("Bakery could not check what uses it.")).toBeVisible();
});
