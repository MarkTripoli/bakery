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

test("a team's side panel says how often the same two seats can pass work back and forth", async ({ page }) => {
  await editor(page, "agent.freeform");
  await page.getByText("Team: Draft and review").first().click();
  await expect(
    page.getByText(
      "The same two seats can pass work back and forth up to 3 times.",
    ).locator("visible=true"),
  ).toBeVisible();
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
