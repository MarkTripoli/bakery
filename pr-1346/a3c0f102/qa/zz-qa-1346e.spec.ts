import { expect, test } from "@playwright/test";
import { batch, batchesFixture, batchId, STOREFRONT } from "./helpers/batches-fixture.ts";

const out = process.env.BAKERY_EVIDENCE_DIR!;

for (const size of [{ name: "desktop", width: 1440, height: 900 }, { name: "phone", width: 390, height: 844 }]) {
  test("QA written content batch paused " + size.name, async ({ page }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    await batchesFixture(page, { batches: [batch({ id: batchId(2), repositoryId: STOREFRONT.id, presetId: "content-factory", state: "paused", pauseReason: "workflow_cannot_start" })] });
    await page.goto("/issues/batches/" + batchId(2));
    await expect(page.getByText(/can no longer start/)).toBeVisible();
    console.log("QAR paused " + size.name + " " + JSON.stringify((await page.locator("main").innerText()).replace(/\n+/g, " | ").slice(0, 600)));
    await page.screenshot({ path: out + "/batch-paused-written-" + size.name + ".png", fullPage: true });
  });
}
