import { expect, type Page, type Route, test } from "@playwright/test";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const stamp = (second: number) =>
  `2026-12-22T13:08:${String(second).padStart(2, "0")}.000Z`;
const RUN = { taskId: uuid(12), runId: uuid(20) };
const MACHINE = "Mac mini";

const runOf = (over: Record<string, unknown> = {}) => ({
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
  stage: "implement",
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

const waitingRun = () => runOf({ slotWaitMachine: MACHINE, slotWaitPlace: 1 });

const taskOf = () => ({
  id: RUN.taskId,
  applicationId: uuid(4),
  repositoryId: uuid(5),
  conversationId: uuid(6),
  parentTaskId: null,
  title: "Ship the release",
  description: "Persisted description",
  taskType: "feature",
  status: "active",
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
});

const stepOf = (
  n: number,
  stepKey: string,
  status: string,
  over: Record<string, unknown> = {},
) => ({
  id: uuid(n),
  runId: RUN.runId,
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

type World = { run: ReturnType<typeof runOf>; steps: unknown[] };

const waitingWorld = (): World => ({
  run: waitingRun(),
  steps: [
    stepOf(21, "team@1.planner", "completed"),
    stepOf(22, "team@2.builder", "waiting", {
      startedAt: null,
      waitingReason: "waiting_for_machine",
    }),
  ],
});

async function open(page: Page, world: World) {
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
    (r) => r.fulfill({ json: pageOf([world.run]) }),
  );
  await page.route(
    `**/v1/tasks/${RUN.taskId}`,
    (r) => r.fulfill({ json: taskOf() }),
  );
  await page.route(
    "**/v1/runs?*",
    (r) => r.fulfill({ json: pageOf([world.run]) }),
  );
  await page.route(
    `**/v1/runs/${RUN.runId}`,
    (r) => r.fulfill({ json: world.run }),
  );
  await page.route(
    `**/v1/runs/${RUN.runId}/steps*`,
    (r) => r.fulfill({ json: pageOf(world.steps) }),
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
}

const slotLine = (page: Page) =>
  page.locator('[data-ui-region="run-slot-wait"]');

const taskStatus = (page: Page, word: string) =>
  page.locator(`[data-ui-region="task-status"][data-status="${word}"]`)
    .filter({ visible: true });

test("a run pinned to a busy one-slot machine reads waiting for a slot there with its place in line", async ({ page }) => {
  await open(page, waitingWorld());
  await expect(slotLine(page)).toHaveText(
    "Waiting for a slot on Mac mini: 1st in line. It starts when a slot frees up.",
  );
  await expect(taskStatus(page, "waitingForSlot").first()).toContainText(
    "Waiting for a slot on Mac mini",
  );
  await expect(taskStatus(page, "working")).toHaveCount(0);
  await still(page, "run-slot-waiting");
});

test("a run further back in line reads its place", async ({ page }) => {
  const world = waitingWorld();
  world.run = runOf({ slotWaitMachine: MACHINE, slotWaitPlace: 3 });
  await open(page, world);
  await expect(slotLine(page)).toHaveText(
    "Waiting for a slot on Mac mini: 3rd in line. It starts when a slot frees up.",
  );
});

const shownText = (page: Page, text: string) =>
  page.getByText(text).filter({ visible: true });

const startedLine = (page: Page) =>
  page.locator('[data-placement="line"]').filter({
    hasText: /^Started /,
    visible: true,
  });

const runState = (page: Page) =>
  page.locator('[data-slot="run-state"]').filter({ visible: true });

test("a queued run says which machines can take it", async ({ page }) => {
  await open(page, {
    run: runOf({
      status: "queued",
      startedAt: null,
      createdAt: new Date().toISOString(),
      eligibleMachines: [MACHINE],
    }),
    steps: [stepOf(22, "team@2.builder", "pending", { startedAt: null })],
  });
  await expect(
    shownText(
      page,
      "Waiting for a machine to pick it up. Can run on: Mac mini.",
    ),
  ).toBeVisible();
  await still(page, "run-queued-eligible-machines");
});

const runningWithNextStep = (eligibleMachines: string[]): World => ({
  run: runOf({ eligibleMachines }),
  steps: [
    stepOf(21, "team@1.planner", "running"),
    stepOf(22, "team@2.builder", "pending", { startedAt: null }),
  ],
});

test("a queued later step keeps the run running and names its machines", async ({ page }) => {
  await open(page, runningWithNextStep([MACHINE]));
  await expect(shownText(page, "Can run on: Mac mini.")).toBeVisible();
  await expect(startedLine(page)).toBeVisible();
  await expect(runState(page)).toHaveText("Running");
  await still(page, "run-running-next-step-machines");
});

test("a queued later step no machine can take keeps the run running", async ({ page }) => {
  await open(page, runningWithNextStep([]));
  await expect(
    shownText(page, "No online machine can take this run right now."),
  ).toBeVisible();
  await expect(startedLine(page)).toBeVisible();
  await expect(runState(page)).toHaveText("Running");
});

test("once the slot frees the waiting run reads running", async ({ page }) => {
  const world = waitingWorld();
  await open(page, world);
  await expect(slotLine(page)).toHaveCount(1);
  world.run = runOf();
  world.steps = [
    stepOf(21, "team@1.planner", "completed"),
    stepOf(22, "team@2.builder", "running"),
  ];
  await page.reload();
  await expect(taskStatus(page, "working").first()).toBeVisible();
  await expect(slotLine(page)).toHaveCount(0);
  await expect(taskStatus(page, "waitingForSlot")).toHaveCount(0);
  await still(page, "run-slot-freed");
});
