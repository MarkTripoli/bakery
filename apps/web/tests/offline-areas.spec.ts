import { expect, type Page, test } from "@playwright/test";
import { followInApp, goOffline } from "./helpers/go-offline.ts";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { expectScene } from "./helpers/scene.ts";
import { revealShellNavigation } from "./helpers/shell-navigation.ts";
import { still } from "./helpers/stills.ts";
import { usageFixture } from "./helpers/usage-fixture.ts";

registerPageHealth(test);

const OFFLINE_LINE = "You’re offline. This loads when the connection is back.";
const STAMP = "2026-10-01T00:00:00.000Z";

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: an area first opened offline`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("a usage period nobody has read says it loads later, then loads", async ({ page, context }) => {
      await usageFixture(page);
      await page.goto("/installation/usage");
      const providers = page.getByRole("heading", { name: "By provider" });
      await expect(providers).toBeVisible();
      await goOffline(page);
      await page.getByRole("button", { name: /^Period:/ }).click();
      await page.getByRole("dialog", { name: "Period" })
        .getByText("Last 7 days", { exact: true }).click();
      const line = page.getByTestId("offline-read");
      await expect(line).toHaveText(OFFLINE_LINE);
      await expect(line.getByRole("status")).toBeVisible();
      await expect(page.getByRole("button", { name: "Period: Last 7 days" }))
        .toBeVisible();
      await expect(page.locator("main [data-ui-component=skeleton]"))
        .toHaveCount(0);
      await page.mouse.move(380, 800);
      await still(page, "offline-usage-period");
      await context.setOffline(false);
      await expect(providers).toBeVisible();
      await expect(line).toHaveCount(0);
    });
  });
}

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: the organization chooser during its first read`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("swaps its loading rows for the offline line, then lists", async ({ page, context }) => {
      await mockAuthenticatedSession(page);
      const { promise: released, resolve: release } = Promise.withResolvers<
        void
      >();
      await page.route(
        (url) => url.pathname === "/v1/organizations",
        async (route) => {
          await released;
          await route.fulfill({
            json: {
              items: [{
                id: MOCK_ORGANIZATION_ID,
                name: "Fixture organization",
                slug: "fixture-organization",
                logo: null,
                defaultLocale: null,
                metadata: {},
                createdAt: STAMP,
                updatedAt: STAMP,
                version: 1,
                role: "admin",
              }],
              nextCursor: null,
            },
          });
        },
      );
      await page.goto("/organizations");
      const rows = page.getByTestId("organizations-loading");
      await expect(rows).toBeVisible();
      await goOffline(page);
      const line = page.getByTestId("offline-read");
      await expect(line).toHaveText(OFFLINE_LINE);
      await expect(page.locator("main [data-ui-component=skeleton]"))
        .toHaveCount(0);
      await expect(
        page.getByRole("heading", { name: "Where are we working?" }),
      ).toBeVisible();
      await page.emulateMedia({ colorScheme: "dark" });
      const art = page.locator('[data-ui-component="logoMark"] img:visible')
        .first();
      await expect(art).toHaveAttribute("data-logo-variant", "color-dark");
      await expect.poll(() =>
        art.evaluate((image: HTMLImageElement) => image.naturalWidth)
      ).toBeGreaterThan(0);
      await page.emulateMedia({ colorScheme: "light" });
      await page.mouse.move(8, 8);
      await still(page, "offline-organizations");
      await context.setOffline(false);
      release();
      await expect(page.getByText("Fixture organization", { exact: true }))
        .toBeVisible();
      await expect(line).toHaveCount(0);
    });
  });
}

async function emptyInstallation(page: Page) {
  await page.route(
    "**/v1/**",
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await mockAuthenticatedSession(page);
  await page.route(
    "**/v1/organizations/*/effective-access",
    (route) =>
      route.fulfill({
        json: {
          organizationId: MOCK_ORGANIZATION_ID,
          role: "admin",
          capabilities: ["metric:read"],
        },
      }),
  );
}

async function openShell(page: Page, path: string) {
  const read = [
    `/v1/organizations/${MOCK_ORGANIZATION_ID}`,
    `/v1/organizations/${MOCK_ORGANIZATION_ID}/effective-access`,
  ].map((wanted) =>
    page.waitForResponse((response) =>
      new URL(response.url()).pathname === wanted
    )
  );
  await page.goto(path);
  await Promise.all(read);
  await page.waitForLoadState("networkidle");
}

test("the sidebar draws no placeholder for an organization it cannot read offline", async ({ page, context }) => {
  await emptyInstallation(page);
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  await page.route(
    (url) => url.pathname === "/v1/organizations",
    async (route) => {
      await released;
      await route.fallback();
    },
  );
  const asked = page.waitForRequest((request) =>
    new URL(request.url()).pathname === "/v1/organizations"
  );
  await page.goto("/notifications");
  await asked;
  await revealShellNavigation(page);
  const rail = page.locator('[data-ui-component="sidebarNav"]:visible');
  await expect(rail.locator("[data-ui-component=skeleton]")).not.toHaveCount(0);
  await goOffline(page);
  release();
  await expect(rail.getByText("Organization", { exact: true })).toBeVisible();
  await expect(rail.locator("[data-ui-component=skeleton]")).toHaveCount(0);
  await context.setOffline(false);
  await expect(rail.getByText("Fixture Org", { exact: true })).toBeVisible();
});

const AREAS = [
  { name: "Tasks", path: "/tasks", read: "/v1/tasks", said: "Tasks load" },
  {
    name: "Issues",
    path: "/tasks/issues",
    read: "/v1/ticket-sources",
    said: "Issues load",
    from: "/settings",
  },
  {
    name: "Repositories",
    path: "/projects",
    read: "/v1/applications",
    said: "Repositories load",
    from: "/settings",
  },
  {
    name: "Machines",
    path: "/machines",
    read: "/v1/workers",
    said: "Machines load",
    from: "/settings",
  },
  {
    name: "Library",
    path: "/library",
    read: "/v1/workflows",
    said: "The library loads",
  },
  { name: "Files", path: "/files", read: "/v1/files", said: "Files load" },
];

test.describe("desktop: a sidebar area never read, opened offline", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const area of AREAS) {
    test(`${area.name} keeps its frame, says it loads later, then loads`, async ({ page, context }) => {
      await emptyInstallation(page);
      await openShell(page, area.from ?? "/notifications");
      const link = area.from
        ? page.locator(`main a[href="${area.path}"]`)
        : page.getByRole("link", { name: area.name, exact: true }).first();
      await expect(link).toBeVisible();
      await goOffline(page);
      await link.click();
      await expect(page).toHaveURL(new RegExp(`${area.path}$`));
      const main = page.locator("main");
      const line = main.getByTestId("offline-read");
      await expect(line).toHaveText(
        `You’re offline. ${area.said} when the connection is back.`,
      );
      await expectScene(main, "offline");
      const art = (await main.locator('[data-ui-component="scene"]')
        .boundingBox())!;
      const words = (await line.boundingBox())!;
      expect(Math.round(art.width)).toBe(160);
      expect(Math.abs(art.x - words.x)).toBeLessThanOrEqual(1);
      expect(art.y + art.height).toBeLessThanOrEqual(words.y);
      await expect(main.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByTestId("status-offline")).toHaveCount(0);
      await expect(main.locator("[data-ui-component=skeleton]"))
        .toHaveCount(0);
      await expect(main.locator("[data-ui-component=emptyState]"))
        .toHaveCount(0);
      await expect(main.locator("[data-ui-component=errorState]"))
        .toHaveCount(0);
      await expect(main.getByRole("button", { name: "Try again" }))
        .toHaveCount(0);
      await page.mouse.move(1000, 800);
      await still(page, `offline-area-${area.name.toLowerCase()}`);
      const asked = page.waitForRequest((request) =>
        new URL(request.url()).pathname.startsWith(area.read)
      );
      await context.setOffline(false);
      await asked;
      await expect(line).toHaveCount(0);
    });
  }
});

test.describe("desktop: Delivery opened offline from the Tasks menu", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("keeps its frame, says it loads later, then loads", async ({ page, context }) => {
    await emptyInstallation(page);
    const stamp = new Date(Date.now() - 120_000).toISOString();
    await page.route("**/v1/tasks?*", (route) =>
      route.fulfill({
        json: {
          items: [{
            id: "00000000-0000-4000-8000-000000000701",
            applicationId: "00000000-0000-4000-8000-000000000004",
            repositoryId: "00000000-0000-4000-8000-000000000005",
            conversationId: "00000000-0000-4000-8000-000000000006",
            parentTaskId: null,
            title: "Add repository onboarding",
            description: "Persisted description",
            taskType: "feature",
            status: "active",
            priority: 50,
            createdBy: "00000000-0000-4000-8000-000000000099",
            createdByName: "Sam Rivera",
            currentRunId: null,
            archivedAt: null,
            createdAt: stamp,
            updatedAt: stamp,
            version: 1,
            repositoryProfileId: null,
            repositoryProfileRevision: null,
            repositoryProfileDigest: null,
            observationId: null,
            observationDigest: null,
            baseSha: null,
          }],
          nextCursor: null,
        },
      }));
    await openShell(page, "/tasks");
    const more = page.getByRole("button", { name: "More", exact: true });
    await expect(more).toBeVisible();
    await goOffline(page);
    await more.click();
    await page.getByRole("button", { name: "Delivery report" }).click();
    await expect(page).toHaveURL(/\/delivery$/);
    const main = page.locator("main");
    const line = main.getByTestId("offline-read");
    await expect(line).toHaveText(
      "You’re offline. Delivery loads when the connection is back.",
    );
    await expectScene(main, "offline");
    await expect(main.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(main.locator("[data-ui-component=skeleton]")).toHaveCount(0);
    await expect(main.locator("[data-ui-component=emptyState]")).toHaveCount(0);
    await page.mouse.move(1000, 800);
    await still(page, "offline-area-delivery");
    const asked = page.waitForRequest((request) =>
      new URL(request.url()).pathname.startsWith("/v1/metrics")
    );
    await context.setOffline(false);
    await asked;
    await expect(line).toHaveCount(0);
  });
});

const PAGES = [
  {
    name: "a link to a saved file version",
    path: "/files/versions/00000000-0000-4000-8000-000000000012",
  },
  { name: "the new batch form", path: "/tasks/issues/batches/new" },
  { name: "the add a skill form", path: "/library/skills/add" },
];

for (const target of PAGES) {
  test(`${target.name} never read says it loads later`, async ({ page, context }) => {
    await emptyInstallation(page);
    await openShell(page, "/notifications");
    await goOffline(page);
    await followInApp(page, target.path);
    const line = page.locator("main").getByTestId("offline-read");
    await expect(line).toHaveText(OFFLINE_LINE);
    await context.setOffline(false);
    await expect(line).toHaveCount(0);
  });
}

test("the installation integrations page never read is not busy offline", async ({ page, context }) => {
  await emptyInstallation(page);
  await openShell(page, "/settings/appearance");
  await goOffline(page);
  await followInApp(page, "/settings/installation/integrations");
  const card = page.locator('[data-ui-component="integrationAppRegistration"]');
  await expect(card.getByTestId("offline-read").first())
    .toHaveText(OFFLINE_LINE);
  await expect(card).not.toHaveAttribute("aria-busy", "true");
  await context.setOffline(false);
});

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: a link followed while offline`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    for (
      const target of [
        {
          name: "Tasks",
          path: "/tasks",
          said: "Tasks load",
        },
        {
          name: "a task",
          path: "/tasks/00000000-0000-4000-8000-000000000012",
          said: "This task loads",
        },
      ]
    ) {
      test(`${target.name} never read shows only the offline line where content starts`, async ({ page, context }) => {
        await emptyInstallation(page);
        await openShell(page, "/notifications");
        await goOffline(page);
        await followInApp(page, target.path);
        const main = page.locator("main");
        const line = main.getByTestId("offline-read");
        await expect(line.filter({ hasText: target.said })).toBeVisible();
        await expectScene(main, "offline");
        expect(
          Math.round(
            (await main.locator('[data-ui-component="scene"]').boundingBox())!
              .width,
          ),
        ).toBe(viewport.name === "phone" ? 128 : 160);
        await expect(page.getByTestId("status-offline")).toHaveCount(0);
        await expect(main.locator("[data-ui-component=emptyState]"))
          .toHaveCount(0);
        await still(
          page,
          target.name === "Tasks" ? "offline-work" : "offline-task",
        );
        await context.setOffline(false);
        await expect(line).toHaveCount(0);
      });
    }

    test("the new task panel says it plainly and is not busy", async ({ page, context }) => {
      await emptyInstallation(page);
      await openShell(page, "/notifications");
      await goOffline(page);
      await followInApp(page, "/tasks/new");
      const composer = page.locator('[data-ui-component="taskComposerForm"]');
      await expect(composer.getByTestId("offline-read"))
        .toHaveText(OFFLINE_LINE);
      await expect(composer).not.toHaveAttribute("aria-busy", "true");
      await expect(composer.locator('[data-ui-component="inlineNotice"]'))
        .toHaveCount(0);
      await still(page, "offline-new-task");
      await context.setOffline(false);
      await expect(composer.getByTestId("offline-read")).toHaveCount(0);
    });

    test("a workflow editor with nothing read claims nothing about versions or changes", async ({ page, context }) => {
      await emptyInstallation(page);
      await openShell(page, "/notifications");
      await goOffline(page);
      await followInApp(
        page,
        "/library/workflows/00000000-0000-4000-8000-000000000015/edit",
      );
      await expect(page.locator("main").getByTestId("offline-read"))
        .toHaveText(OFFLINE_LINE);
      await expect(page.getByText("Nothing is in use yet")).toHaveCount(0);
      await expect(page.getByText(/Changes are kept on this page/))
        .toHaveCount(0);
      await still(page, "offline-editor");
      await context.setOffline(false);
    });
  });
}
