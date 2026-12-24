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
const FAILED_STEP = uuid(22);

const runOf = (
  ids: { taskId: string; runId: string },
  over: Record<string, unknown> = {},
) => ({
  id: ids.runId,
  taskId: ids.taskId,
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
      runId: ids.runId,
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

const taskOf = (ids: { taskId: string; runId: string }, title: string) => ({
  id: ids.taskId,
  applicationId: uuid(4),
  repositoryId: uuid(5),
  conversationId: uuid(6),
  parentTaskId: null,
  title,
  description: "Persisted description",
  taskType: "feature",
  status: "draft",
  priority: 50,
  createdBy: uuid(1),
  currentRunId: ids.runId,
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
});

const stepOf = (
  runId: string,
  n: number,
  stepKey: string,
  status: string,
  over: Record<string, unknown> = {},
) => ({
  id: uuid(n),
  runId,
  stepKey,
  iteration: 1,
  seatMemory: null,
  status,
  input: {},
  output: null,
  error: null,
  startedAt: stamp(2),
  finishedAt: status === "completed" ? stamp(20) : null,
  createdAt: stamp(2),
  updatedAt: stamp(3),
  version: 1,
  handoffManifest: null,
  childRun: null,
  ...over,
});

const pageOf = <T>(items: T[]) => ({ items, nextCursor: null });

type World = {
  run: ReturnType<typeof runOf>;
  steps: unknown[];
  retries: unknown[];
  retryAnswer: (route: Route) => Promise<void>;
};

async function open(page: Page, world: World, capabilities: string[]) {
  const ids = RUN;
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
      `**/v1/runs/${ids.runId}/checks*`,
      `**/v1/runs/${ids.runId}/reviews*`,
      `**/v1/runs/${ids.runId}/delivery-decisions*`,
      `**/v1/runs/${ids.runId}/route-continuations`,
      `**/v1/runs/${ids.runId}/activity*`,
    ]
  ) await page.route(pattern, empty);
  await page.route(
    "**/v1/organizations/*/effective-access",
    (route) =>
      route.fulfill({
        json: {
          organizationId: new URL(route.request().url()).pathname.split("/")[3],
          role: "developer",
          capabilities,
        },
      }),
  );
  await page.route(
    `**/v1/runs/${ids.runId}/requests/mine*`,
    (r) => r.fulfill({ json: { requests: [] } }),
  );
  await page.route(
    `**/v1/tasks/${ids.taskId}/runs*`,
    (r) => r.fulfill({ json: pageOf([world.run]) }),
  );
  await page.route(
    `**/v1/tasks/${ids.taskId}`,
    (r) => r.fulfill({ json: taskOf(ids, "Ship the release") }),
  );
  await page.route(
    "**/v1/runs?*",
    (r) => r.fulfill({ json: pageOf([world.run]) }),
  );
  await page.route(
    `**/v1/runs/${ids.runId}`,
    (r) => r.fulfill({ json: world.run }),
  );
  await page.route(
    `**/v1/runs/${ids.runId}/steps*`,
    (r) => r.fulfill({ json: pageOf(world.steps) }),
  );
  await page.route(`**/v1/runs/${ids.runId}/retries`, async (route) => {
    world.retries.push(route.request().postDataJSON());
    await world.retryAnswer(route);
  });
  await page.route(
    `**/v1/runs/*/controls`,
    (r) => r.fulfill({ json: { runId: ids.runId, actions: [] } }),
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
  await page.goto(`/tasks/${ids.taskId}`);
}

const failedWorld = (): World => ({
  run: runOf(RUN, {
    status: "failed",
    finishedAt: stamp(30),
  }),
  steps: [
    stepOf(RUN.runId, 21, "team@1.writer", "completed"),
    stepOf(RUN.runId, 22, "team@2.reviewer", "failed", {
      error: { code: "STEP_FAILED" },
      finishedAt: stamp(25),
    }),
  ],
  retries: [],
  retryAnswer: (route) => route.fulfill({ status: 409, json: {} }),
});

const tryAgain = (page: Page) =>
  page.getByRole("button", { name: /^Try again/ });

test("a failed step of a finished run offers Try again and the run takes the new result", async ({ page }) => {
  const world = failedWorld();
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => release = resolve);
  world.retryAnswer = async (route) => {
    await held;
    world.run = runOf(RUN, { status: "completed", finishedAt: stamp(40) });
    world.steps = [
      stepOf(RUN.runId, 21, "team@1.writer", "completed"),
      stepOf(RUN.runId, 23, "team@2.reviewer", "completed"),
    ];
    await route.fulfill({ status: 201, json: world.run });
  };
  await open(page, world, ["run:control"]);
  await expect(tryAgain(page)).toHaveCount(1);
  await still(page, "run-retry-offered");
  await tryAgain(page).click();
  await expect(page.getByRole("button", { name: /Trying again/ }))
    .toBeDisabled();
  await still(page, "run-retry-busy");
  expect(world.retries).toEqual([{ fromStepId: FAILED_STEP }]);
  release();
  await expect(tryAgain(page)).toHaveCount(0);
  await expect(page.getByRole("status", { name: "Run updates" })).toContainText(
    /Reviewer.* worked this time\./,
  );
  await still(page, "run-retry-worked");
});

test("a canceled run offers Try again on its canceled step", async ({ page }) => {
  const world = failedWorld();
  world.run = runOf(RUN, { status: "canceled", finishedAt: stamp(30) });
  world.steps = [
    stepOf(RUN.runId, 21, "team@1.writer", "completed"),
    stepOf(RUN.runId, 22, "team@2.reviewer", "canceled", {
      finishedAt: stamp(25),
    }),
  ];
  await open(page, world, ["run:control"]);
  await expect(tryAgain(page)).toHaveCount(1);
  await still(page, "run-retry-offered-canceled");
});

test("a refused retry says so under the step and keeps Try again", async ({ page }) => {
  const world = failedWorld();
  await open(page, world, ["run:control"]);
  await tryAgain(page).click();
  await expect(
    page.getByText(
      "Bakery can't try this step again. Start a new run instead.",
    ),
  ).toBeVisible();
  await expect(tryAgain(page)).toHaveCount(1);
  await still(page, "run-retry-refused");
});

test("a person who may not control the run sees no Try again", async ({ page }) => {
  await open(page, failedWorld(), []);
  await expect(
    page.getByRole("list", { name: "Run steps" }).getByRole("listitem").filter({
      hasText: "Reviewer",
    }),
  ).toHaveCount(1);
  await expect(tryAgain(page)).toHaveCount(0);
});
