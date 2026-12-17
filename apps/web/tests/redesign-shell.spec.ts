import { expect, type Page, test } from "@playwright/test";
import {
  mockAuthenticatedSession,
  mockBootstrappedInstallation,
  mockUserPreferences,
} from "./helpers/mock-session.ts";
import { issuesFixture, OPEN, uuid } from "./helpers/issues-fixture.ts";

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

async function openIssue(
  page: Page,
  panes: { pane: string; width: number; minimized: boolean }[],
  unread = 0,
) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await issuesFixture(page, { open: OPEN });
  await mockUnread(page, unread);
  await mockUserPreferences(page, { panes });
  await page.goto(`/tasks/issues/${uuid(OPEN[0].number)}`);
  await page.locator("main#bakery-main h1").waitFor();
}

async function mockUnread(page: Page, unread: number) {
  await page.route(
    "**/v1/notifications/count*",
    (route) => route.fulfill({ json: { unread, revision: 1 } }),
  );
}

test("the menu handle moves by 1rem, jumps to its limits and minimizes on Enter", async ({ page }) => {
  await openTasks(page);
  await page.goto("/tasks");
  await page.locator("main#bakery-main").waitFor();
  const handle = page.getByRole("separator", { name: "Resize the menu" });
  await handle.focus();
  const now = async () => Number(await handle.getAttribute("aria-valuenow"));
  const start = await now();
  await page.keyboard.press("ArrowRight");
  await expect.poll(now).toBe(start + 16);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(now).toBe(start);
  await page.keyboard.press("Home");
  await expect.poll(now).toBe(
    Number(await handle.getAttribute("aria-valuemin")),
  );
  await page.keyboard.press("End");
  await expect.poll(now).toBe(
    Number(await handle.getAttribute("aria-valuemax")),
  );
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await sidebar(page).boundingBox())!.width)
    .toBeLessThan(70);
});

test("Enter on the side panel handle minimizes the panel", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockBootstrappedInstallation(page);
  await page.goto("/__fixtures__/work/session");
  const inspector = page.locator("[data-slot=app-shell-inspector]");
  await expect(inspector).toBeVisible();
  await page.getByRole("separator", { name: "Resize the tool panel" }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await inspector.boundingBox())!.width)
    .toBeLessThan(40);
  await expect(page.getByRole("button", { name: "Show the side panel" }))
    .toBeVisible();
});

test("a minimized menu and side panel saved on the server come back minimized", async ({ page }) => {
  await openIssue(page, [
    { pane: "nav", width: 18, minimized: true },
    { pane: "panels", width: 24, minimized: true },
  ]);
  const inspector = page.locator("[data-slot=app-shell-inspector]");
  await expect.poll(async () => (await sidebar(page).boundingBox())!.width)
    .toBeLessThan(70);
  await expect.poll(async () => (await inspector.boundingBox())!.width)
    .toBeLessThan(40);
  await page.getByRole("button", { name: "Show the side panel" }).click();
  await expect.poll(async () => (await inspector.boundingBox())!.width)
    .toBeCloseTo(24 * 16, -1);
});

test("a minimized menu keeps an orange dot on Inbox while items are unread", async ({ page }) => {
  await openTasks(page);
  await mockUnread(page, 3);
  await mockUserPreferences(page, {
    panes: [{ pane: "nav", width: 15, minimized: true }],
  });
  await page.goto("/tasks");
  await expect.poll(async () => (await sidebar(page).boundingBox())!.width)
    .toBeLessThan(70);
  const dot = sidebar(page).locator("[data-slot=nav-badge][data-marker=count]");
  await expect(dot).toBeVisible();
  await expect(dot).toContainText("3 unread");
});

test("a minimized side panel shows an orange dot while items are unread", async ({ page }) => {
  await openIssue(
    page,
    [{ pane: "panels", width: 24, minimized: true }],
    2,
  );
  const dot = page.locator("[data-slot=tool-panel-attention]");
  await expect(dot).toBeVisible();
  await expect(dot).toContainText("2 unread");
  await expect(page.locator("[data-slot=app-shell-inspector] > div").last())
    .toBeHidden();
  await page.getByRole("button", { name: "Show the side panel" }).click();
  await expect(dot).toHaveCount(0);
});
