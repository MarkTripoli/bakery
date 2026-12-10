import { expect, type Page, test } from "@playwright/test";
import { definition, libraryFixture, uuid } from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { windowStill } from "./helpers/stills.ts";

registerPageHealth(test);

const STEPS = [
  { id: "research", uses: "rpi.research" },
  { id: "implement", uses: "harness.implement" },
  { id: "review", uses: "review.independent" },
];
const LIVE = definition(10, "Release train", { activeVersionId: uuid(1001) });
const EDIT = `/library/workflows/${LIVE.id}/edit`;

async function open(
  page: Page,
  size: { width: number; height: number } | null,
  options: Parameters<typeof libraryFixture>[1] = {},
) {
  if (size !== null) await page.setViewportSize(size);
  await libraryFixture(page, {
    workflows: [LIVE],
    versions: [
      {
        id: uuid(1001),
        workflowId: LIVE.id,
        revision: 3,
        status: "published",
        steps: [...STEPS],
      },
      {
        id: uuid(1002),
        workflowId: LIVE.id,
        revision: 4,
        status: "draft",
        steps: [...STEPS],
      },
    ],
    ...options,
  });
  await page.goto(EDIT);
  await expect(page.locator("[data-card='research']")).toBeVisible();
}

const card = (page: Page, id: string) =>
  page.locator(`[data-card='${id}']`).getByRole("button").first();
const selected = (page: Page) =>
  page.locator('[data-ui-region="editor-work-surface"] [data-selected="true"]');
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 744;

test("a wide window shows the step beside the graph and the chevron hides it", async ({ page }) => {
  test.skip(isPhone(page), "the beside panel is for windows 1280px and wider");
  await open(page, { width: 1440, height: 900 });
  await card(page, "implement").click();
  const panel = page.getByRole("complementary", { name: "The selected step" });
  await expect(panel).toBeVisible();
  await expect(panel.locator("[data-panel-title]")).toHaveText("Implement");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("[data-card='research']")).toBeVisible();
  await windowStill(page, "editor-panel-step");

  await panel.getByRole("button", { name: "Hide panel" }).click();
  await expect(panel.locator("[data-panel-title]")).toHaveCount(0);
  await expect(selected(page)).toContainText("Implement");
  await panel.getByRole("button", { name: "Show panel" }).click();
  await expect(panel.locator("[data-panel-title]")).toHaveText("Implement");
});

test("Escape and a click on empty graph clear the selection", async ({ page }) => {
  test.skip(isPhone(page), "the beside panel is for windows 1280px and wider");
  await open(page, { width: 1440, height: 900 });
  await card(page, "implement").click();
  const panel = page.getByRole("complementary", { name: "The selected step" });
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(card(page, "implement")).toBeFocused();

  await card(page, "review").click();
  await expect(panel).toBeVisible();
  await page.locator(".react-flow__pane").click({
    position: { x: 40, y: 200 },
  });
  await expect(panel).toHaveCount(0);
});

test("a mid-size window opens the step in a side sheet", async ({ page }) => {
  test.skip(
    isPhone(page),
    "the side sheet is for windows from 744px to 1279px",
  );
  await open(page, { width: 1024, height: 768 });
  await card(page, "implement").click();
  const sheet = page.getByRole("dialog", { name: "Implement" });
  await expect(sheet).toBeVisible();
  await expect(page.getByRole("complementary", { name: "The selected step" }))
    .toHaveCount(0);
  await windowStill(page, "editor-panel-step-1024");
  await sheet.getByRole("button", { name: "Close sheet" }).click();
  await expect(sheet).toBeHidden();
  await expect(selected(page)).toContainText("Implement");
  await expect(card(page, "implement")).toBeFocused();
});

test("a phone shows a Step bar that opens the sheet and keeps the bar when closed", async ({ page }) => {
  test.skip(!isPhone(page), "the bar is for windows under 744px");
  await open(page, null);
  await expect(page.getByTestId("editor-step-bar")).toHaveCount(0);
  await card(page, "implement").click();
  const bar = page.getByTestId("editor-step-bar");
  await expect(bar).toHaveText("Step · Implement");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await windowStill(page, "editor-panel-bar");
  await bar.click();
  const sheet = page.getByRole("dialog", { name: "Implement" });
  await expect(sheet).toBeVisible();
  await windowStill(page, "editor-panel-step");
  await sheet.getByRole("button", { name: "Close sheet" }).click();
  await expect(sheet).toBeHidden();
  await expect(bar).toBeVisible();
  await expect(bar).toBeFocused();
});

test("History at 1024 opens in the side sheet", async ({ page }) => {
  test.skip(
    isPhone(page),
    "the side sheet is for windows from 744px to 1279px",
  );
  await open(page, { width: 1024, height: 768 });
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Draft history" }))
    .toBeVisible();
  await windowStill(page, "editor-panel-history-1024");
});

test("a step with problems says so when the panel is hidden", async ({ page }) => {
  test.skip(isPhone(page), "the hide control is for windows 1280px and wider");
  await open(page, { width: 1440, height: 900 }, { validation: "warnings" });
  await page.getByTestId("editor-problems").click();
  await page.getByTestId("editor-problem-list").getByRole("button", {
    name: "Show me",
  }).click();
  const panel = page.getByRole("complementary", { name: "The selected step" });
  await expect(panel).toBeVisible();
  await windowStill(page, "editor-panel-problems");
  await panel.getByRole("button", { name: "Hide panel" }).click();
  await expect(page.getByRole("button", { name: /This step has problems/ }))
    .toBeVisible();
  await windowStill(page, "editor-panel-problems-hidden");
});

test("a member reads a step's rows without edit controls", async ({ page }) => {
  await open(page, isPhone(page) ? null : { width: 1440, height: 900 }, {
    role: "developer",
  });
  await card(page, "start").click();
  if (isPhone(page)) {
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByTestId("editor-step-bar").click();
  }
  await expect(page.getByRole("button", { name: "Delete" })).toHaveCount(0);
  await windowStill(page, "editor-panel-member");
});

test("history opens in the same place, straight away on a phone", async ({ page }) => {
  await open(page, isPhone(page) ? null : { width: 1440, height: 900 });
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "History", exact: true }).click();
  if (isPhone(page)) {
    await expect(page.getByRole("dialog", { name: "Draft history" }))
      .toBeVisible();
  } else {
    const panel = page.getByRole("complementary", { name: "Draft history" });
    await expect(panel).toBeVisible();
    await expect(panel.locator("[data-panel-title]")).toBeFocused();
    await expect(panel.getByRole("button", { name: "Hide panel" }))
      .toHaveCount(0);
  }
  await windowStill(page, "editor-panel-history");
});
