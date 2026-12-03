import { expect, type Page, test } from "@playwright/test";
import { definition, libraryFixture, uuid } from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

const WORKFLOW = definition(10, "Draft and review", { activeVersionId: null });
const NOTICE = "Runs can't start this team yet. Make every seat an agent.";
const WRITER = {
  id: "writer",
  name: "Writer",
  uses: "agent.freeform",
  handsTo: ["reviewer"],
};
const REVIEWER = {
  id: "reviewer",
  name: "Reviewer",
  handsTo: ["writer", "done"],
};

async function editor(page: Page, reviewerUses: string) {
  await libraryFixture(page, {
    workflows: [{ ...WORKFLOW }],
    versions: [{
      id: uuid(1001),
      workflowId: WORKFLOW.id,
      revision: 1,
      status: "draft",
      steps: [{
        id: "team",
        name: "Draft and review",
        route: {
          entry: "writer",
          maxHops: 4,
          exits: ["done"],
          seats: [WRITER, { ...REVIEWER, uses: reviewerUses }],
        },
      }],
    }],
  });
  await page.route(
    (url) => url.pathname.endsWith("/memberships"),
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: [], nextCursor: null }),
      }),
  );
  await page.goto(`/library/workflows/${WORKFLOW.id}/edit`);
  await expect(page.getByText("Team: Draft and review").first()).toBeVisible();
}

async function expectClearOfPanel(page: Page, holds: string) {
  const canvas = page.locator("[data-ui-region='workflow-canvas']");
  const box = canvas.locator(".react-flow__node").filter({ hasText: holds });
  await expect(async () => {
    const room = (await canvas.boundingBox())!;
    const shown = (await box.boundingBox())!;
    expect(shown.x - room.x).toBeGreaterThanOrEqual(23.5);
    expect(room.x + room.width - shown.x - shown.width).toBeGreaterThanOrEqual(
      23.5,
    );
  }).toPass();
}

test("a team's side panel says how many handoffs two seats get, and covers none of the team", async ({ page }) => {
  await editor(page, "agent.freeform");
  await page.getByText("Team: Draft and review").first().click();
  await expect(
    page.getByText(
      "Up to 3 handoffs between the same two seats.",
    ).locator("visible=true"),
  ).toBeVisible();
  if (page.viewportSize()!.width > 700) {
    await expectClearOfPanel(page, "Up to 4 handoffs, then Writer decides.");
  }
  await still(page, "team-panel-limits");
});

test("a team of agent seats carries no notice", async ({ page }) => {
  await editor(page, "agent.freeform");
  await expect(page.getByText(NOTICE)).toHaveCount(0);
  await still(page, "team-box-agents");
});

test("a team with a person seat says runs cannot start it", async ({ page }) => {
  await editor(page, "human.approval");
  await expect(page.getByText(NOTICE).first()).toBeVisible();
  await still(page, "team-box-person");
});
