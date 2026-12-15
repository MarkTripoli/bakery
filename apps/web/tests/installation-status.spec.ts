import { expect, test } from "@playwright/test";
import { registerPageHealth } from "./helpers/page-health.ts";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

const READY = {
  service: "bakery-server",
  state: "degraded",
  version: "0.9.0",
  dependencies: [
    { name: "database", state: "ok", reason: "AVAILABLE" },
    { name: "postgres", state: "ok", reason: "AVAILABLE" },
    { name: "queue", state: "degraded", reason: "slow" },
    {
      name: "object-storage",
      state: "unavailable",
      reason: "DEPENDENCY_UNAVAILABLE",
    },
  ],
};

type Answer = "ready" | "empty" | "failing" | "held";

async function statusFixture(
  page: import("@playwright/test").Page,
  answer: Answer,
) {
  await mockAuthenticatedSession(page);
  await page.route("**/health/ready", (route) => {
    if (answer === "held") return Promise.resolve();
    if (answer === "failing") {
      return route.fulfill({
        status: 500,
        contentType: "application/problem+json",
        body: JSON.stringify({
          type: "about:blank",
          title: "Unknown",
          status: 500,
          code: "UNKNOWN",
          requestId: "00000000-0000-4000-8000-000000000001",
          traceId: "0123456789abcdef0123456789abcdef",
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        answer === "empty" ? { ...READY, dependencies: [] } : READY,
      ),
    });
  });
}

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: service status`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("each dependency says its state, and Check again is beside the title", async ({ page }) => {
      await statusFixture(page, "ready");
      await page.goto("/installation/status");
      await expect(
        page.getByRole("heading", { name: "Service status", level: 1 }),
      )
        .toBeVisible();
      await expect(page.getByTestId("health-ready")).toBeVisible();
      await expect(page.locator("[data-dependency]")).toHaveCount(3);
      await expect(page.getByText("object-storage")).toHaveCount(0);
      await expect(page.locator('[data-dependency="object-storage"]'))
        .toContainText("Object storage");
      await expect(page.locator('[data-dependency="queue"]')).toContainText(
        "Queue",
      );
      await expect(page.locator('[data-dependency="database"]')).toContainText(
        "Database",
      );
      await expect(page.getByText("Postgres")).toHaveCount(0);
      await expect(page.getByText("AVAILABLE", { exact: true })).toHaveCount(0);
      await expect(page.locator('[data-dependency="object-storage"]'))
        .toContainText("Bakery cannot reach it.");
      await expect(page.locator('[data-dependency="queue"]'))
        .toContainText("Something is wrong with it. Check the server logs.");
      await expect(page.getByRole("button", { name: "Check again" }))
        .toBeVisible();
      await expect(
        page.locator('a[href="/installation/status"][aria-current="page"]')
          .first(),
      ).toHaveAttribute("aria-current", "page");
      await page.mouse.move(5, 5);
      await still(page, "status-ready");
    });

    test("no dependencies is said, not an empty table", async ({ page }) => {
      await statusFixture(page, "empty");
      await page.goto("/installation/status");
      await expect(page.getByTestId("health-ready")).toBeVisible();
      await expect(page.getByText("Object storage")).toHaveCount(0);
      await page.mouse.move(5, 5);
      await still(page, "status-empty");
    });

    test("while the read is in flight rows stand in", async ({ page }) => {
      await statusFixture(page, "held");
      await page.goto("/installation/status");
      await expect(page.getByTestId("health-loading")).toBeVisible();
      await page.mouse.move(5, 5);
      await still(page, "status-loading");
    });

    test("a failed read offers Check again", async ({ page }) => {
      await statusFixture(page, "failing");
      await page.goto("/installation/status");
      await expect(page.getByTestId("health-error")).toBeVisible();
      await expect(page.getByRole("button", { name: "Check again" }))
        .toBeVisible();
      await page.mouse.move(5, 5);
      await still(page, "status-failed");
    });

    test("an unknown dependency gets a title-cased name", async ({ page }) => {
      await mockAuthenticatedSession(page);
      await page.route("**/health/ready", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ...READY,
            dependencies: [{
              name: "search-index",
              state: "ok",
              reason: "AVAILABLE",
            }],
          }),
        }));
      await page.goto("/installation/status");
      await expect(page.locator('[data-dependency="search-index"]'))
        .toContainText("Search index");
    });

    test("the old /status address lands on Service status", async ({ page }) => {
      await statusFixture(page, "ready");
      await page.goto("/status");
      await expect(page).toHaveURL(/\/installation\/status$/);
      await expect(
        page.getByRole("heading", { name: "Service status", level: 1 }),
      )
        .toBeVisible();
    });
  });
}
