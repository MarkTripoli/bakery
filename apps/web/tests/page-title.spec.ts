import { expect, test } from "@playwright/test";
import {
  adminMachinesFixture,
  MACHINE_ID,
} from "./helpers/machines-fixture.ts";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";

registerPageHealth(test);

test.use({ viewport: { width: 1440, height: 900 } });

test("Machines reads Machines · Bakery in the tab", async ({ page }) => {
  await adminMachinesFixture(page);
  await page.goto("/machines");
  await expect(page).toHaveTitle("Machines · Bakery");
});

test("a machine's page names the machine, and the title follows navigation", async ({ page }) => {
  await adminMachinesFixture(page);
  await page.goto(`/machines/${MACHINE_ID}`);
  const heading = page.getByRole("heading", { level: 1 }).first();
  await expect(heading).not.toHaveText("");
  const name = (await heading.innerText()).trim();
  await expect(page).toHaveTitle(`${name} · Machines · Bakery`);
  await page.getByRole("navigation", { name: "Breadcrumb" })
    .getByRole("link", { name: "Machines" }).click();
  await expect(page).toHaveURL(/\/machines$/);
  await expect(page).toHaveTitle("Machines · Bakery");
});

test("a settings sub-page names the page and its area", async ({ page }) => {
  await mockAuthenticatedSession(page);
  await page.goto("/settings/security/passkeys");
  await expect(page).toHaveTitle(/^.+ · Settings · Bakery$/);
});
