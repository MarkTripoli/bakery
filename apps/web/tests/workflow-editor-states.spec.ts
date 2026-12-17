import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  definition,
  libraryFixture,
  uuid,
  type VersionRow,
} from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { windowStill } from "./helpers/stills.ts";

registerPageHealth(test);

const STEPS = [
  { id: "research", uses: "rpi.research" },
  { id: "implement", uses: "harness.implement" },
];
const LIVE = definition(10, "Release train", { activeVersionId: uuid(1001) });
const EDIT = `/library/workflows/${LIVE.id}/edit`;
const VERSIONS: VersionRow[] = [{
  id: uuid(1001),
  workflowId: uuid(10),
  revision: 1,
  status: "published",
  steps: STEPS,
}];

async function topOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("the diagram has no box");
  return box.y;
}

async function open(
  page: Page,
  options: Parameters<typeof libraryFixture>[1],
) {
  if ((page.viewportSize()?.width ?? 0) >= 744) {
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  return await libraryFixture(page, { workflows: [LIVE], ...options });
}

test("a failed load says so and Try again opens the editor", async ({ page }) => {
  const seen = await open(page, { versions: VERSIONS, editorLoad: "fail" });
  await page.goto(EDIT);
  const failed = page.getByRole("heading", {
    name: "This workflow could not be loaded",
  });
  await expect(failed).toBeVisible();
  await expect(page.getByText("Nothing was changed. Try again in a moment."))
    .toBeVisible();
  await expect(page.getByText("This workflow has no steps to edit"))
    .toHaveCount(0);
  await expect(page.getByTestId("editor-eyebrow")).toHaveText("Workflow");
  await expect(page.getByRole("button", { name: "Publish" })).toHaveCount(0);
  await windowStill(page, "editor-load-failed");
  seen.healLoad();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator("[data-card='research']")).toBeVisible();
  await expect(failed).toHaveCount(0);
});

test("loading shows the editor's layout in place and the diagram replaces it", async ({ page }) => {
  const seen = await open(page, { versions: VERSIONS, editorLoad: "hold" });
  await page.goto(EDIT);
  const frame = page.locator(
    ".ui-canvas-frame__loading, [data-slot=canvas-frame-loading]",
  );
  await expect(frame).toBeVisible();
  await expect(
    page.locator('[data-ui-region="workflow-readouts"] [data-slot="skeleton"]'),
  )
    .toHaveCount(3);
  await expect(page.locator('[data-ui-region="workflow-check"]'))
    .toHaveCount(0);
  await expect(page.locator('[data-ui-region="workflow-check-placeholder"]'))
    .toBeVisible();
  await expect(page.getByTestId("editor-dock")).toHaveCount(0);
  const diagram = page.locator('[data-ui-region="workflow-diagram"]');
  const loadingTop = await topOf(diagram);
  await expect(
    page.getByRole("status").filter({ hasText: "Loading the workflow." }),
  ).toHaveCount(1);
  await expect(page.getByTestId("editor-eyebrow")).toHaveText("Workflow");
  await expect(page.getByRole("button", { name: "Publish" })).toHaveCount(0);
  await windowStill(page, "editor-loading", { settle: false });
  seen.release();
  await expect(page.locator("[data-card='research']")).toBeVisible();
  await expect(
    page.locator('[data-ui-region="workflow-readouts"] [data-slot="skeleton"]'),
  )
    .toHaveCount(0);
  await expect(page.locator('[data-ui-region="workflow-check"]')).toBeVisible();
  await expect(page.locator('[data-ui-region="workflow-check-placeholder"]'))
    .toHaveCount(0);
  const readyTop = await topOf(diagram);
  expect(Math.abs(readyTop - loadingTop)).toBeLessThanOrEqual(2);
});

test("a workflow with no version says it has no steps and links back", async ({ page }) => {
  await open(page, { versions: [] });
  await page.goto(EDIT);
  await expect(page.getByText("This workflow has no steps to edit"))
    .toBeVisible();
  await expect(
    page.getByText(
      "It has no saved version yet. Go back to the workflow to see its details.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to the workflow" }).first())
    .toHaveAttribute("href", `/library/workflows/${LIVE.id}`);
  await expect(page.getByTestId("editor-eyebrow")).toHaveText("Workflow");
  await windowStill(page, "editor-no-version");
});
