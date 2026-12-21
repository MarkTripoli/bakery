import { loadFailed } from "./helpers/load-failed.ts";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { expectListState } from "./helpers/list-state.ts";
import { expectScene } from "./helpers/scene.ts";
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
  { path: "/tasks", name: "Tasks" },
  { path: "/library", name: "Library" },
  { path: "/library?tab=agents", name: "Library" },
  { path: "/library?tab=skills", name: "Library" },
  { path: "/library?tab=memory", name: "Library" },
  { path: "/library?tab=evaluations", name: "Library" },
  { path: "/settings/organization/integrations", name: "Connections" },
  { path: "/projects", name: "Repositories" },
  { path: "/tasks/issues", name: "From issues" },
  { path: "/machines", name: "Machines" },
  { path: "/files", name: "Files" },
  { path: "/delivery", name: "Delivery" },
  { path: "/tasks/issues/batches", name: "Batches" },
] as const;

const ID = "00000000-0000-4000-8000-000000000042";
const LINKED = [
  { path: `/tasks/issues/batches/${ID}`, name: "Batches" },
  { path: `/library/workflows/${ID}`, name: "Library" },
  { path: `/library/agents/${ID}`, name: "Library" },
  { path: "/library/built-in/standard", name: "Library" },
  { path: `/machines/${ID}`, name: "Machines" },
  { path: `/projects/repositories/${ID}`, name: "Repositories" },
  { path: `/settings/organization/integrations/${ID}`, name: "Connections" },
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

const LOCK_STATE_PAGES: ReadonlySet<string> = new Set([
  "/tasks/issues",
  "/files",
  "/delivery",
  "/tasks/issues/batches",
  "/library",
  "/library?tab=agents",
  "/library?tab=skills",
  "/library?tab=memory",
  "/library?tab=evaluations",
]);

async function expectNoAccessLook(state: Locator, path: string) {
  if (LOCK_STATE_PAGES.has(path)) {
    await expectListState(state, "no-access");
    return;
  }
  await expectScene(state, "forbidden");
}

const HEADINGS: Readonly<Record<string, string>> = {
  "/tasks/issues": "Issues from GitHub",
};

async function expectNoAccess(page: Page, name: string, path: string) {
  const state = page.getByTestId("no-access");
  await expect(state).toBeVisible();
  await expect(state).toHaveCount(1);
  await expect(state).toContainText(`You don’t have access to ${name}`);
  await expect(state).toContainText(
    "Your role in this organization doesn’t include it. Ask an organization administrator if you need it.",
  );
  await expect(state.getByRole("button")).toHaveCount(0);
  await expectNoAccessLook(state, path);
  await expect(
    page.getByRole("heading", { name: HEADINGS[path] ?? name, level: 1 }),
  ).toBeVisible();
  await expect(loadFailed(page))
    .toHaveCount(0);
  await expect(page.getByRole("button", { name: /^(Try again|Retry)$/ }))
    .toHaveCount(0);
  await expect(page.getByRole("searchbox")).toHaveCount(0);
}

for (const { path, name } of PAGES) {
  test(`a guest opening ${path} is told they have no access`, async ({ page }) => {
    await refuseEverything(page, "guest", 404);
    await page.goto(path);
    await expectNoAccess(page, name, path);
    await still(page, `no-access${path.replaceAll(/[^a-z]+/g, "-")}`);
  });

  test(`a 403 on ${path} shows the same no-access state`, async ({ page }) => {
    await refuseEverything(page, "developer", 403);
    await page.goto(path);
    await expectNoAccess(page, name, path);
  });
}

test("a member whose read is not found is not told their role is the reason", async ({ page }) => {
  await refuseEverything(page, "developer", 404);
  await page.goto("/library?tab=agents");
  await expect(loadFailed(page))
    .toContainText("The library could not be loaded.");
  await expect(page.getByTestId("no-access")).toHaveCount(0);
});

const MORE = [
  { path: "/tasks/new", name: "Tasks" },
  { path: "/machines/new", name: "Machines" },
  { path: "/settings/organization/plugins", name: "Plugins" },
  { path: "/tasks/issues/settings", name: "Issue settings" },
  { path: "/notifications", name: "Notifications" },
  { path: `/library/workflows/${ID}/edit`, name: "Library" },
  { path: "/tasks/issues/batches/new", name: "Batches" },
  { path: `/library/skills/${ID}`, name: "Library" },
  { path: `/library/evaluations/${ID}`, name: "Library" },
  { path: `/tasks/${ID}`, name: "Tasks" },
  { path: `/tasks/issues/${ID}`, name: "From issues" },
  { path: `/projects/repositories/${ID}/rules`, name: "Repositories" },
  { path: `/files/versions/${ID}`, name: "Files" },
  { path: "/settings/organization/access", name: "People" },
  {
    path: "/settings/organization/service-accounts",
    name: "Service accounts & tokens",
  },
] as const;

for (const { path, name } of MORE) {
  test(`a guest opening ${path} sees only the no-access card`, async ({ page }) => {
    await refuseEverything(page, "guest", 404);
    await page.goto(path);
    const state = page.getByTestId("no-access");
    await expect(state).toBeVisible();
    await expect(state).toHaveCount(1);
    await expect(state).toContainText(`You don’t have access to ${name}`);
    await expect(state.getByRole("button")).toHaveCount(0);
    await expect(loadFailed(page))
      .toHaveCount(0);
    await expect(
      page.getByText(
        /not found|could not be loaded|could not load|Who can use|0 people/i,
      ),
    )
      .toHaveCount(0);
    await expect(
      page.getByRole("button", {
        name:
          /^(Try again|Retry|Start batch|New skill|Add skill|Add a machine|Invite)/,
      }),
    ).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  });
}

test("a guest on Library Skills is offered no skill actions", async ({ page }) => {
  await refuseEverything(page, "guest", 404);
  await page.goto("/library?tab=skills");
  await expect(page.getByTestId("no-access")).toBeVisible();
  await expect(page.getByRole("button", { name: /New skill|Add skill/ }))
    .toHaveCount(0);
});

const MEMBER_MISSING = [
  {
    path: `/library/workflows/${ID}/edit`,
    copy: "This workflow was not found",
  },
  { path: `/library/skills/${ID}`, copy: "This skill is not here" },
  { path: `/library/evaluations/${ID}`, copy: "This run was not found" },
  {
    path: `/tasks/issues/${ID}`,
    copy: "This issue was not found, or you do not have access to it.",
  },
] as const;

for (const { path, copy } of MEMBER_MISSING) {
  test(`a member whose ${path} is not found keeps the not-found copy`, async ({ page }) => {
    await refuseEverything(page, "developer", 404);
    await page.goto(path);
    await expect(page.getByText(copy).first()).toBeVisible();
    await expect(page.getByTestId("no-access")).toHaveCount(0);
  });
}
