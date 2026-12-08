import { expect, type Page, test } from "@playwright/test";
import { openRuntimeFixture } from "./storybook-harness.ts";

function openPanels(page: Page, context: string) {
  return openRuntimeFixture(
    page,
    "bakery-molecules-sidepanel--contract",
    context,
    [],
  );
}

test("panels beside the content offer a grip and a minimize button", async ({ page }) => {
  await openPanels(page, "desktop-light-fine");
  await expect(page.getByRole("separator")).toHaveCount(3);
  await expect(page.getByRole("button", { name: /^Minimize/ })).toHaveCount(2);
});

test("narrow screens drop the grips and ignore the saved width", async ({ page }) => {
  await openPanels(page, "phone-light-coarse");
  await expect(page.getByRole("complementary")).toHaveCount(3);
  await expect(page.getByRole("separator")).toHaveCount(0);
  await expect(page.getByRole("button")).toHaveCount(0);
  const column = (await page.locator(".ui-story-panes").boundingBox())!;
  expect(column.x + column.width).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
  for (const panel of await page.getByRole("complementary").all()) {
    expect((await panel.boundingBox())!.width).toBeCloseTo(column.width, 0);
    await expect(panel.getByText("Plan revision 3 needs your approval."))
      .toBeVisible();
  }
});
