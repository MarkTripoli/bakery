import { expect, test } from "@playwright/test";
import { definition, uuid } from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { lastCard, savedInput, stepEditor } from "./helpers/step-editor.ts";
import { still, wideWindow } from "./helpers/stills.ts";
import { openStepSheet } from "./helpers/workflow-step-sheet.ts";

registerPageHealth(test);

const CHECK = definition(11, "Check the release", {
  activeVersionId: uuid(2003),
});
const others = {
  workflows: [CHECK],
  versions: [{
    id: uuid(2003),
    workflowId: CHECK.id,
    revision: 3,
    status: "published",
    steps: [{ id: "check", uses: "task.brief" }],
    inputs: {
      summary: { type: "string", required: true },
      ticket: { type: "string" },
    },
  }],
};

test.describe("workflow editor: Start a workflow", () => {
  test("a new step picks a published workflow, fills its inputs and survives a reload", async ({ page }) => {
    await wideWindow(page);
    const server = await stepEditor(page, { others });
    await page.getByRole("button", { name: /Add a step after/ }).last().click();
    await page.getByTestId("step-picker")
      .locator("[data-pick-step='workflow.start']").click();
    await openStepSheet(page);
    await expect(lastCard(page)).toContainText("Needs setup");
    await still(page, "start-workflow-empty");
    await page.getByRole("combobox", { name: "Workflow to start" })
      .selectOption(CHECK.id);
    await expect(
      page.getByText("Fill in summary. The workflow you start needs it.")
        .first(),
    ).toBeVisible();
    await page.getByRole("textbox", { name: "summary", exact: true })
      .fill("Ship $5 plan");
    await expect(lastCard(page)).toContainText("Start Check the release");
    await expect.poll(() => savedInput(server.saves.at(-1), "workflow.start"))
      .toEqual({
        workflow: CHECK.id,
        with: { summary: "Ship $5 plan" },
      });
    await still(page, "start-workflow-filled");
    await page.reload();
    await expect(page.locator("[data-card]").last())
      .toContainText("Start Check the release");
  });
});
