import { expect, type Page, test } from "@playwright/test";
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

async function navigateInApp(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState({}, "", to);
    dispatchEvent(new PopStateEvent("popstate"));
  }, path);
}

async function pageHeading(page: Page) {
  const heading = page.locator("h1").first();
  await expect(heading).not.toHaveText("");
  return ((await heading.textContent()) ?? "").trim();
}

test("signing out leaves no stale page name in the tab", async ({ page }) => {
  await adminMachinesFixture(page);
  let signedOut = false;
  await page.route("**/v1/me", (route) =>
    signedOut
      ? route.fulfill({
        status: 401,
        contentType: "application/problem+json",
        body: JSON.stringify({
          type: "https://bakery.example/problems/auth-required",
          title: "Authentication required",
          status: 401,
          detail: "Authentication is required.",
          code: "AUTH_REQUIRED",
          requestId: "00000000-0000-4000-8000-000000000210",
          traceId: "00000000-0000-4000-8000-000000000211",
          retryable: false,
        }),
      })
      : route.fallback());
  await page.route(
    (url) => url.pathname.endsWith("/sign-out"),
    (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      signedOut = true;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: "{}",
      });
    },
  );
  await page.goto("/machines");
  await expect(page).toHaveTitle("Machines · Bakery");
  await navigateInApp(page, "/sign-out");
  await expect(page.getByTestId("sign-out-confirm")).toBeVisible();
  await expect(page).toHaveTitle(`${await pageHeading(page)} · Bakery`);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByTestId("sign-out-success")).toBeVisible();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL("/sign-in");
  await expect(page).toHaveTitle(`${await pageHeading(page)} · Bakery`);
  await expect(page).not.toHaveTitle(/Machines/);
});

test("a machine's loading and not-found states never name a placeholder", async ({ page }) => {
  await adminMachinesFixture(page);
  let releaseWorker = () => {};
  const workerHeld = new Promise<void>((resolve) => {
    releaseWorker = resolve;
  });
  await page.route(`**/v1/workers/${MACHINE_ID}`, async (route) => {
    await workerHeld;
    await route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ code: "NOT_FOUND" }),
    });
  });
  const titles: string[] = [];
  await page.exposeFunction("recordTitle", (title: string) => {
    titles.push(title);
  });
  await page.addInitScript(() => {
    const record = (globalThis as unknown as {
      recordTitle: (title: string) => void;
    }).recordTitle;
    new MutationObserver(() => record(document.title)).observe(
      document.documentElement,
      { childList: true, subtree: true, characterData: true },
    );
  });
  await page.goto(`/machines/${MACHINE_ID}`);
  await expect(page.getByRole("status", { name: /./ }).first()).toBeVisible();
  await expect(page).toHaveTitle("Machines · Bakery");
  releaseWorker();
  await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("");
  const missing = await pageHeading(page);
  await expect(page).toHaveTitle(`${missing} · Machines · Bakery`);
  const placeholder = titles.filter((title) =>
    title !== "Machines · Bakery" &&
    title !== `${missing} · Machines · Bakery` &&
    title !== "Bakery"
  );
  expect(placeholder).toEqual([]);
});

test("navigation is announced once, politely, with the new page title", async ({ page }) => {
  await adminMachinesFixture(page);
  await page.goto(`/machines/${MACHINE_ID}`);
  const announcer = page.getByTestId("route-announcer");
  await expect(announcer).toHaveAttribute("aria-live", "polite");
  await expect(page).toHaveTitle(/ · Machines · Bakery$/);
  await page.getByRole("navigation", { name: "Breadcrumb" })
    .getByRole("link", { name: "Machines" }).click();
  await expect(announcer).toHaveText("Machines · Bakery");
  const changes = await page.evaluate(() =>
    new Promise<number>((resolve) => {
      const node = document.querySelector("[data-testid='route-announcer']")!;
      let count = 0;
      const observer = new MutationObserver(() => count++);
      observer.observe(node, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      setTimeout(() => {
        observer.disconnect();
        resolve(count);
      }, 1500);
    })
  );
  expect(changes).toBe(0);
});
