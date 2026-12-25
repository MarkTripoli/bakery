import { expect, type Page, type Route, test } from "@playwright/test";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { presetRead } from "./helpers/preset-read.ts";

registerPageHealth(test);

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const stamp = (second: number) =>
  `2026-01-01T00:00:${String(second).padStart(2, "0")}.000Z`;
const TASK_ID = uuid(12);
const RUN_ID = uuid(20);
const PROFILE_ID = uuid(7);
const WORKFLOW_ID = uuid(50);
const RESTART_AGENT_ID = uuid(60);

const failedRun = {
  id: RUN_ID,
  taskId: TASK_ID,
  workflowId: WORKFLOW_ID,
  workflowVersionId: uuid(22),
  repositoryProfileId: PROFILE_ID,
  repositoryProfileRevision: 1,
  repositoryProfileDigest: null,
  observationId: null,
  observationDigest: null,
  baseSha: "a".repeat(40),
  workspaceBaseSha: null,
  requestedBy: uuid(1),
  inngestRunId: null,
  environment: "live",
  status: "failed",
  budgetLimitUsd: "10.00",
  startedAt: stamp(1),
  finishedAt: stamp(30),
  createdAt: stamp(0),
  updatedAt: stamp(30),
  version: 4,
  waitingOnModel: false,
  parentRun: null,
  budgetSummary: {
    installation: null,
    run: {
      scope: "run",
      runId: RUN_ID,
      periodStart: null,
      periodEnd: null,
      limitUsd: "10",
      reservedUsd: "0",
      settledUsd: "1",
      availableUsd: "9",
      unknownCount: 0,
    },
  },
};

const task = {
  id: TASK_ID,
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
  currentRunId: RUN_ID,
  archivedAt: null,
  createdAt: stamp(0),
  updatedAt: stamp(0),
  version: 1,
  repositoryProfileId: PROFILE_ID,
  repositoryProfileRevision: 1,
  repositoryProfileDigest: "c".repeat(64),
  observationId: null,
  observationDigest: null,
  baseSha: "a".repeat(40),
};

const stoppedStep = {
  id: uuid(21),
  runId: RUN_ID,
  stepKey: "team@1.writer",
  iteration: 1,
  seatMemory: null,
  status: "failed",
  input: {},
  output: null,
  error: { code: "quota_exceeded" },
  startedAt: stamp(2),
  finishedAt: stamp(25),
  createdAt: stamp(2),
  updatedAt: stamp(25),
  version: 1,
  handoffManifest: null,
  childRun: null,
  restartAgentId: RESTART_AGENT_ID,
  restartModel: "claude-opus-4",
};

const pageOf = <T>(items: T[]) => ({ items, nextCursor: null });

async function open(
  page: Page,
  refusal?: { reason: string },
): Promise<unknown[]> {
  const started: unknown[] = [];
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
      `**/v1/runs/${RUN_ID}/checks*`,
      `**/v1/runs/${RUN_ID}/reviews*`,
      `**/v1/runs/${RUN_ID}/delivery-decisions*`,
      `**/v1/runs/${RUN_ID}/route-continuations`,
      `**/v1/runs/${RUN_ID}/activity*`,
    ]
  ) await page.route(pattern, empty);
  await page.route(
    "**/v1/organizations/*/effective-access",
    (route) =>
      route.fulfill({
        json: {
          organizationId: new URL(route.request().url()).pathname.split("/")[3],
          role: "developer",
          capabilities: ["run:write"],
        },
      }),
  );
  await page.route(
    "**/v1/spend-settings",
    (route) => route.fulfill({ json: { enforceLimits: true, version: 1 } }),
  );
  await page.route(
    `**/v1/runs/${RUN_ID}/requests/mine*`,
    (route) => route.fulfill({ json: { requests: [] } }),
  );
  await page.route(
    `**/v1/tasks/${TASK_ID}/runs*`,
    (route) => route.fulfill({ json: pageOf([failedRun]) }),
  );
  await page.route(`**/v1/tasks/${TASK_ID}/runs`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    started.push(route.request().postDataJSON());
    if (refusal !== undefined) {
      return route.fulfill({
        status: 409,
        contentType: "application/problem+json",
        json: {
          type: "about:blank",
          title: "State conflict",
          status: 409,
          detail: "The run did not start.",
          code: "STATE_CONFLICT",
          requestId: "00000000-0000-4000-8000-0000000000e1",
          traceId: "00000000-0000-4000-8000-0000000000e2",
          retryable: false,
          reason: refusal.reason,
        },
      });
    }
    return route.fulfill({
      status: 201,
      json: { ...failedRun, id: uuid(99), status: "queued", finishedAt: null },
    });
  });
  await page.route(
    `**/v1/tasks/${TASK_ID}`,
    (route) => route.fulfill({ json: task }),
  );
  await page.route(
    "**/v1/runs?*",
    (route) => route.fulfill({ json: pageOf([failedRun]) }),
  );
  await page.route(
    `**/v1/runs/${RUN_ID}`,
    (route) => route.fulfill({ json: failedRun }),
  );
  await page.route(
    `**/v1/runs/${RUN_ID}/steps*`,
    (route) => route.fulfill({ json: pageOf([stoppedStep]) }),
  );
  await page.route(
    "**/v1/runs/*/controls",
    (route) => route.fulfill({ json: { runId: RUN_ID, actions: [] } }),
  );
  await page.route("**/v1/runs/*/steps/*/given*", (route) =>
    route.fulfill({
      json: {
        stepKey: stoppedStep.stepKey,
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
  await page.route("**/v1/sync*", (route) =>
    route.fulfill({
      json: {
        resourceState: {},
        highwater: "0",
        events: [],
        nextCursor: new URL(route.request().url()).searchParams.has("after")
          ? null
          : "cursor-0",
        resetRequired: false,
      },
    }));
  await page.route("**/v1/repositories?*", (route) =>
    route.fulfill({
      json: pageOf([{
        id: uuid(5),
        applicationId: uuid(4),
        slug: "payments",
        integrationConnectionId: uuid(8),
        providerRepoId: "payments",
        owner: "northwind",
        name: "payments",
        defaultBranch: "main",
        activeProfileId: PROFILE_ID,
        archivedAt: null,
        createdAt: stamp(0),
        updatedAt: stamp(0),
        version: 1,
      }]),
    }));
  await page.route("**/v1/workflow-presets*", (route) =>
    route.fulfill({
      json: pageOf([presetRead({
        id: "fixed-coding",
        revision: 2,
        digest: "a".repeat(64),
        nameKey: "workflowPresets.fixedCoding.name",
        steps: [{ id: "implement", uses: "harness.implement" }],
        acceptsTarget: false,
        defaultBudgetLimitUsd: "5.00",
        availability: {
          minimumBudgetLimitUsd: null,
          status: "ready",
          reasons: [],
        },
      })]),
    }));
  await page.goto(`/tasks/${TASK_ID}`);
  return started;
}

test("a run a usage limit stopped restarts on another model in one click", async ({ page }) => {
  const started = await open(page);
  await page.getByRole("button", { name: "Restart on claude-opus-4" }).click();
  await expect.poll(() => started.length).toBe(1);
  expect(started[0]).toEqual({
    workflowId: WORKFLOW_ID,
    restartOfRunId: RUN_ID,
    repositoryProfileId: PROFILE_ID,
    executionMode: "repository",
    budgetLimitUsd: "10.00",
    agentId: RESTART_AGENT_ID,
  });
});

test("a refused restart keeps the saved workflow in the form and says why", async ({ page }) => {
  const started = await open(page, { reason: "restart_inputs_missing" });
  await page.getByRole("button", { name: "Restart on claude-opus-4" }).click();
  await expect(
    page.getByText("Bakery couldn't read the stopped run's inputs"),
  ).toBeVisible();
  await expect(page.locator("#start-run-preset")).toHaveValue(WORKFLOW_ID);
  await expect(
    page.getByText("The new run uses the same inputs as the stopped run."),
  ).toBeVisible();
  await page.locator('[data-start-run="submit"]').click();
  await expect.poll(() => started.length).toBe(2);
  expect(started[1]).toEqual(started[0]);
});
