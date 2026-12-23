import { expect, type Page, type Route, test } from "@playwright/test";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const stamp = (second: number) =>
  `2026-01-01T00:00:${String(second).padStart(2, "0")}.000Z`;
const RUN = { taskId: uuid(12), runId: uuid(20) };

const run = {
  id: RUN.runId,
  taskId: RUN.taskId,
  workflowVersionId: uuid(22),
  repositoryProfileId: null,
  repositoryProfileRevision: null,
  repositoryProfileDigest: null,
  observationId: null,
  observationDigest: null,
  baseSha: "a".repeat(40),
  workspaceBaseSha: null,
  requestedBy: uuid(1),
  inngestRunId: null,
  environment: "live",
  status: "running",
  budgetLimitUsd: "10.00",
  startedAt: stamp(1),
  finishedAt: null,
  createdAt: stamp(0),
  updatedAt: stamp(1),
  version: 4,
  waitingOnModel: false,
  parentRun: null,
  budgetSummary: {
    installation: null,
    run: {
      scope: "run",
      runId: RUN.runId,
      periodStart: null,
      periodEnd: null,
      limitUsd: "10",
      reservedUsd: "2",
      settledUsd: "1",
      availableUsd: "7",
      unknownCount: 0,
    },
  },
};

const task = {
  id: RUN.taskId,
  applicationId: uuid(4),
  repositoryId: uuid(5),
  conversationId: uuid(6),
  parentTaskId: null,
  title: "Ship the release",
  description: "Persisted description",
  taskType: "feature",
  status: "draft",
  priority: 50,
  createdBy: uuid(1),
  currentRunId: RUN.runId,
  archivedAt: null,
  createdAt: stamp(0),
  updatedAt: stamp(0),
  version: 1,
  repositoryProfileId: null,
  repositoryProfileRevision: null,
  repositoryProfileDigest: null,
  observationId: null,
  observationDigest: null,
  baseSha: "a".repeat(40),
};

const pageOf = <T>(items: T[]) => ({ items, nextCursor: null });

type Server = { down: boolean; runReads: number };

async function open(page: Page, server: Server) {
  await mockAuthenticatedSession(page);
  const empty = (route: Route) => route.fulfill({ json: pageOf([]) });
  for (
    const pattern of [
      "**/v1/artifacts?*",
      "**/v1/conversations/*/workflow-definition-proposals*",
      "**/v1/conversations/*/messages*",
      "**/v1/conversations/*/turns*",
      "**/v1/conversations/*/participants*",
      "**/v1/plan-revisions*",
      "**/v1/questions*",
      "**/v1/coordination-plans*",
      "**/v1/approvals?*",
      "**/v1/pull-requests?*",
      "**/v1/merge-attempts?*",
      "**/v1/output-streams?*",
      `**/v1/runs/${RUN.runId}/checks*`,
      `**/v1/runs/${RUN.runId}/reviews*`,
      `**/v1/runs/${RUN.runId}/delivery-decisions*`,
      `**/v1/runs/${RUN.runId}/route-continuations`,
      `**/v1/runs/${RUN.runId}/activity*`,
      `**/v1/runs/${RUN.runId}/steps*`,
    ]
  ) await page.route(pattern, empty);
  await page.route(
    "**/v1/organizations/*/effective-access",
    (route) =>
      route.fulfill({
        json: {
          organizationId: new URL(route.request().url()).pathname.split("/")[3],
          role: "developer",
          capabilities: [],
        },
      }),
  );
  await page.route(
    `**/v1/runs/${RUN.runId}/requests/mine*`,
    (r) => r.fulfill({ json: { requests: [] } }),
  );
  await page.route(
    `**/v1/tasks/${RUN.taskId}/runs*`,
    (r) => r.fulfill({ json: pageOf([run]) }),
  );
  await page.route(
    `**/v1/tasks/${RUN.taskId}`,
    (r) => r.fulfill({ json: task }),
  );
  await page.route("**/v1/runs?*", (r) => r.fulfill({ json: pageOf([run]) }));
  await page.route(
    (url) => url.pathname === `/v1/runs/${RUN.runId}`,
    (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      server.runReads += 1;
      if (server.down) {
        return route.fulfill({ status: 503, body: "restarting" });
      }
      return route.fulfill({ json: run });
    },
  );
  await page.route(
    `**/v1/runs/*/controls`,
    (r) => r.fulfill({ json: { runId: RUN.runId, actions: [] } }),
  );
  await page.routeWebSocket("**/v1/events?*", () => {});
  await page.route("**/v1/sync*", (r) =>
    r.fulfill({
      json: {
        resourceState: {},
        highwater: "0",
        events: [],
        nextCursor: new URL(r.request().url()).searchParams.has("after")
          ? null
          : "cursor-0",
        resetRequired: false,
      },
    }));
  await page.goto(`/tasks/${RUN.taskId}`);
}

const reconnecting = (page: Page) =>
  page.locator('[data-ui-region="run-reconnecting"]');

test("the task page says it is reconnecting, not failed, while the server restarts", async ({ page }) => {
  const server: Server = { down: true, runReads: 0 };
  await open(page, server);
  await expect.poll(() => server.runReads).toBeGreaterThan(0);
  await expect(reconnecting(page)).toBeVisible();
  await expect(reconnecting(page)).toContainText("Reconnecting");
  await expect(page.locator('[data-ui-region="run-load-failed"]')).toHaveCount(
    0,
  );
  await still(page, "run-reconnecting");
});

test("the reconnecting notice clears once the server is back", async ({ page }) => {
  const server: Server = { down: true, runReads: 0 };
  await open(page, server);
  await expect(reconnecting(page)).toBeVisible();
  const readsWhileDown = server.runReads;
  expect(readsWhileDown).toBeGreaterThan(0);
  server.down = false;
  await expect(reconnecting(page)).toBeHidden({ timeout: 20_000 });
  expect(server.runReads).toBeGreaterThan(readsWhileDown);
  await expect(page.locator('[data-ui-region="run-load-failed"]')).toHaveCount(
    0,
  );
  await still(page, "run-reconnected");
});

test("a healthy server never shows the reconnecting notice", async ({ page }) => {
  await open(page, { down: false, runReads: 0 });
  await expect(page.getByText("Ship the release").first()).toBeVisible();
  await expect(reconnecting(page)).toHaveCount(0);
});
