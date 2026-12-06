import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const enabled = process.env.BAKERY_REAL_API === "1";

async function isBootstrapped(page: Page): Promise<boolean> {
  const response = await page.request.get("/v1/installation/status");
  expect(
    response.ok(),
    `installation status probe failed: ${response.status()}`,
  ).toBe(true);
  const body = await response.json() as { bootstrapped?: boolean };
  return body.bootstrapped === true;
}

test.describe("real API boundary", () => {
  test.skip(
    !enabled,
    "set BAKERY_REAL_API=1 with the web server proxied to a running API",
  );

  test("redirects to sign-in and remembers the deep link for a real AUTH_REQUIRED Problem", async ({ page }) => {
    try {
      // On CI's fresh, zero-user database this file's own probe can race
      // `auth-journey.spec.ts`'s `beforeAll` seed (which is what actually
      // bootstraps the stack) — poll for up to 30s before concluding the
      // stack is genuinely unbootstrapped, rather than skipping on the
      // first unlucky read.
      await expect.poll(() => isBootstrapped(page), { timeout: 30_000 })
        .toBe(true);
    } catch {
      test.skip(
        true,
        "stack not bootstrapped — run pnpm createsuperuser first",
      );
    }

    await page.goto("/__fixtures__/api-boundary?from=smoke#check");
    await page.getByRole("button", { name: "Open action" }).click();

    await expect(page).toHaveURL("/sign-in");
    await expect.poll(() =>
      page.evaluate(() => sessionStorage.getItem("bakery.auth.returnTo.v1"))
    ).toBe("/__fixtures__/api-boundary?from=smoke#check");
  });
});
