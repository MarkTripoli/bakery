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
const MAIN_HEAD = "f93ed29cf4a1b2c3d4e5f60718293a4b5c6d7e8f";
const WORKSPACE_BASE = "3fae5cab24d1e2f3a4b5c6d7e8f9012345678901";

const runOf = (over: Record<string, unknown> = {}) => ({
  id: RUN.runId,
  taskId: RUN.taskId,
  workflowVersionId: uuid(22),
  repositoryProfileId: null,
  repositoryProfileRevision: null,
  repositoryProfileDigest: null,
  observationId: null,
  observationDigest: null,
  baseSha: MAIN_HEAD,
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
  ...over,
});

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
  baseSha: MAIN_HEAD,
};

const step = {
  id: uuid(21),
  runId: RUN.runId,
  stepKey: "team@1.writer",
  iteration: 1,
  seatMemory: null,
  status: "running",
  input: {},
  output: null,
  error: null,
  startedAt: stamp(2),
  finishedAt: null,
  createdAt: stamp(2),
  updatedAt: stamp(3),
  version: 1,
  handoffManifest: null,
  childRun: null,
};

const pageOf = <T>(items: T[]) => ({ items, nextCursor: null });

async function openRun(page: Page, run: ReturnType<typeof runOf>) {
  await mockAuthenticatedSession(page);
  const empty = (route: Route) => route.fulfill({ json: pageOf([]) });
  for (
    const pattern of [
      "**/v1/artifacts?*",
      "**/v1/repositories?*",
      "**/v1/workflow-presets*",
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
  await page.route(`**/v1/runs/${RUN.runId}`, (r) => r.fulfill({ json: run }));
  await page.route(
    `**/v1/runs/${RUN.runId}/steps*`,
    (r) => r.fulfill({ json: pageOf([step]) }),
  );
  await page.route(
    `**/v1/runs/*/controls`,
    (r) => r.fulfill({ json: { runId: RUN.runId, actions: [] } }),
  );
  await page.route(`**/v1/runs/*/steps/*/given*`, (r) =>
    r.fulfill({
      json: {
        stepKey: new URL(r.request().url()).pathname.split("/").at(-2),
        startedAt: stamp(2),
        ranAnAgent: false,
        facts: [],
        factsOmitted: 0,
        documents: [],
        folders: [],
        documentsHidden: 0,
        documentsGone: 0,
        documentsUnchecked: 0,
      },
    }));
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
  await expect(page.getByRole("status", { name: "Run updates" }))
    .toContainText("Current run");
}

const baseLine = (page: Page) => page.getByTestId("run-base-commit");

test("a run shows one line naming the base commit it started from", async ({ page }) => {
  await openRun(page, runOf());
  await expect(baseLine(page)).toHaveCount(1);
  await expect(baseLine(page)).toBeVisible();
  await expect(baseLine(page)).toHaveText("Base commit f93ed29");
  await still(page, "run-base-commit", undefined, {
    scrollTo: baseLine(page),
  });
});

test("a run whose workspace was made from another commit names that commit", async ({ page }) => {
  await openRun(page, runOf({ workspaceBaseSha: WORKSPACE_BASE }));
  await expect(baseLine(page)).toHaveText("Base commit 3fae5ca");
});

test("a run with no recorded base commit shows no base line", async ({ page }) => {
  await openRun(page, runOf({ baseSha: null }));
  await expect(page.getByRole("status", { name: "Run updates" }))
    .toContainText("Current run");
  await expect(baseLine(page)).toHaveCount(0);
});
