import { expect } from "@playwright/test";

export async function openRunTool(page, timeout = 45_000) {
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
  await expect(panel).toHaveAttribute("data-tool", "run");
  return panel;
}

export async function openRawOutput(page, timeout = 45_000) {
  await openRunTool(page, timeout);
  const rawOutput = page.locator('[data-ui-region="run-raw-output"]');
  await rawOutput.waitFor({ state: "visible", timeout });
  return rawOutput;
}

export async function showRunSteps(page, timeout = 45_000) {
  const sheet = page.locator('[role="dialog"][data-ui-region="tool-panel"]');
  if (await sheet.count() > 0) {
    await sheet.getByRole("button", { name: "Close tools", exact: true })
      .click();
    await expect(sheet).toHaveCount(0);
  }
  const toggle = page.locator('[data-slot="run-steps-toggle"]');
  await expect(toggle).toBeVisible({ timeout });
  if (await toggle.getAttribute("aria-expanded") !== "true") {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}
