import { expect, test } from "@playwright/test";
import { issuesFixture, ready, type Seed, uuid } from "./helpers/issues-fixture.ts";
import { batchesFixture, WEB } from "./helpers/batches-fixture.ts";

const out = process.env.BAKERY_EVIDENCE_DIR!;
const log = (name: string, value: unknown) => console.log("QAR " + name + " " + JSON.stringify(value));
const checks = [...ready, { id: "acceptance_present", status: "pass", reason: "ok" }, { id: "dependencies_satisfied", status: "pass", reason: "ok" }] as Seed["checks"];
const READY: Seed = { number: 201, title: "Write the release notes", verdict: "ready", checks, body: "Acceptance criteria: notes cover every change.", links: { parent: null, subIssuesTotal: 0, blockedBy: [], blockingTotal: 0 } };
const WAITS: Seed = { ...READY, number: 202, title: "Write the upgrade guide", verdict: "waiting", checks: [...ready, { id: "preset_ready", status: "wait", reason: "preset_setup_required", evidence: ["preset:content-factory", "availability:default_writer_agent_unset", "availability:default_reviewer_agent_unset"] }] as Seed["checks"] };

for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "phone", width: 390, height: 844 }]) {
  test.describe(viewport.name, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("start dialog on a Written content repository", async ({ page }) => {
      const seen = await issuesFixture(page, { open: [READY, WAITS], sourcePreset: "content-factory" as never });
      await page.goto("/issues/" + uuid(201));
      await expect(page.getByRole("heading", { level: 1, name: /Write the release notes/ })).toBeVisible();
      log("card", await page.getByText(/Uses .* in acme\/web/).allInnerTexts());
      await page.getByRole("button", { name: "Start work" }).first().click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toBeVisible();
      const field = dialog.getByLabel("Workflow");
      log("dialog value", await field.inputValue());
      log("dialog selected", await field.evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]?.textContent));
      log("dialog options", await field.locator("option").allInnerTexts());
      log("dialog text", await dialog.innerText());
      await page.screenshot({ path: out + "/start-dialog-" + viewport.name + ".png" });
      await dialog.getByRole("button", { name: "Start work" }).click();
      await expect.poll(() => seen.starts.length).toBe(1);
      log("sent", seen.starts[0]);
    });

    test("waiting card for missing default agents", async ({ page }) => {
      await issuesFixture(page, { open: [READY, WAITS], sourcePreset: "content-factory" as never });
      await page.goto("/issues/" + uuid(202));
      await expect(page.getByRole("heading", { level: 1, name: /upgrade guide/ })).toBeVisible();
      const card = page.getByRole("complementary", { name: "Can Bakery start this?" }).or(page.getByRole("region", { name: "Can Bakery start this?" })).first();
      await expect(card).toContainText("Waiting");
      log("waiting card", await card.innerText());
      await card.scrollIntoViewIfNeeded();
      await page.screenshot({ path: out + "/waiting-card-" + viewport.name + ".png" });
    });

    test("batch start on a Written content repository", async ({ page }) => {
      const { seen } = await batchesFixture(page, { workflows: { [WEB.id]: "content-factory" as never } });
      await page.goto("/issues/batches/new?repository=" + WEB.id);
      const field = page.getByLabel("Workflow for every issue in this batch");
      await expect(page.getByTestId("batch-workflow-choice")).toContainText("is set to this workflow");
      log("batch value", await field.inputValue());
      log("batch selected", await field.evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]?.textContent));
      log("batch choice", await page.getByTestId("batch-workflow-choice").innerText());
      log("batch plan", await page.getByTestId("batch-plan").innerText());
      await page.getByTestId("batch-workflow-choice").scrollIntoViewIfNeeded();
      await page.screenshot({ path: out + "/batch-start-" + viewport.name + ".png", fullPage: true });
      await page.getByLabel("Spend").fill("40");
      await page.getByRole("radio", { name: "Carry on by itself" }).check();
      await page.getByRole("button", { name: "Start batch" }).click();
      await page.waitForTimeout(1500);
      log("batch sent", seen.created.map((body) => body.presetId));
      log("batch url", page.url().replace(/^https?:\/\/[^/]+/, ""));
      log("batch errors", await page.getByRole("alert").allInnerTexts());
      await page.screenshot({ path: out + "/batch-after-start-" + viewport.name + ".png", fullPage: true });
    });
  });
}
