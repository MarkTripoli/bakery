import { expect, type Page, test } from "@playwright/test";
import {
  mockAuthenticatedSession,
  mockBootstrappedInstallation,
  mockUserPreferences,
} from "./helpers/mock-session.ts";

async function openTasks(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route(
    "**/v1/**",
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await mockAuthenticatedSession(page);
}

const sidebar = (page: Page) => page.locator("[data-slot=app-shell-sidebar]");

test("a menu width change is saved on the server in rem", async ({ page }) => {
  await openTasks(page);
  const patches: Record<string, unknown>[] = [];
  await mockUserPreferences(page, {}, (body) => patches.push(body));
  await page.goto("/tasks");
  await page.locator("main#bakery-main").waitFor();
  const before = (await sidebar(page).boundingBox())!.width;
  const handle = page.getByRole("separator", { name: "Resize the menu" });
  await handle.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => patches.length).toBeGreaterThan(0);
  const panes = patches.at(-1)!.panes as {
    pane: string;
    width: number;
    minimized: boolean;
  }[];
  const nav = panes.find((pane) => pane.pane === "nav")!;
  expect(nav.minimized).toBe(false);
  expect(Math.abs(nav.width * 16 - (before + 32))).toBeLessThanOrEqual(2);
});

test("saved pane sizes from the server set the menu width", async ({ page }) => {
  await openTasks(page);
  await mockUserPreferences(page, {
    panes: [{ pane: "nav", width: 20, minimized: false }],
  });
  await page.goto("/tasks");
  await page.locator("main#bakery-main").waitFor();
  await expect.poll(async () => (await sidebar(page).boundingBox())!.width)
    .toBeCloseTo(321, -1);
});

test("the side panel minimizes to a strip and comes back at its width", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockBootstrappedInstallation(page);
  await page.goto("/__fixtures__/work/session");
  const inspector = page.locator("[data-slot=app-shell-inspector]");
  await expect(inspector).toBeVisible();
  const width = (await inspector.boundingBox())!.width;
  await page.getByRole("button", { name: "Minimize the side panel" }).click();
  await expect.poll(async () => (await inspector.boundingBox())!.width)
    .toBeLessThan(40);
  const show = page.getByRole("button", { name: "Show the side panel" });
  await expect(show).toHaveAttribute("aria-expanded", "false");
  await show.click();
  await expect.poll(async () => (await inspector.boundingBox())!.width)
    .toBeCloseTo(width, 0);
});

test("the command search pill opens the command menu", async ({ page }) => {
  await openTasks(page);
  await page.goto("/tasks");
  await page.locator("main#bakery-main").waitFor();
  await page.getByRole("button", { name: /Search or run a command/ }).click();
  await expect(page.getByRole("combobox")).toBeFocused();
  await page.getByRole("combobox").fill("Inbox");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/notifications$/);
});

test("the phone bottom bar sits on the viewport bottom", async ({ page }) => {
  await openTasks(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/tasks");
  const bar = page.locator("[data-slot=app-shell-bottom]");
  await expect(bar).toBeVisible();
  const box = (await bar.boundingBox())!;
  expect(Math.round(box.y + box.height)).toBe(844);
  await expect(page.locator("[data-slot=app-shell-sidebar]")).toHaveCount(0);
});
