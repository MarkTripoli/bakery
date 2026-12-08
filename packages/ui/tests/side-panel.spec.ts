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
  await expect(page.getByRole("button", { name: /^Minimize/ })).toHaveCount(3);
  await page.getByRole("separator", { name: /Resize Task details/ }).press(
    "Enter",
  );
  await expect(page.getByRole("separator")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Show Task details" }))
    .toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("separator")).toHaveCount(3);
  const open = page.getByRole("complementary").first();
  const textStart = (text: string) =>
    open.getByText(text).evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().x;
    });
  expect(await textStart("Task details")).toBeCloseTo(
    await textStart("Plan revision 3 needs your approval."),
    0,
  );
  const strip = (await page.getByRole("complementary").last().boundingBox())!;
  const rem = await page.locator(".ui-side-panel").first().evaluate((panel) =>
    parseFloat(getComputedStyle(document.documentElement).fontSize) *
    (parseFloat(getComputedStyle(panel).getPropertyValue("--ui-scale")) || 1)
  );
  expect(Math.abs(strip.width - 2.25 * rem)).toBeLessThanOrEqual(3);
});

test("a drag resizes, restore returns the width and the button stays put", async ({ page }) => {
  await openPanels(page, "desktop-light-fine");
  const grip = page.getByRole("separator", { name: /Resize Task details/ });
  const box = (await grip.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 70, box.y + 100, {
    steps: 5,
  });
  await page.mouse.up();
  await expect(grip).not.toHaveAttribute("aria-valuenow", "23");
  const dragged = (await grip.getAttribute("aria-valuenow"))!;
  expect(Number(dragged)).toBeGreaterThan(27);
  const panel = page.getByRole("complementary", { name: "Task details" });
  const toggleInset = async (name: string) => {
    const outer = (await panel.boundingBox())!;
    const button = (await page.getByRole("button", { name }).boundingBox())!;
    return outer.x + outer.width - (button.x + button.width);
  };
  const open = await toggleInset("Minimize Task details");
  await page.getByRole("button", { name: "Minimize Task details" }).click();
  expect(await toggleInset("Show Task details")).toBeCloseTo(open, 0);
  await page.getByRole("button", { name: "Show Task details" }).click();
  await expect(grip).toHaveAttribute("aria-valuenow", dragged);
});

test("a stored width outside the limits is drawn at the limit", async ({ page }) => {
  await openPanels(page, "desktop-light-fine");
  await expect(page.getByRole("separator", { name: /Resize Widest/ }))
    .toHaveAttribute("aria-valuenow", "32");
});

test("narrow screens drop the grips and ignore the saved width", async ({ page }) => {
  await openPanels(page, "phone-light-coarse");
  await expect(page.getByRole("complementary")).toHaveCount(4);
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
