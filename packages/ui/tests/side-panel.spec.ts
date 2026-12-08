import { expect, test } from "@playwright/test";
import { openRuntimeFixture } from "./storybook-harness.ts";

test("a side panel stays inside a column narrower than its saved width", async ({ page }) => {
  await openRuntimeFixture(
    page,
    "bakery-molecules-sidepanel--contract",
    "phone-light-coarse",
    [],
  );
  const column = (await page.locator(".ui-story-panes").boundingBox())!;
  expect(column.x + column.width).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
  for (const panel of await page.getByRole("complementary").all()) {
    const box = (await panel.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(column.x + column.width + 1);
  }
});
