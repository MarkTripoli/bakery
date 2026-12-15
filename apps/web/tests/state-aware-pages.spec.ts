import { expect, test } from "@playwright/test";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

const SIGNED_OUT_ONLY = [
  "/sign-in",
  "/register",
  "/sign-in/two-factor",
  "/sign-in/recovery-code",
  "/setup",
];

test.describe("pages that depend on who you are", () => {
  for (const path of SIGNED_OUT_ONLY) {
    test(`signed in, ${path} sends you to New task`, async ({ page }) => {
      await mockAuthenticatedSession(page);
      await page.goto(path);
      await expect(page).toHaveURL("/tasks/new");
    });
  }

  const INVITATION = "3f2b8c1d-4e5a-4b6c-8d7e-9f0a1b2c3d4e";
  for (const path of ["/sign-in", "/register"]) {
    test(`signed in, ${path} with an invitation opens that invitation`, async ({ page }) => {
      await mockAuthenticatedSession(page);
      await page.goto(`${path}?invitation=${INVITATION}`);
      await expect(page).toHaveURL(`/invitations/${INVITATION}`);
    });

    test(`signed in, ${path} with a malformed invitation sends you to New task`, async ({ page }) => {
      await mockAuthenticatedSession(page);
      await page.goto(`${path}?invitation=not-a-uuid`);
      await expect(page).toHaveURL("/tasks/new");
    });
  }

  test("signed in, sign-in returns you to the page you were on", async ({ page }) => {
    await mockAuthenticatedSession(page);
    await page.addInitScript(() =>
      sessionStorage.setItem("bakery.auth.returnTo.v1", "/settings/appearance")
    );
    await page.goto("/sign-in");
    await expect(page).toHaveURL("/settings/appearance");
  });

  test("two-factor off, the turn-off page says so and links to set it up", async ({ page }) => {
    await mockAuthenticatedSession(page);
    await page.goto("/settings/security/two-factor/disable");
    const off = page.getByTestId("totp-disable-off");
    await expect(off.getByText("Two-factor authentication is off"))
      .toBeVisible();
    await expect(
      off.getByText("There is nothing to turn off.", { exact: false }),
    )
      .toBeVisible();
    await expect(page.getByLabel("Code")).toHaveCount(0);
    await still(page, "two-factor-disable-when-off");
    await off.getByRole("button", { name: "Set up two-factor authentication" })
      .click();
    await expect(page).toHaveURL("/settings/security/two-factor/setup");
  });

  test("two-factor off, the backup codes page says so and links to set it up", async ({ page }) => {
    await mockAuthenticatedSession(page);
    await page.goto("/settings/security/two-factor/backup-codes");
    const off = page.getByTestId("backup-codes-off");
    await expect(
      off.getByText("Backup codes come with two-factor authentication.", {
        exact: false,
      }),
    ).toBeVisible();
    await still(page, "backup-codes-when-off");
    await off.getByRole("button", { name: "Set up two-factor authentication" })
      .click();
    await expect(page).toHaveURL("/settings/security/two-factor/setup");
  });

  test("revoking a client with none chosen goes back to the client list", async ({ page }) => {
    await mockAuthenticatedSession(page);
    await page.goto("/settings/clients/revoke");
    await expect(page).toHaveURL(
      "/settings/organization/integrations/clients",
    );
  });
});
