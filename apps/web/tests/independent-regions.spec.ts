import { expect, type Page, test } from "@playwright/test";
import {
  definition,
  libraryFixture,
  type Options,
} from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { shot } from "./helpers/real-api.ts";

registerPageHealth(test);

const WORLD: Options = {
  workflows: [definition(10, "Release train"), definition(11, "Nightly audit")],
  agents: [],
};

const ORGANIZATION_ROW =
  '[data-library-id="00000000-0000-4000-8000-000000000010"]';
const BUILT_IN_ROW = "a[href='/library/built-in/fixed-coding']";

async function holdRequest(page: Page, pathname: string) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => release = resolve);
  await page.route((url) => url.pathname === pathname, async (route) => {
    await held;
    await route.fallback();
  });
  return release;
}

test.describe("independent regions", () => {
  test("a slow organization list shows its own skeleton while the built-in list already shows its rows", async ({ page }) => {
    await libraryFixture(page, WORLD);
    const release = await holdRequest(page, "/v1/workflows");
    await page.goto("/library");
    const builtIn = page.getByTestId("library-built-in");
    const own = page.getByTestId("library-organization");
    await expect(builtIn.locator(BUILT_IN_ROW)).toContainText("Fixed coding");
    await expect(page.getByTestId("library-organization-loading"))
      .toBeVisible();
    await expect(page.getByTestId("library-built-in-loading")).toHaveCount(0);
    await expect(own.locator(ORGANIZATION_ROW)).toHaveCount(0);
    await shot(page, "regions-organization-waiting");
    release();
    await expect(own.locator(ORGANIZATION_ROW)).toContainText("Release train");
    await expect(page.getByTestId("library-organization-loading"))
      .toHaveCount(0);
  });

  test("a slow built-in list shows its own skeleton while the organization list already shows its rows", async ({ page }) => {
    await libraryFixture(page, WORLD);
    const release = await holdRequest(page, "/v1/workflow-presets");
    await page.goto("/library");
    const own = page.getByTestId("library-organization");
    await expect(own.locator(ORGANIZATION_ROW)).toContainText("Release train");
    await expect(page.getByTestId("library-built-in-loading")).toBeVisible();
    await expect(page.getByTestId("library-organization-loading"))
      .toHaveCount(0);
    release();
    await expect(page.getByTestId("library-built-in").locator(BUILT_IN_ROW))
      .toContainText("Fixed coding");
    await expect(page.getByTestId("library-built-in-loading")).toHaveCount(0);
  });

  test("a section that fails says so itself and the other section keeps its rows", async ({ page }) => {
    await libraryFixture(page, WORLD);
    await page.route(
      (url) => url.pathname === "/v1/workflows",
      (route) =>
        route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({
            type: "https://bakery.example/problems/internal",
            title: "Internal error",
            status: 500,
            detail: "Internal error.",
            code: "INTERNAL_ERROR",
            retryable: true,
            requestId: "00000000-0000-4000-8000-000000000124",
            traceId: "00000000-0000-4000-8000-000000000125",
          }),
        }),
    );
    await page.goto("/library");
    const own = page.getByTestId("library-organization");
    await expect(own).toContainText("The library could not be loaded.");
    await expect(own.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(
      page.getByTestId("library-built-in").locator(BUILT_IN_ROW),
    ).toContainText("Fixed coding");
  });
});
