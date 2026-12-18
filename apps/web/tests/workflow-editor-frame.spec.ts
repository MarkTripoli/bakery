import { expect, type Page, test } from "@playwright/test";
import { definition, libraryFixture, uuid } from "./helpers/library-fixture.ts";
import { openDraftHistory } from "./helpers/workflow-dock.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { windowStill } from "./helpers/stills.ts";

registerPageHealth(test);

const STEPS = [
  { id: "research", uses: "rpi.research" },
  { id: "implement", uses: "harness.implement" },
  { id: "review", uses: "review.independent" },
];
const LIVE = definition(10, "Release train", { activeVersionId: uuid(1001) });
const DRAFT_ONLY = definition(10, "Release train", { activeVersionId: null });
const EDIT = `/library/workflows/${LIVE.id}/edit`;

const head = (page: Page) =>
  page.locator('[data-ui-region="workflow-editor-head"]');
const readout = (page: Page, label: string) =>
  page.locator('[data-ui-region="workflow-readouts"]').locator(
    '[data-ui-component="statTile"]',
    { has: page.getByText(label, { exact: true }) },
  );

async function open(
  page: Page,
  options: Parameters<typeof libraryFixture>[1] = {},
) {
  const width = page.viewportSize()?.width ?? 0;
  if (width > 743) await page.setViewportSize({ width: 1440, height: 900 });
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
        steps: [...STEPS, { id: "fix", uses: "harness.implement" }],
      },
    ],
    ...options,
  });
  await page.goto(EDIT);
  await expect(page.locator("[data-card='research']")).toBeVisible();
}

test("the editor names the live version, counts its steps and says it is ready", async ({ page }) => {
  await open(page);
  await expect(head(page).getByTestId("editor-eyebrow")).toHaveText(
    "Workflow · Version 3",
  );
  await expect(readout(page, "Steps")).toContainText("4");
  await expect(readout(page, "Agent steps")).toContainText("4");
  await expect(readout(page, "Approvals")).toContainText("0");
  await expect(head(page).getByTestId("editor-problems")).toHaveText(
    "Ready to publish",
  );
  await expect(
    head(page).getByRole("button", { name: "Publish", exact: true }),
  ).toBeVisible();
  await windowStill(page, "editor-frame");
});

test("a selected step opens its panel beside the graph", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) < 744, "wide windows only");
  await open(page);
  await page.locator("[data-card='implement']").getByRole("button").first()
    .click();
  await expect(
    page.getByRole("complementary", { name: "The selected step" }),
  ).toBeVisible();
  await windowStill(page, "editor-frame-step");
});

test("a workflow nothing uses yet says it is a draft", async ({ page }) => {
  await open(page, {
    workflows: [DRAFT_ONLY],
    versions: [{
      id: uuid(1002),
      workflowId: LIVE.id,
      revision: 1,
      status: "draft",
      steps: [...STEPS],
    }],
  });
  await expect(head(page).getByTestId("editor-eyebrow")).toHaveText(
    "Workflow · Draft, not live yet",
  );
  await expect(head(page).getByTestId("editor-problems")).toBeVisible();
  await windowStill(page, "editor-frame-draft");
});

test("problems are one button in the check line that opens each with Show me", async ({ page }) => {
  await open(page, { validation: "errors" });
  const problems = head(page).getByTestId("editor-problems");
  await expect(problems).toHaveText(
    "2 problems in 1 step to fix before publishing",
  );
  await problems.click();
  await expect(page.getByTestId("editor-problem-list")).toBeVisible();
  await windowStill(page, "editor-frame-problems");
});

test("View as code sits in More beside Publish and History sits on the dock", async ({ page }) => {
  await open(page);
  await head(page).getByRole("button", { name: "More", exact: true }).click();
  const menu = page.getByRole("group", { name: "More workflow actions" });
  await expect(menu.getByRole("button", { name: "History", exact: true }))
    .toHaveCount(0);
  await expect(menu.getByRole("button", { name: "View as code", exact: true }))
    .toBeVisible();
  await windowStill(page, "editor-frame-more");
  await page.keyboard.press("Escape");
  await openDraftHistory(page);
  await expect(page.locator("#editor-draft-history")).toBeVisible();
});
