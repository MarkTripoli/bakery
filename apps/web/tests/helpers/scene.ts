import { expect, type Locator } from "@playwright/test";

export async function expectScene(block: Locator, id: string) {
  const art = block.locator('[data-ui-component="scene"], [data-slot="scene"]');
  await expect(art).toHaveAttribute("data-scene", id);
  await expect(art).toHaveAttribute("alt", "");
  await expect.poll(() =>
    art.evaluate((image: HTMLImageElement) =>
      image.complete && image.naturalWidth > 0
    )
  ).toBe(true);
}
