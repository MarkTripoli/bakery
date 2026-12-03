import { expect, type Page, test } from "@playwright/test";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";

registerPageHealth(test);

const REQUEST_ID = "00000000-0000-4000-8000-000000000a11";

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

type Mode = "ok" | "server" | "maintenance" | "forbidden" | "network";

async function organizationsAnswer(page: Page, initial: Mode) {
  await mockAuthenticatedSession(page);
  const state = { mode: initial, reads: 0 };
  await page.route("**/v1/organizations", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    state.reads += 1;
    const problem = (status: number, code: string) =>
      route.fulfill({
        status,
        contentType: "application/problem+json",
        body: JSON.stringify({
          type: "https://bakery.example/problems/" + code,
          title: "Refused",
          status,
          detail: "Refused.",
          code,
          retryable: status >= 500,
          requestId: REQUEST_ID,
          traceId: "00000000-0000-4000-8000-000000000a12",
        }),
      });
    if (state.mode === "server") return problem(500, "INTERNAL");
    if (state.mode === "maintenance") {
      return problem(503, "DEPENDENCY_UNAVAILABLE");
    }
    if (state.mode === "forbidden") return problem(403, "AUTH_FORBIDDEN");
    if (state.mode === "network") return route.abort("failed");
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [organization], nextCursor: null }),
    });
  });
  return state;
}

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { name, level: 1 });

for (
  const viewport of [
    { name: "desktop", width: 1280, height: 800 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: status pages`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("an unknown address is a not-found page inside the shell, and Go to Work leaves it", async ({ page }) => {
      await organizationsAnswer(page, "ok");
      await page.goto("/no-such-page");
      const status = page.getByTestId("status-not-found");
      await expect(heading(page, "That page isn’t here")).toBeFocused();
      await expect(status).toContainText(
        "The link may be old, or the page has moved.",
      );
      await expect(status.locator("img[alt='']")).toHaveCount(1);
      await still(page, "status-not-found");
      await status.getByRole("button", { name: "Go to Work" }).click();
      await expect(page).not.toHaveURL(/no-such-page/);
      await expect(page.getByTestId("status-not-found")).toHaveCount(0);
    });

    test("a scene that cannot load leaves no broken picture behind", async ({ page }) => {
      await organizationsAnswer(page, "ok");
      await page.route(
        "**/*",
        (route) =>
          route.request().resourceType() === "image"
            ? route.abort("failed")
            : route.fallback(),
      );
      await page.goto("/no-such-page");
      const status = page.getByTestId("status-not-found");
      await expect(heading(page, "That page isn’t here")).toBeVisible();
      await expect(status.locator("img")).toHaveCount(0);
      await expect(status.getByRole("button", { name: "Go to Work" }))
        .toBeVisible();
    });

    test("a server error says so, shows the request ID, copies it and tries again", async ({ page, context }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      const state = await organizationsAnswer(page, "server");
      await page.goto("/organizations");
      const status = page.getByTestId("status-server-error");
      await expect(heading(page, "Something went wrong on our side"))
        .toBeVisible();
      await expect(page.getByTestId("status-request-id")).toHaveText(
        REQUEST_ID,
      );
      const title = heading(page, "Something went wrong on our side");
      await expect(title).toBeFocused();
      await expect(title).toHaveCSS("outline-color", "rgba(0, 0, 0, 0)");
      await still(page, "status-server-error");
      await status.getByRole("button", { name: "Copy" }).click();
      await expect(status.getByRole("button", { name: "Copied" }))
        .toBeVisible();
      expect(
        await page.evaluate(() => navigator.clipboard.readText()),
      ).toBe(REQUEST_ID);
      state.mode = "ok";
      await status.getByRole("button", { name: "Try again" }).click();
      await expect(status).toHaveCount(0);
    });

    test("a 503 says Bakery is being updated and reloads by itself", async ({ page }) => {
      const state = await organizationsAnswer(page, "maintenance");
      await page.clock.install();
      await page.goto("/organizations");
      await expect(heading(page, "Bakery is being updated")).toBeVisible();
      await expect(page.getByTestId("status-maintenance")).toContainText(
        "This page reloads by itself when it’s done.",
      );
      await still(page, "status-maintenance");
      state.mode = "ok";
      await page.clock.fastForward(16_000);
      await expect(page.getByTestId("status-maintenance")).toHaveCount(0);
    });

    test("a refused read is a forbidden page with a way out", async ({ page }) => {
      await organizationsAnswer(page, "forbidden");
      await page.goto("/organizations");
      const status = page.getByTestId("forbidden-state");
      await expect(heading(page, "You don’t have access to this page"))
        .toBeVisible();
      await expect(status).toContainText(
        "An organization administrator can give you access.",
      );
      await expect(status.getByRole("button", { name: "Go to Work" }))
        .toBeVisible();
      await still(page, "status-forbidden");
    });

    test("a failed read while the browser is online says Bakery is reconnecting, and Try now recovers", async ({ page }) => {
      const state = await organizationsAnswer(page, "network");
      await page.goto("/organizations");
      const status = page.getByTestId("status-reconnecting");
      await expect(heading(page, "Reconnecting…")).toBeVisible();
      await still(page, "status-reconnecting");
      state.mode = "ok";
      await status.getByRole("button", { name: "Try now" }).click();
      await expect(status).toHaveCount(0);
    });

    test("losing the connection shows the offline page, and it recovers when the connection returns", async ({ page, context }) => {
      const state = await organizationsAnswer(page, "ok");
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
      await context.setOffline(true);
      state.mode = "network";
      await page.evaluate(() => {
        history.pushState({}, "", "/machines");
        globalThis.dispatchEvent(new PopStateEvent("popstate"));
      });
      await expect(heading(page, "You’re offline")).toBeVisible();
      await expect(page.getByTestId("status-offline")).toContainText(
        "Bakery reconnects by itself when your connection is back.",
      );
      const scene = page.getByTestId("status-offline").locator("img");
      await expect(scene).toHaveCount(1);
      await expect.poll(() =>
        scene.evaluate((image: HTMLImageElement) =>
          image.complete && image.naturalWidth > 0
        )
      ).toBe(true);
      await still(page, "status-offline");
      state.mode = "ok";
      await context.setOffline(false);
      await expect(page.getByTestId("status-offline")).toHaveCount(0);
    });
  });
}

test("on a very narrow screen a status page keeps one 16 px margin each side", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await organizationsAnswer(page, "ok");
  await page.goto("/no-such-page");
  const action = page.getByTestId("status-not-found").getByRole("button", {
    name: "Go to Work",
  });
  await expect(action).toBeVisible();
  const box = await action.boundingBox();
  expect(Math.round(box!.x)).toBe(16);
  expect(Math.round(box!.x + box!.width)).toBe(304);
});
