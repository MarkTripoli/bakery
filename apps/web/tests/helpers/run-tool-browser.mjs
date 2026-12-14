import { expect } from "@playwright/test";

export async function openRawOutput(page, timeout = 45_000) {
  const panel = page.locator('[data-ui-region="tool-panel"]');
  const buttons = page.locator('[data-ui-region="tool-buttons"]');
  await expect(panel.or(buttons).first()).toBeVisible({ timeout });
  if (await panel.count() === 0) {
    if (await buttons.getAttribute("role") === "group") {
      await buttons.getByRole("button", { name: "Run", exact: true }).click();
    } else {
      await buttons.click();
    }
  }
  await expect(panel).toBeVisible();
  if (await panel.getAttribute("data-tool") !== "run") {
    await panel.getByRole("tab", { name: "Run", exact: true }).click();
  }
  const rawOutput = page.locator('[data-ui-region="run-raw-output"]');
  await rawOutput.waitFor({ state: "visible", timeout });
  return rawOutput;
}
