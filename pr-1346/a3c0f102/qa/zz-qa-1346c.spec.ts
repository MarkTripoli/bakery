import { expect, test } from "@playwright/test";
import { issuesFixture, ready, type Seed, uuid } from "./helpers/issues-fixture.ts";

const out = process.env.BAKERY_EVIDENCE_DIR!;
const log = (name: string, value: unknown) => console.log("QAR " + name + " " + JSON.stringify(value));
const checks = [...ready, { id: "acceptance_present", status: "pass", reason: "ok" }, { id: "dependencies_satisfied", status: "pass", reason: "ok" }] as Seed["checks"];
const READY: Seed = { number: 201, title: "Write the release notes", verdict: "ready", checks, body: "Acceptance criteria: notes cover every change.", links: { parent: null, subIssuesTotal: 0, blockedBy: [], blockingTotal: 0 } };

for (const size of [{ name: "desktop", width: 1440, height: 900 }, { name: "phone", width: 390, height: 844 }]) {
  test("QA start refused " + size.name, async ({ page }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    const seen = await issuesFixture(page, { open: [READY], start: "notReady" });
    await page.goto("/issues/" + uuid(201));
    await expect(page.getByRole("heading", { level: 1, name: /release notes/ })).toBeVisible();
    await page.getByRole("button", { name: "Start work" }).first().click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByLabel("Workflow").selectOption("content-factory");
    log("dialog " + size.name, await dialog.innerText());
    await page.screenshot({ path: out + "/start-written-dialog-" + size.name + ".png" });
    await dialog.getByRole("button", { name: "Start work" }).click();
    await expect(page.locator("[data-start-notice]")).toBeVisible();
    await page.waitForTimeout(1200);
    log("sent " + size.name, seen.starts);
    log("page " + size.name, (await page.locator("main").innerText()).replace(/\n+/g, " | ").slice(0, 700));
    await page.screenshot({ path: out + "/start-written-refused-" + size.name + ".png", fullPage: true });
  });
}
