import { expect as baseExpect, type Page, test } from "@playwright/test";
import { deliveryFixture } from "./helpers/delivery-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);
const expect = baseExpect.configure({ timeout: 15_000 });

async function holdMetric(page: Page, metric: string) {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) =>
      url.pathname === "/v1/metrics" &&
      url.searchParams.get("metric") === metric,
    async (route) => {
      await held;
      await route.fallback();
    },
  );
  return release;
}

test.describe("delivery: each section loads on its own", () => {
  test("size and quality waits alone while the figures, time and chart show", async ({ page }) => {
    await deliveryFixture(page);
    const release = await holdMetric(page, "prs.changedLines");
    await page.goto("/delivery");
    await expect(page.getByTestId("delivery-quality-loading")).toBeVisible();
    await expect(page.getByTestId("delivery-figures-loading")).toHaveCount(0);
    await expect(page.getByTestId("delivery-time")).toBeVisible();
    await expect(page.getByTestId("delivery-chart")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Size and quality" }))
      .toBeVisible();
    await still(page, "delivery-quality-loading");
    release();
    await expect(page.getByTestId("delivery-quality")).toBeVisible();
    await expect(page.getByTestId("delivery-quality-loading")).toHaveCount(0);
  });

  test("the figures wait alone while size and quality and time show", async ({ page }) => {
    await deliveryFixture(page);
    const release = await holdMetric(page, "prs.closedUnmerged");
    await page.goto("/delivery");
    await expect(page.getByTestId("delivery-figures-loading")).toBeVisible();
    await expect(page.getByTestId("delivery-quality")).toBeVisible();
    await expect(page.getByTestId("delivery-time")).toBeVisible();
    await still(page, "delivery-figures-loading");
    release();
    await expect(page.getByTestId("delivery-figures-loading")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /^Pull requests merged, \d+\./ }),
    )
      .toBeVisible();
  });

  test("the time breakdown waits alone under its own heading", async ({ page }) => {
    await deliveryFixture(page);
    const release = await holdMetric(page, "tasks.leadTimeHours");
    await page.goto("/delivery");
    await expect(page.getByTestId("delivery-time-loading")).toBeVisible();
    await expect(page.getByRole("heading", { name: "How long a task took" }))
      .toBeVisible();
    release();
    await expect(page.getByTestId("delivery-time")).toBeVisible();
    await expect(page.getByTestId("delivery-time-loading")).toHaveCount(0);
  });
});
