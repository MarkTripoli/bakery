import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("rows jump, fix and hide behind one status line", async ({ page }) => {
  await page.goto(
    "/iframe.html?id=bakery-molecules-problemlist--contract&viewMode=story",
  );
  const list = page.getByTestId("problems-open");
  const jumped = page.getByTestId("problems-jumped");
  await expect(list.getByRole("status")).toHaveText(
    "Fix 2 problems to publish.",
  );
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await list.getByRole("button", { name: /^SKILL.md · line 2/ }).press("Enter");
  await expect(jumped).toHaveText("line 2");
  await list.getByRole("button", { name: "Use release-notes" }).click();
  await expect(jumped).toHaveText("fixed");
  await expect(list.getByRole("button", { name: /^Skill settings/ }))
    .toHaveCount(0);
  expect(
    (await new AxeBuilder({ page }).include("#storybook-root").analyze())
      .violations,
  ).toEqual([]);
  await list.getByRole("button", { name: "Hide list" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(0);
  await expect(list.getByRole("button", { name: "Show all (3)" }))
    .toHaveAttribute("aria-expanded", "false");
});

test("a phone keeps every word and button inside the screen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(
    "/iframe.html?id=bakery-molecules-problemlist--contract&viewMode=story",
  );
  await expect(page.getByTestId("problems-open")).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
});
