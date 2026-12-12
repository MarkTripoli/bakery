import { expect, test } from "@playwright/test";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";

const regions = [
  { path: "/settings/security/passkeys", size: { width: 390, height: 389 } },
  { path: "/settings/security", size: { width: 390, height: 1088 } },
  { path: "/settings/sessions", size: { width: 390, height: 301 } },
  { path: "/settings/security/password", size: { width: 390, height: 533 } },
] as const;

test.use({ viewport: { width: 390, height: 844 } });

for (const region of regions) {
  test(`phone main keeps its compared box: ${region.path}`, async ({ page }) => {
    await mockAuthenticatedSession(page);
    await page.goto(region.path);
    const main = page.locator("main");
    await expect(main).toBeVisible();
    const box = await main.boundingBox();
    expect(box).not.toBeNull();
    expect({
      width: Math.round(box?.width ?? 0),
      height: Math.round(box?.height ?? 0),
    }).toEqual(region.size);
  });
}
