import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Route, test } from "@playwright/test";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

function task(n: number, title: string, status: string, minutes = 30) {
  return {
    id: id(700 + n),
    applicationId: null,
    repositoryId: null,
    conversationId: id(800 + n),
    parentTaskId: null,
    title,
    description: "",
    taskType: "feature",
    status,
    priority: 50,
    createdBy: id(99),
    createdByName: "Sam Rivera",
    currentRunId: null,
    archivedAt: null,
    createdAt: ago(minutes),
    updatedAt: ago(minutes),
    version: 1,
  };
}

function machine(n: number, name: string, over: Record<string, unknown> = {}) {
  return {
    id: id(900 + n),
    principalId: id(990 + n),
    name,
    os: "linux",
    architecture: "x86_64",
    capabilities: ["claude", "git"],
    toolchainVersions: {},
    slots: 2,
    status: "online",
    desiredMode: "accepting",
    connectivity: "online",
    readiness: "ready",
    readinessReason: null,
    failedCheckIds: [],
    unsettledAttemptCount: 0,
    activeAttemptCount: 0,
    lastHeartbeatAt: ago(0),
    credentialGeneration: 1,
    archivedAt: null,
    checks: [],
    cleanup: { state: "not_requested", requestedAt: null, confirmedAt: null },
    createdAt: ago(10_000),
    updatedAt: ago(10),
    version: 1,
    ...over,
  };
}

const RUNNING = task(1, "Duplicate order confirmation emails", "active", 12);
const WAITING = task(2, "Refunds over 30 days old fail silently", "queued", 5);
const ASKING = task(3, "Approve Apple Pay in checkout", "waiting_input", 60);

const FLEET = [
  machine(1, "atlas-01", { activeAttemptCount: 1 }),
  machine(2, "render-01", { desiredMode: "draining", status: "draining" }),
  machine(3, "mac-mini-qa", {
    connectivity: "offline",
    lastHeartbeatAt: ago(120),
  }),
  machine(4, "old-builder", {
    desiredMode: "revoked",
    status: "revoked",
    connectivity: "offline",
  }),
];

type Fixture = {
  readonly tasks?: readonly unknown[];
  readonly machines?: readonly unknown[];
  readonly failTasks?: boolean;
};

async function overviewFixture(page: Page, fixture: Fixture = {}) {
  const tasks = fixture.tasks ?? [RUNNING, WAITING, ASKING];
  const machines = fixture.machines ?? FLEET;
  await mockAuthenticatedSession(page);
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}/effective-access`,
    (route) =>
      json(route, {
        organizationId: MOCK_ORGANIZATION_ID,
        role: "admin",
        capabilities: [],
      }),
  );
  await page.route((url) => url.pathname === "/v1/tasks", (route) => {
    if (fixture.failTasks) {
      return route.fulfill({
        status: 500,
        contentType: "application/problem+json",
        body: JSON.stringify({
          type: "https://bakery.example/problems/internal",
          title: "Internal",
          status: 500,
          code: "INTERNAL",
        }),
      });
    }
    const view = new URL(route.request().url()).searchParams.get("view");
    const statuses = view === "working"
      ? ["queued", "active"]
      : view === "needs_you"
      ? ["draft", "waiting_input", "blocked", "failed"]
      : null;
    return json(route, {
      items: tasks.filter((entry) =>
        statuses === null ||
        statuses.includes((entry as { status: string }).status)
      ),
      nextCursor: null,
    });
  });
  await page.route(
    (url) => url.pathname === "/v1/workers",
    (route) => json(route, { items: machines, nextCursor: null }),
  );
  await page.route(
    (url) => /^\/v1\/workers\/[^/]+\/attempts$/.test(url.pathname),
    (route) => {
      const running = route.request().url().includes(id(901));
      return json(route, {
        items: running
          ? [{
            id: id(601),
            jobId: id(602),
            taskId: RUNNING.id,
            taskTitle: RUNNING.title,
            runStepId: null,
            stepKey: null,
            jobAction: "run_step",
            codingAgent: "claude_code",
            model: null,
            status: "running",
            leaseState: "active",
            startedAt: ago(12),
            createdAt: ago(12),
          }]
          : [],
        nextCursor: null,
      });
    },
  );
  await page.route((url) => url.pathname === "/v1/metrics", (route) => {
    const query = new URL(route.request().url()).searchParams;
    const from = Date.parse(query.get("from") ?? "");
    return json(route, {
      name: "prs.merged",
      points: Array.from({ length: 7 }, (_, index) => ({
        at: new Date(from + index * 86_400_000).toISOString(),
        value: index + 1,
        unknownReason: null,
      })),
      from: query.get("from"),
      to: query.get("to"),
      resolution: "day",
      unit: "count",
      cohort: "Pull requests merged in the window.",
      sampleCount: 28,
      missingCount: 0,
      measurementRevision: "metrics@3",
      lastSyncAt: ago(5),
      completeness: "complete",
      missingReasons: [],
      hiddenCount: 0,
      repositories: [],
      summary: null,
    });
  });
}

async function accessible(page: Page) {
  const results = await new AxeBuilder({ page }).include("main").analyze();
  expect(results.violations.map((violation) => violation.id)).toEqual([]);
}

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: overview`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("shows recorded tasks wired to their machines, what needs you and the week", async ({ page }) => {
      await overviewFixture(page);
      await page.goto("/overview");
      const main = page.getByTestId("overview-page");
      await expect(main.getByRole("heading", { level: 1 })).toHaveText(
        "1 task running on 1 machine",
      );
      const readouts = main.locator("[data-overview-readout]");
      await expect(readouts.filter({ hasText: "Task slots in use" }))
        .toContainText("1");
      await expect(readouts.filter({ hasText: "Task slots in use" }))
        .toContainText("of 4");
      await expect(readouts.filter({ hasText: "Waiting for a machine" }))
        .toContainText("1");
      await expect(readouts.filter({ hasText: "Machines online" }))
        .toContainText("of 3");
      await expect(readouts.filter({ hasText: "Released this week" }))
        .toContainText("28");
      await expect(main.getByText(/mac-mini-qa last checked in/))
        .toBeVisible();

      const tasks = page.getByTestId("overview-task");
      await expect(tasks).toHaveCount(2);
      await expect(tasks.first()).toHaveAttribute(
        "href",
        `/tasks/${RUNNING.id}`,
      );
      await expect(tasks.nth(1)).toHaveAttribute("data-look", "pending");
      if (viewport.width < 768) {
        await expect(main.getByRole("heading", { name: "Tasks", level: 2 }))
          .toBeVisible();
        await expect(
          main.getByRole("heading", { name: "Machines", level: 2 }),
        ).toBeVisible();
        await expect(page.locator("[data-wire]")).toHaveCount(0);
      } else {
        await expect(page.locator(`[data-wire="${RUNNING.id}"]`))
          .toHaveCount(1);
      }
      const machines = page.getByTestId("overview-machine");
      await expect(machines).toHaveCount(4);
      await expect(machines.filter({ hasText: "mac-mini-qa" }))
        .toHaveAttribute("data-look", "needs");
      await expect(machines.filter({ hasText: "old-builder" }))
        .toHaveAttribute("data-look", "off");
      await expect(machines.filter({ hasText: "atlas-01" }))
        .toHaveAttribute("href", `/machines/${id(901)}`);

      const needs = page.getByTestId("overview-needs");
      if (viewport.width < 1280) {
        await needs.getByRole("button", { name: "2 things need you" })
          .click();
      }
      await expect(needs.getByRole("link", { name: /Approve Apple Pay/ }))
        .toHaveAttribute("href", `/tasks/${ASKING.id}`);
      await expect(needs.getByRole("link", { name: /mac-mini-qa/ }))
        .toHaveAttribute("href", `/machines/${id(903)}`);
      await expect(needs.getByRole("link", { name: "Open inbox" }))
        .toHaveAttribute("href", "/notifications");

      const week = page.getByTestId("overview-week");
      await expect(week.getByRole("listitem")).toHaveCount(7);
      await accessible(page);
      await still(page, `overview-ready-${viewport.name}`);
    });

    test("says there is nothing yet and offers the first steps", async ({ page }) => {
      await overviewFixture(page, { tasks: [], machines: [] });
      await page.goto("/overview");
      const empty = page.getByTestId("overview-empty");
      await expect(empty.getByText("Nothing to show yet")).toBeVisible();
      await expect(empty.getByRole("link", { name: "Add a machine" }))
        .toHaveAttribute("href", "/machines/new");
      await expect(empty.getByRole("link", { name: "New task" }))
        .toHaveAttribute("href", "/tasks/new");
      await accessible(page);
      await still(page, `overview-empty-${viewport.name}`);
    });

    test("explains a failed load and offers to try again", async ({ page }) => {
      await overviewFixture(page, { failTasks: true });
      await page.goto("/overview");
      await expect(page.getByText("The overview could not load"))
        .toBeVisible();
      await expect(page.getByRole("button", { name: "Try again" }))
        .toBeVisible();
      await accessible(page);
    });
  });
}

test("the Overview entry sits in the Organization group and opens the overview", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await overviewFixture(page);
  await page.goto("/tasks");
  const entry = page.locator('[data-slot="shell-sidebar"]')
    .getByRole("group", { name: "Organization" })
    .getByRole("link", { name: "Overview" });
  await expect(entry).toHaveAttribute("href", "/overview");
  await entry.click();
  await expect(page).toHaveURL(/\/overview$/);
  await expect(entry).toHaveAttribute("aria-current", "page");
});
