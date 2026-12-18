import { expect, type Locator } from "@playwright/test";

export async function expectListState(
  block: Locator,
  kind: "empty" | "error" | "no-access",
  failure?: "server-error" | "offline",
) {
  await expect(block.locator('[data-slot="list-state"]')).toHaveAttribute(
    "data-state-kind",
    kind,
  );
  if (failure !== undefined) {
    await expect(block).toHaveAttribute("data-failure", failure);
  }
}
