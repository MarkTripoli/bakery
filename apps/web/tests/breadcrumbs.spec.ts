import { expect, type Page, test } from "@playwright/test";
import {
  adminMachinesFixture,
  MACHINE_ID,
} from "./helpers/machines-fixture.ts";
import { issuesFixture, OPEN, uuid } from "./helpers/issues-fixture.ts";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";
import {
  application,
  projectsFixture,
  repository,
} from "./helpers/projects-fixture.ts";
import { filesFixture } from "./helpers/files-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { shot } from "./helpers/real-api.ts";

registerPageHealth(test);

/**
 * The trail in the top bar (design-ux, #56 part 3): every crumb except the
 * last leads to its page, the last is the current page, and the first crumb
 * leads to its area's first page. A click moves within the app.
 */

test.use({ viewport: { width: 1440, height: 900 } });

const trail = (page: Page) =>
  page.getByRole("navigation", { name: "Breadcrumb" });

test("Machines: the trail starts at Machines, the current page", async ({ page }) => {
  await adminMachinesFixture(page);
  await page.goto("/machines");
  await expect(trail(page).getByText("Machines")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(trail(page).getByRole("link")).toHaveCount(0);
  await expect(trail(page)).not.toContainText("Settings");
  await page.mouse.move(900, 600);
  await shot(page, "breadcrumbs-machines", [], {
    windowOnly: true,
    only: "desktop",
  });
});

test("a machine's page links to Machines, and a click moves without a page load", async ({ page }) => {
  await adminMachinesFixture(page);
  await page.goto(`/machines/${MACHINE_ID}`);
  const links = trail(page).getByRole("link");
  await expect(links).toHaveText(["Machines"]);
  await expect(links.nth(0)).toHaveAttribute("href", "/machines");
  await expect(trail(page).locator("[aria-current=page]")).toHaveCount(1);
  // A page load would drop this marker.
  await page.evaluate(() => {
    (globalThis as unknown as { __kept: number }).__kept = 1;
  });
  await links.nth(0).click();
  await expect(page).toHaveURL(/\/machines$/);
  expect(
    await page.evaluate(() =>
      (globalThis as unknown as { __kept: number }).__kept
    ),
  ).toBe(1);
});

test("a settings sub-page: Settings leads to the Settings page, the section to its own", async ({ page }) => {
  await mockAuthenticatedSession(page);
  await page.goto("/settings/security/passkeys");
  await expect(trail(page).getByRole("link", { name: "Settings" }))
    .toHaveAttribute("href", "/settings");
  await expect(
    trail(page).getByRole("link", { name: "Account & security" }),
  ).toHaveAttribute("href", /\/settings\/security$/);
  await expect(trail(page).locator("[aria-current=page]")).toHaveCount(1);
  await page.mouse.move(900, 600);
  await shot(page, "breadcrumbs-settings", [], {
    windowOnly: true,
    only: "desktop",
  });
});

test("a crumb takes keyboard focus with a visible ring and opens with Enter", async ({ page }) => {
  await adminMachinesFixture(page);
  await page.goto(`/machines/${MACHINE_ID}`);
  const machines = trail(page).getByRole("link", { name: "Machines" });
  await machines.focus();
  await expect(machines).toBeFocused();
  const ring = await machines.evaluate((node) => {
    const style = getComputedStyle(node);
    return { outline: style.outlineStyle, width: style.outlineWidth };
  });
  expect(ring.outline).not.toBe("none");
  await page.mouse.move(900, 600);
  await shot(page, "breadcrumbs-focus", [], {
    windowOnly: true,
    only: "desktop",
  });
  // A capture resizes the window, which can drop focus: take it back.
  await machines.focus();
  await expect(machines).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/machines$/);
});

test("an issue's page leads back to Issues, with the issue as the current page", async ({ page }) => {
  await issuesFixture(page, { open: OPEN });
  await page.goto(`/tasks/issues/${uuid(201)}`);
  const links = trail(page).getByRole("link");
  await expect(links).toHaveText(["Tasks", "From issues"]);
  await expect(links.nth(0)).toHaveAttribute("href", "/tasks");
  await expect(links.nth(1)).toHaveAttribute("href", "/tasks/issues");
  await expect(trail(page).getByText("#201")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.mouse.move(900, 600);
  await shot(page, "breadcrumbs-issue", [], {
    windowOnly: true,
    only: "desktop",
  });
  await page.evaluate(() => {
    (globalThis as unknown as { __kept: number }).__kept = 1;
  });
  await links.nth(1).click();
  await expect(page).toHaveURL(/\/tasks\/issues$/);
  expect(
    await page.evaluate(() =>
      (globalThis as unknown as { __kept: number }).__kept
    ),
  ).toBe(1);
});

test("the Repositories list leads back to Settings", async ({ page }) => {
  await projectsFixture(page, {
    applications: [application(1, "Payments")],
    repositories: [repository(1, application(1, "Payments").id, "ledger")],
    offered: [],
  });
  await page.goto("/projects");
  await expect(trail(page).getByRole("link")).toHaveText(["Settings"]);
  await expect(trail(page).getByRole("link", { name: "Settings" }))
    .toHaveAttribute("href", "/settings");
  await expect(trail(page).getByText("Repositories")).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("a folder crumb in Files moves up without a page load", async ({ page }) => {
  await filesFixture(page);
  await page.goto(`/files/projects/web-app?file=${uuid(40)}`);
  const folder = page.getByRole("navigation", { name: "Folder path" })
    .getByRole("link", { name: "web-app" });
  await expect(folder).toHaveAttribute("href", "/files/projects/web-app");
  await page.evaluate(() => {
    (globalThis as unknown as { __kept: number }).__kept = 1;
  });
  await folder.click();
  await expect(page).toHaveURL(/\/files\/projects\/web-app$/);
  await expect(page.getByTestId("file-details")).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      (globalThis as unknown as { __kept: number }).__kept
    ),
  ).toBe(1);
});
