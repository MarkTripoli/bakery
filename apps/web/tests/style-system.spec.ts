import { expect, type Page, test } from "@playwright/test";
import { mockBootstrappedInstallation } from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";

registerPageHealth(test);

const LIGHT = {
  "--bg-workspace": "#eeeef0",
  "--bg-panel": "#ffffff94",
  "--bg-card": "#ffffff94",
  "--ink-primary": "#282a30",
  "--ink-secondary": "#6f6e77",
  "--ink-muted": "#6f6e77",
  "--border-hairline": "#00000014",
  "--border-input": "#00000024",
  "--accent": "#5560cc",
  "--accent-fill": "#5e6ad2",
  "--status-green": "#117040",
  "--status-amber": "#9e4806",
  "--status-red": "#a93216",
};

const DARK = {
  "--bg-workspace": "#08090a",
  "--bg-panel": "#ffffff0b",
  "--bg-card": "#ffffff0b",
  "--ink-primary": "#f7f8f8",
  "--ink-secondary": "#8a8f98",
  "--ink-muted": "#8a8f98",
  "--border-hairline": "#ffffff14",
  "--border-input": "#ffffff1f",
  "--accent": "#828fff",
  "--accent-fill": "#5e6ad2",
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
