import { expect, type Page, test } from "@playwright/test";
import { mockBootstrappedInstallation } from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";

registerPageHealth(test);

const LIGHT = {
  "--bg-workspace": "#f9f9fa",
  "--bg-panel": "#f5f5f7",
  "--bg-card": "#f2f3f5",
  "--ink-primary": "#1a1c20",
  "--ink-secondary": "#565961",
  "--ink-muted": "#646872",
  "--border-hairline": "#ebebee",
  "--border-input": "#81858f",
  "--accent": "#005cff",
  "--accent-fill": "#005cff",
  "--status-green": "#117040",
  "--status-amber": "#9e4806",
  "--status-red": "#a93216",
};

const DARK = {
  "--bg-workspace": "#0c0d10",
  "--bg-panel": "#111216",
  "--bg-card": "#15171c",
  "--ink-primary": "#f4f5f7",
  "--ink-secondary": "#a8adb8",
  "--ink-muted": "#8d929e",
  "--border-hairline": "#1e2027",
  "--border-input": "#6e7480",
  "--accent": "#3b82f6",
  "--accent-fill": "#2563eb",
  "--status-green": "#34d399",
  "--status-amber": "#fbbf24",
  "--status-red": "#f87171",
};

const SHARED = {
  "--text-body": "400 13px/19px inter, system-ui, sans-serif",
  "--text-title": "600 15px/21px inter, system-ui, sans-serif",
  "--text-heading": "500 22px/28px inter, system-ui, sans-serif",
  "--sp-8": "8px",
  "--sp-32": "32px",
  "--radius-md": "6px",
  "--size-field": "34px",
  "--layout-sidebar": "204px",
};

async function tokens(page: Page, names: string[]) {
  return await page.evaluate((list) => {
    const style = getComputedStyle(document.documentElement);
    return Object.fromEntries(
      list.map((
        name,
      ) => [name, style.getPropertyValue(name).trim().toLowerCase()]),
    );
  }, names);
}

test.describe("the style system tokens", () => {
  for (const [theme, expected] of [["light", LIGHT], ["dark", DARK]] as const) {
    test(`${theme} colours match the design on a page load`, async ({ page }) => {
      await mockBootstrappedInstallation(page);
      await page.emulateMedia({ colorScheme: theme });
      await page.goto("/sign-in");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      expect(await tokens(page, Object.keys(expected))).toEqual(expected);
    });
  }

  test("type, space, radius and layout match the design", async ({ page }) => {
    await mockBootstrappedInstallation(page);
    await page.goto("/sign-in");
    expect(await tokens(page, Object.keys(SHARED))).toEqual(SHARED);
  });

  test("fonts come from this origin and both families load", async ({ page }) => {
    const requested: string[] = [];
    page.on("request", (request) => requested.push(request.url()));
    const failed: string[] = [];
    page.on("pageerror", (error) => failed.push(error.message));
    await mockBootstrappedInstallation(page);
    await page.goto("/sign-in");
    const loaded = await page.evaluate(async () => {
      const faces = await Promise.all([
        "400 13px Inter",
        "500 13px Inter",
        "600 13px Inter",
        "400 13px 'JetBrains Mono'",
        "500 13px 'JetBrains Mono'",
        "600 13px 'JetBrains Mono'",
      ].map((font) => document.fonts.load(font)));
      return faces.map((list) => list.length);
    });
    expect(loaded.every((count) => count > 0)).toBe(true);
    const fontRequests = requested.filter((url) => url.endsWith(".woff2"));
    expect(fontRequests.length).toBeGreaterThanOrEqual(6);
    const origin = new URL(page.url()).origin;
    const outside = requested.filter((url) =>
      !url.startsWith("data:") && !url.startsWith("blob:") &&
      new URL(url).origin !== origin
    );
    expect(outside).toEqual([]);
    expect(failed).toEqual([]);
  });
});
