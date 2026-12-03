import { expect, test } from "@playwright/test";
import { batchesFixture, STOREFRONT } from "./helpers/batches-fixture.ts";
import { presetRead } from "./helpers/preset-read.ts";

const out = process.env.BAKERY_EVIDENCE_DIR!;

for (const size of [{ name: "desktop", width: 1440, height: 900 }, { name: "phone", width: 390, height: 844 }]) {
  test("QA batch new written content without default agents " + size.name, async ({ page }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    const { seen } = await batchesFixture(page, { workflows: { [STOREFRONT.id]: "fixed-coding" } });
    await page.route("**/v1/workflow-presets*", (route) => route.fulfill({ json: { items: (["fixed-coding", "content-factory"] as const).map((id) => presetRead({ id, revision: 1, digest: "a".repeat(64), nameKey: "workflowPresets." + id + ".name", steps: [{ id: "brief", uses: "task.brief" }], defaultBudgetLimitUsd: "5.00", availability: id === "content-factory" ? { minimumBudgetLimitUsd: null, status: "setup_required", reasons: ["default_writer_agent_unset", "default_reviewer_agent_unset"] } : { minimumBudgetLimitUsd: null, status: "ready", reasons: [] } })), nextCursor: null } }));
    await page.goto("/issues/batches/new?repository=" + STOREFRONT.id);
    await page.getByLabel("Workflow for every issue in this batch").selectOption("content-factory");
    const notice = page.locator("#batch-workflow-setup");
    await expect(notice).toBeVisible();
    await page.getByLabel("Spend").fill("40");
    await page.getByRole("radio", { name: "Carry on by itself" }).check();
    await page.getByRole("button", { name: "Start batch" }).click();
    await expect(notice).toBeFocused();
    await page.waitForTimeout(800);
    console.log("QAR batch new " + size.name + " " + JSON.stringify({ notice: await notice.innerText(), links: await notice.getByRole("link").count(), created: seen.created.length }));
    await page.screenshot({ path: out + "/batch-new-needs-default-agents-" + size.name + ".png" });
  });
}
