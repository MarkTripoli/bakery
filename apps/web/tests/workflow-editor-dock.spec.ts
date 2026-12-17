import { expect, type Page, test } from "@playwright/test";
import {
  definition,
  libraryFixture,
  uuid,
  type VersionRow,
} from "./helpers/library-fixture.ts";
import { MOCK_ORGANIZATION_ID } from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { windowStill } from "./helpers/stills.ts";

registerPageHealth(test);

const TWO = [
  { id: "research", uses: "rpi.research" },
  { id: "implement", uses: "harness.implement" },
];
const THREE = [...TWO, { id: "review", uses: "review.independent" }];
const DANA = uuid(77);

const published = (
  revision: number,
  overrides: Partial<VersionRow> = {},
): VersionRow => ({
  id: uuid(1000 + revision),
  workflowId: uuid(10),
  revision,
  status: "published",
  steps: revision === 1 ? TWO : THREE,
  ...overrides,
});
const draft = (revision: number): VersionRow => ({
  id: uuid(2000 + revision),
  workflowId: uuid(10),
  revision,
  status: "draft",
  steps: THREE,
});

const LIVE = definition(10, "Release train", { activeVersionId: uuid(1003) });
const FRESH = definition(10, "Release train", {});
const EDIT = `/library/workflows/${LIVE.id}/edit`;

const FOUR: VersionRow[] = [
  published(1, { createdAt: "2026-01-05T10:00:00.000Z" }),
  published(2, { status: "retired" }),
  published(3, { createdBy: DANA }),
  draft(4),
];

async function open(
  page: Page,
  size: { width: number; height: number } | null,
  options: Parameters<typeof libraryFixture>[1] = {},
) {
  const shown = size ??
    ((page.viewportSize()?.width ?? 0) >= 744
      ? { width: 1440, height: 900 }
      : null);
  if (shown !== null) await page.setViewportSize(shown);
  await libraryFixture(page, {
    workflows: [LIVE],
    versions: FOUR,
    ...options,
  });
  await page.route(
    (url) => url.pathname.endsWith("/memberships"),
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: [{
            id: DANA.replace(/^./, "a"),
            organizationId: MOCK_ORGANIZATION_ID,
            principalId: DANA,
            displayName: "Dana Okafor",
            role: "developer",
            status: "active",
            joinedAt: "2026-01-01T00:00:00.000Z",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            version: 1,
          }],
          nextCursor: null,
        }),
      }),
  );
  await page.goto(EDIT);
  await expect(page.locator("[data-card='research']")).toBeVisible();
}

const dock = (page: Page) => page.getByTestId("editor-dock");
const dots = (page: Page) => dock(page).locator("[data-dock-dot]");
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 744;
const dot = (page: Page, revision: number) =>
  dock(page).getByRole("button", { name: new RegExp(`^Version ${revision} `) });

test("the dock says which version is live, who published it and when", async ({ page }) => {
  await open(page, null);
  await expect(dock(page)).toContainText("Version 3 is live");
  await expect(dock(page)).toContainText("By Dana Okafor");
  await dock(page).scrollIntoViewIfNeeded();
  await windowStill(page, "editor-dock-live");
  if (isPhone(page)) {
    await dock(page).getByTestId("editor-dock-card").click();
    const sheet = page.getByTestId("editor-versions-sheet");
    await expect(sheet.getByRole("listitem")).toHaveCount(4);
    await expect(sheet.getByRole("button", { name: "History" })).toBeVisible();
    await windowStill(page, "editor-dock-sheet");
    return;
  }
  await expect(dots(page)).toHaveCount(4);
  await expect(dot(page, 3)).toHaveAttribute("data-kind", "live");
  await expect(dot(page, 2)).toHaveAttribute("data-kind", "retired");
  await expect(dot(page, 4)).toHaveAttribute("data-kind", "draft");
  await expect(dot(page, 4)).toHaveAttribute("aria-current", "true");
});

test("a version made by the viewer says you", async ({ page }) => {
  await open(page, null, {
    versions: [published(3, { createdBy: uuid(1) }), draft(4)],
  });
  await expect(dock(page)).toContainText("By you");
});

test("a dot opens that version read-only and Back to the draft returns", async ({ page }) => {
  test.skip(isPhone(page), "the dots are on the bar; the phone opens a list");
  await open(page, null);
  await dot(page, 1).click();
  const notice = page.getByTestId("editor-viewing");
  await expect(notice).toContainText(
    "You're viewing version 1. It can't be changed.",
  );
  await expect(page.locator("[data-card='review']")).toHaveCount(0);
  await expect(page.getByTestId("editor-eyebrow")).toHaveText(
    "Workflow · Version 1",
  );
  await expect(page.getByRole("button", { name: "Publish", exact: true }))
    .toHaveCount(0);
  await expect(dot(page, 1)).toHaveAttribute("aria-current", "true");
  await page.mouse.move(0, 0);
  await windowStill(page, "editor-dock-viewing");

  await notice.getByRole("button", { name: "Back to the draft" }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.locator("[data-card='review']")).toBeVisible();
  await expect(page.getByRole("button", { name: "Publish", exact: true }))
    .toBeVisible();
  await expect(dot(page, 4)).toHaveAttribute("aria-current", "true");

  await dot(page, 1).click();
  await expect(notice).toBeVisible();
  await dot(page, 4).click();
  await expect(notice).toHaveCount(0);
});

test("a dot clicked while a change is saving opens once the save finishes", async ({ page }) => {
  test.skip(isPhone(page), "the dots are on the bar; the phone opens a list");
  const saved: string[] = [];
  page.on("requestfinished", (request) => {
    if (request.method() !== "GET") saved.push(request.url());
  });
  await open(page, null, { saveDelayMs: 1500 });
  await page.getByRole("button", { name: /Add a step/ }).last().click();
  await page.locator('[data-pick-step="human.approval"]').click();
  await page.getByRole("textbox", { name: /What you are asking/ }).fill(
    "Should the release go out today?",
  );
  const notice = page.getByTestId("editor-viewing");
  await dot(page, 1).click();
  await expect(notice).toHaveCount(0);
  await expect(notice).toBeVisible({ timeout: 15000 });
  expect(saved.length).toBeGreaterThan(0);
  await expect(page.getByTestId("editor-eyebrow")).toHaveText(
    "Workflow · Version 1",
  );
});

test("a dot clicked while the save fails stays on the draft and points at Try again", async ({ page }) => {
  test.skip(isPhone(page), "the dots are on the bar; the phone opens a list");
  await open(page, null);
  await page.route(
    (url) => /^\/v1\/workflows\/[^/]+\/versions\/[^/]+$/.test(url.pathname),
    (route) =>
      route.request().method() === "GET" ? route.fallback() : route.fulfill({
        status: 500,
        contentType: "application/problem+json",
        body: JSON.stringify({ code: "INTERNAL_ERROR", status: 500 }),
      }),
  );
  await page.getByRole("button", { name: /Add a step/ }).last().click();
  await page.locator('[data-pick-step="human.approval"]').click();
  await page.getByRole("textbox", { name: /What you are asking/ }).fill(
    "Should the release go out today?",
  );
  await dot(page, 1).click();
  const retry = page.locator("[data-retry-save]").first();
  await expect(retry).toBeFocused();
  await expect(page.getByTestId("editor-viewing")).toHaveCount(0);
  await expect(dot(page, 4)).toHaveAttribute("aria-current", "true");
});

test("an admin makes the version they are viewing the one in use", async ({ page }) => {
  test.skip(isPhone(page), "the notice is checked beside the dots");
  await open(page, null);
  await dot(page, 1).click();
  await page.getByTestId("editor-viewing")
    .getByRole("button", { name: "Use this version" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("Use version 1?");
  await confirm.getByRole("button", { name: "Use version 1" }).click();
  await expect(confirm).toHaveCount(0);
});

test("History is on the dock, not under More", async ({ page }) => {
  test.skip(isPhone(page), "the phone reaches History in the versions sheet");
  await open(page, null);
  await page.getByRole("button", { name: "More", exact: true }).click();
  const menu = page.getByRole("group", { name: "More workflow actions" });
  await expect(menu.getByRole("button", { name: "View as code" }))
    .toBeVisible();
  await expect(menu.getByRole("button", { name: "History" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await dock(page).getByRole("button", { name: "History" }).click();
  await expect(page.getByText("Draft history").first()).toBeVisible();
});

test("History from the sheet opens on a phone", async ({ page }) => {
  test.skip(!isPhone(page), "this is the phone path");
  await open(page, null);
  await dock(page).getByTestId("editor-dock-card").click();
  await page.getByTestId("editor-versions-sheet")
    .getByRole("button", { name: "History" }).click();
  await expect(page.getByText("Draft history").first()).toBeVisible();
});

test("more than eight versions fold into a chip that opens the list", async ({ page }) => {
  test.skip(isPhone(page), "the chip is on the bar");
  const many = Array.from({ length: 10 }, (_, index) => published(index + 1));
  await open(page, null, {
    workflows: [
      definition(10, "Release train", { activeVersionId: uuid(1010) }),
    ],
    versions: [...many, draft(11)],
  });
  await expect(dots(page)).toHaveCount(9);
  const chip = dock(page).getByRole("button", {
    name: "Show 2 older versions",
  });
  await expect(chip).toHaveText("+2");
  await chip.click();
  const list = page.getByTestId("editor-versions-list");
  await expect(list.getByRole("listitem")).toHaveCount(11);
  await windowStill(page, "editor-dock-chip");
  await list.getByRole("link", { name: "View version 1", exact: true }).click();
  await expect(page.getByTestId("editor-viewing")).toBeVisible();
});

test("a workflow with only a draft is not live yet", async ({ page }) => {
  await open(page, null, { workflows: [FRESH], versions: [draft(1)] });
  await expect(dock(page)).toContainText("Not live yet");
  await expect(dock(page)).toContainText(
    "Publish a version to use this workflow.",
  );
  if (!isPhone(page)) await expect(dots(page)).toHaveCount(1);
  await dock(page).scrollIntoViewIfNeeded();
  await windowStill(page, "editor-dock-not-live");
});

test("a member sees the dock and can view a version but not use it", async ({ page }) => {
  test.skip(isPhone(page), "the member path is the bar");
  await open(page, null, { role: "developer" });
  await expect(dock(page)).toContainText("Version 3 is live");
  await dot(page, 1).click();
  const notice = page.getByTestId("editor-viewing");
  await expect(notice).toBeVisible();
  await expect(notice.getByRole("button", { name: "Use this version" }))
    .toHaveCount(0);
  await dock(page).getByRole("button", { name: "Versions" }).click();
  await expect(
    page.getByTestId("editor-versions-list").getByRole("button", {
      name: "Use this version",
    }),
  ).toHaveCount(0);
  await windowStill(page, "editor-dock-member");
});

test("versions that fail to reload say so and offer Try again", async ({ page }) => {
  test.skip(isPhone(page), "the bar carries the message");
  await open(page, null);
  let failing = true;
  await page.route(
    (url) => /^\/v1\/workflows\/[^/]+\/versions$/.test(url.pathname),
    (route) =>
      failing && route.request().method() === "GET"
        ? route.fulfill({
          status: 500,
          contentType: "application/problem+json",
          body: JSON.stringify({ code: "INTERNAL_ERROR", status: 500 }),
        })
        : route.fallback(),
  );
  await dot(page, 1).click();
  await page.getByTestId("editor-viewing")
    .getByRole("button", { name: "Use this version" }).click();
  await page.getByRole("alertdialog")
    .getByRole("button", { name: "Use version 1" }).click();
  await expect(dock(page)).toContainText("Versions didn't load.");
  await page.getByTestId("editor-viewing")
    .getByRole("button", { name: "Back to the draft" }).click();
  await expect(page.getByTestId("editor-viewing")).toHaveCount(0);
  await expect(page.getByText(/is published and in use/)).toHaveCount(0, {
    timeout: 15000,
  });
  await expect(page.locator("[data-card='research']")).toBeVisible();
  await page.mouse.move(0, 0);
  await windowStill(page, "editor-dock-error");
  failing = false;
  await dock(page).getByRole("button", { name: "Try again" }).click();
  await expect(dock(page)).toContainText("Version 1 is live");
});

test("the dock keeps its dots and actions at 1024 wide", async ({ page }) => {
  test.skip(isPhone(page), "the tablet width is for windows over 743px");
  await open(page, { width: 1024, height: 900 });
  await expect(dock(page)).toContainText("Version 3 is live");
  await expect(dots(page)).toHaveCount(4);
  await expect(dock(page).getByRole("button", { name: "History" }))
    .toBeVisible();
  await windowStill(page, "editor-dock-1024");
});

test("a phone opens an older version from the sheet and goes back", async ({ page }) => {
  test.skip(!isPhone(page), "this is the phone path");
  await open(page, null);
  await dock(page).getByTestId("editor-dock-card").click();
  await page.getByTestId("editor-versions-sheet")
    .getByRole("link", { name: "View version 1", exact: true }).click();
  const notice = page.getByTestId("editor-viewing");
  await expect(notice).toContainText("You're viewing version 1.");
  await windowStill(page, "editor-dock-viewing");
  await notice.getByRole("button", { name: "Back to the draft" }).click();
  await expect(notice).toHaveCount(0);
});
