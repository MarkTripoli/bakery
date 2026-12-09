import { expect, type Page, test } from "@playwright/test";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { shot } from "./helpers/real-api.ts";

registerPageHealth(test);

const organization = {
  id: MOCK_ORGANIZATION_ID,
  name: "Fixture Org",
  slug: "fixture-org",
  logo: null,
  defaultLocale: null,
  metadata: {},
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: 1,
  role: "admin",
};

async function slowOrganizations(page: Page, delayMs: number) {
  await page.route("**/v1/organizations", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [organization], nextCursor: null }),
    });
  });
}

async function slowInstallationStatus(page: Page, delayMs: number) {
  await page.route("**/v1/installation/status", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ bootstrapped: true }),
    });
  });
}

const skeleton = (page: Page) =>
  page.locator('[data-ui-component="pageSkeleton"]');
const loadingScreen = (page: Page) =>
  page.locator('[data-ui-component="loadingScreen"]');

const layouts = [
  { path: "/machines", variant: "table" },
  { path: "/machines/m-1", variant: "detail" },
  { path: "/settings/profile", variant: "settings" },
  { path: "/tasks/t-1", variant: "task" },
] as const;

test.describe("loading states", () => {
  for (const layout of layouts) {
    test(`a slow ${layout.path} waits as a ${layout.variant} skeleton in the shell`, async ({ page }) => {
      await mockAuthenticatedSession(page);
      await slowOrganizations(page, 1500);
      await page.goto(layout.path);
      await expect(skeleton(page)).toBeVisible();
      await expect(skeleton(page)).toHaveAttribute(
        "data-variant",
        layout.variant,
      );
      await expect(skeleton(page)).toHaveAccessibleName("Loading");
      await expect(loadingScreen(page)).toHaveCount(0);
      await shot(page, `loading-skeleton-${layout.variant}`);
    });
  }

  test("a skeleton keeps the page's own title, and the title does not move when the page arrives", async ({ page }) => {
    await mockAuthenticatedSession(page);
    await page.route("**/v1/me/profile", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          principalId: "00000000-0000-4000-8000-000000000001",
          name: "Alex Morgan",
          firstName: "Alex",
          lastName: "Morgan",
          title: null,
          image: null,
          email: "alex.morgan@example.com",
          emailVerified: true,
          version: 3,
          updatedAt: "2026-01-02T00:00:00.000Z",
        }),
      }));
    await slowOrganizations(page, 1500);
    await page.goto("/settings/profile");
    await expect(skeleton(page)).toBeVisible();
    const waiting = skeleton(page).getByRole("heading", {
      name: "Profile",
      level: 1,
    });
    await expect(waiting).toBeVisible();
    const before = (await waiting.boundingBox())!.y;
    await expect(page.getByLabel("Display name")).toBeVisible();
    await expect(skeleton(page)).toHaveCount(0);
    const after =
      (await page.getByRole("heading", { name: "Profile", level: 1 })
        .boundingBox())!.y;
    expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
  });

  test("a list skeleton shows the list's title and line, and a record page holds a place for its name", async ({ page }) => {
    await mockAuthenticatedSession(page);
    await slowOrganizations(page, 1500);
    await page.goto("/machines");
    await expect(skeleton(page)).toBeVisible();
    await expect(
      skeleton(page).getByRole("heading", {
        name: "Machines",
        level: 1,
      }),
    ).toBeVisible();
    await expect(skeleton(page)).toContainText(
      "The computers that run your agents.",
    );
    const record = await page.context().newPage();
    await mockAuthenticatedSession(record);
    await slowOrganizations(record, 1500);
    await record.goto("/machines/m-1");
    await expect(skeleton(record)).toBeVisible();
    await expect(skeleton(record).locator(".ui-page-skeleton__title"))
      .toBeVisible();
    await expect(skeleton(record).getByRole("heading")).toHaveCount(0);
  });

  test("on a phone the top bar names the area while a task page waits", async ({ page }) => {
    const size = page.viewportSize();
    test.skip(size === null || size.width > 743, "phone only");
    await mockAuthenticatedSession(page);
    await slowOrganizations(page, 1500);
    await page.goto("/tasks/t-1");
    await expect(skeleton(page)).toBeVisible();
    await expect(page.getByRole("banner")).toContainText("Tasks");
    await expect(page.getByRole("banner")).not.toContainText("Bakery");
  });

  test("a fast page shows no skeleton at all", async ({ page }) => {
    await mockAuthenticatedSession(page);
    await slowOrganizations(page, 0);
    await page.route("**/v1/me/profile", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          principalId: "00000000-0000-4000-8000-000000000001",
          name: "Alex Morgan",
          firstName: "Alex",
          lastName: "Morgan",
          title: null,
          image: null,
          email: "alex.morgan@example.com",
          emailVerified: true,
          version: 3,
          updatedAt: "2026-01-02T00:00:00.000Z",
        }),
      }));
    await page.goto("/settings/profile");
    await expect(page.getByLabel("Display name")).toBeVisible();
    await expect(skeleton(page)).toHaveCount(0);
  });

  test("a cold start shows the loading screen, never together with a skeleton", async ({ page }) => {
    await mockAuthenticatedSession(page);
    await slowInstallationStatus(page, 2500);
    await slowOrganizations(page, 1500);
    await page.goto("/machines");
    await expect(loadingScreen(page)).toBeVisible();
    await expect(loadingScreen(page)).toHaveText("Loading Bakery…");
    await expect(skeleton(page)).toHaveCount(0);
    await shot(page, "loading-screen");
    const together = await page.evaluate(async () => {
      let both = false;
      const until = performance.now() + 3500;
      while (performance.now() < until) {
        const screen = document.querySelector(
          '[data-ui-component="loadingScreen"]',
        );
        const page = document.querySelector(
          '[data-ui-component="pageSkeleton"]',
        );
        if (screen && page) both = true;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return both;
    });
    expect(together).toBe(false);
    await expect(loadingScreen(page)).toHaveCount(0);
  });

  test("the loading screen takes the dark theme and holds still for reduced motion", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await mockAuthenticatedSession(page);
    await slowInstallationStatus(page, 2500);
    await page.goto("/machines");
    await expect(loadingScreen(page)).toBeVisible();
    await expect(loadingScreen(page).locator("img")).toHaveAttribute(
      "src",
      /loading-dark/,
    );
    await expect(loadingScreen(page).locator("img")).toHaveCSS(
      "animation-name",
      "none",
    );
    await shot(page, "loading-screen-dark");
  });

  test("the loading screen pulses its picture and keeps the words still", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await mockAuthenticatedSession(page);
    await slowInstallationStatus(page, 2500);
    await page.goto("/machines");
    await expect(loadingScreen(page).locator("img")).toHaveCSS(
      "animation-name",
      "ui-skeleton-pulse",
    );
    await expect(loadingScreen(page).locator("p")).toHaveCSS(
      "animation-name",
      "none",
    );
  });
});
