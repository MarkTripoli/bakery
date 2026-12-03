import { expect, type Page, test } from "@playwright/test";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { still } from "./helpers/stills.ts";

const problem = (status: number, code: string) => ({
  type: "about:blank",
  title: code,
  status,
  code,
  detail: "The server refused the request.",
  requestId: "00000000-0000-4000-8000-000000000110",
  traceId: "00000000-0000-4000-8000-000000000111",
  retryable: false,
});

async function refuseEverything(
  page: Page,
  role: "guest" | "developer",
  status: 403 | 404,
) {
  await page.route(
    "**/v1/**",
    (route) =>
      route.fulfill({
        status,
        contentType: "application/problem+json",
        json: problem(
          status,
          status === 403 ? "AUTH_FORBIDDEN" : "RESOURCE_NOT_FOUND",
        ),
      }),
  );
  await mockAuthenticatedSession(page);
  await page.route("**/v1/organizations", (route) =>
    route.fulfill({
      json: {
        items: [{
          id: MOCK_ORGANIZATION_ID,
          name: "Acme",
          slug: "acme",
          logo: null,
          metadata: {},
          defaultLocale: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          version: 1,
          role,
        }],
        nextCursor: null,
      },
    }));
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}`,
    (route) =>
      route.fulfill({
        status,
        contentType: "application/problem+json",
        json: problem(status, "RESOURCE_NOT_FOUND"),
      }),
  );
}

const PAGES = [
  { path: "/tasks", name: "Work" },
  { path: "/library", name: "Library" },
  { path: "/library?tab=agents", name: "Library" },
  { path: "/library?tab=skills", name: "Library" },
  { path: "/library?tab=memory", name: "Library" },
  { path: "/library?tab=evaluations", name: "Library" },
  { path: "/settings/organization/integrations", name: "Integrations" },
  { path: "/projects", name: "Projects" },
  { path: "/issues", name: "Issues" },
  { path: "/machines", name: "Machines" },
  { path: "/files", name: "Files" },
  { path: "/delivery", name: "Delivery" },
] as const;

const ID = "00000000-0000-4000-8000-000000000042";
const LINKED = [
  { path: `/library/workflows/${ID}`, name: "Library" },
  { path: `/library/agents/${ID}`, name: "Library" },
  { path: "/library/built-in/standard", name: "Library" },
  { path: `/machines/${ID}`, name: "Machines" },
  { path: `/projects/repositories/${ID}`, name: "Projects" },
  { path: `/settings/organization/integrations/${ID}`, name: "Integrations" },
] as const;

for (const { path, name } of LINKED) {
  test(`a guest following a link to ${path} is not told it is missing`, async ({ page }) => {
    await refuseEverything(page, "guest", 404);
    await page.goto(path);
    const state = page.getByTestId("no-access");
    await expect(state).toContainText(`You don’t have access to ${name}`);
    await expect(page.getByText(/not found|could not be loaded/i))
      .toHaveCount(0);
    await expect(page.getByRole("button", { name: /^(Try again|Retry)$/ }))
      .toHaveCount(0);
  });
}

async function expectNoAccess(page: Page, name: string) {
  const state = page.getByTestId("no-access");
  await expect(state).toBeVisible();
  await expect(state).toHaveCount(1);
  await expect(state).toContainText(`You don’t have access to ${name}`);
  await expect(state).toContainText(
    "Your role in this organization doesn’t include it. Ask an organization administrator if you need it.",
  );
  await expect(state.getByRole("button")).toHaveCount(0);
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page.locator('[data-ui-component="errorState"]'))
    .toHaveCount(0);
  await expect(page.getByRole("button", { name: /^(Try again|Retry)$/ }))
    .toHaveCount(0);
  await expect(page.getByRole("searchbox")).toHaveCount(0);
}

for (const { path, name } of PAGES) {
  test(`a guest opening ${path} is told they have no access`, async ({ page }) => {
    await refuseEverything(page, "guest", 404);
    await page.goto(path);
    await expectNoAccess(page, name);
    await still(page, `no-access${path.replaceAll(/[^a-z]+/g, "-")}`);
  });

  test(`a 403 on ${path} shows the same no-access state`, async ({ page }) => {
    await refuseEverything(page, "developer", 403);
    await page.goto(path);
    await expectNoAccess(page, name);
  });
}

test("a member whose read is not found is not told their role is the reason", async ({ page }) => {
  await refuseEverything(page, "developer", 404);
  await page.goto("/library?tab=agents");
  await expect(page.locator('[data-ui-component="errorState"]'))
    .toContainText("The library could not be loaded.");
  await expect(page.getByTestId("no-access")).toHaveCount(0);
});
