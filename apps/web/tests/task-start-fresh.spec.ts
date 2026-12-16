import { expect, type Page, type Route, test } from "@playwright/test";
import { registerPageHealth } from "./helpers/page-health.ts";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { still } from "./helpers/stills.ts";
import { presetRead } from "./helpers/preset-read.ts";

registerPageHealth(test);

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const stamp = (second: number) =>
  `2026-01-01T00:00:${String(second).padStart(2, "0")}.000Z`;
const RUN = { taskId: uuid(12), runId: uuid(20) };
const SESSION = uuid(40);
const STREAM = uuid(30);

const runOf = (
  ids: { taskId: string; runId: string },
  over: Record<string, unknown> = {},
) => ({
  id: ids.runId,
  taskId: ids.taskId,
  workflowVersionId: uuid(22),
  repositoryProfileId: uuid(7),
  repositoryProfileRevision: 1,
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
  repositoryProfileId: uuid(7),
  repositoryProfileRevision: 1,
  repositoryProfileDigest: "c".repeat(64),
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
  sessionSteps: string[];
  streamSteps: string[];
  unreadable: string[];
  pullRequests?: unknown[];
};

const sessionOf = (runStepId: string) => ({
  id: SESSION,
  runStepId,
  conversationId: uuid(6),
  agentVersionId: uuid(41),
  harness: "codex",
  status: "failed",
  resumeRef: null,
  parentSessionId: null,
  createdAt: stamp(2),
  updatedAt: stamp(3),
  version: 1,
  adapterCapabilities: {},
});

const streamOf = (runStepId: string) => ({
  streamId: STREAM,
  organizationId: MOCK_ORGANIZATION_ID,
  applicationId: uuid(4),
  repositoryId: uuid(5),
  jobId: uuid(31),
  taskId: RUN.taskId,
  runStepId,
  conversationId: uuid(6),
  logicalActor: "native:harness.implement",
  highwater: "1",
  closed: false,
  capture: "capturing",
  reason: null,
  archive: "pending",
  archiveFailure: null,
  archivedAt: null,
  historyExpiresAt: null,
  segments: [],
  producers: [{ writerGeneration: "1", attemptId: uuid(32), attemptNo: 1 }],
  createdAt: stamp(3),
});

const feedItem = (sequence: number, body: string) => ({
  id: uuid(100 + sequence),
  sessionId: SESSION,
  sequence: String(sequence),
  kind: "message",
  occurredAt: new Date(Date.now() - 60_000).toISOString(),
  redacted: false,
  message: {
    messageId: uuid(200 + sequence),
    authorId: null,
    authorKind: "agent",
    messageType: "assistant",
    body,
  },
  terminal: null,
  status: null,
  tool: null,
  fileChange: null,
  artifact: null,
  usage: null,
  deliveredInput: null,
});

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
      "**/v1/merge-attempts?*",
      `**/v1/runs/${ids.runId}/checks*`,
      `**/v1/runs/${ids.runId}/reviews*`,
      `**/v1/runs/${ids.runId}/delivery-decisions*`,
      `**/v1/runs/${ids.runId}/route-continuations`,
      `**/v1/runs/${ids.runId}/activity*`,
    ]
  ) await page.route(pattern, empty);
  await page.route(
    "**/v1/pull-requests?*",
    (route) => route.fulfill({ json: pageOf(world.pullRequests ?? []) }),
  );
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
  await page.route("**/v1/output-streams?*", (route) => {
    const runStepId =
      new URL(route.request().url()).searchParams.get("runStepId") ?? "";
    if (world.unreadable.includes(runStepId)) {
      return route.fulfill({ status: 500, json: { title: "Unavailable" } });
    }
    return route.fulfill({
      json: {
        items: world.streamSteps.includes(runStepId)
          ? [streamOf(runStepId)]
          : [],
        nextCursor: null,
        encodedBytes: 1000,
      },
    });
  });
  await page.route("**/v1/sessions?*", (route) => {
    const runStepId =
      new URL(route.request().url()).searchParams.get("runStepId") ?? "";
    if (world.unreadable.includes(runStepId)) {
      return route.fulfill({ status: 500, json: { title: "Unavailable" } });
    }
    return route.fulfill({
      json: {
        items: world.sessionSteps.includes(runStepId)
          ? [sessionOf(runStepId)]
          : [],
        nextCursor: null,
      },
    });
  });
  await page.route(`**/v1/sessions/${SESSION}/feed`, (route) =>
    route.fulfill({
      json: {
        items: [
          feedItem(1, "I read the retention window and changed nothing."),
        ],
        nextCursor: null,
      },
    }));
  await page.route(`**/v1/sessions/${SESSION}/feed/stream`, () => {});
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
  await page.routeWebSocket("**/v1/events?*", (socket) => {
    socket.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (frame.type !== "output.subscribe") return;
      socket.send(JSON.stringify({
        type: "output.batch",
        requestId: frame.requestId,
        streamId: STREAM,
        batch: {
          sessionId: STREAM,
          writerGeneration: "1",
          batchId: crypto.randomUUID(),
          sequence: "1",
          parts: [{
            itemId: crypto.randomUUID(),
            channel: "stdout",
            text:
              "$ pnpm test retention\nretention window: 30 days\nno rows matched the purge rule\nexit 1: nothing to change",
          }],
          capture: "capturing",
          reason: null,
          digest: "a".repeat(64),
        },
      }));
    });
  });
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
        activeProfileId: uuid(7),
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
  await page.goto(`/tasks/${ids.taskId}`);
}

const COMMITTED = { baseSha: "a".repeat(40), headSha: "b".repeat(40) };
const UNCHANGED = { baseSha: "a".repeat(40), headSha: "a".repeat(40) };

const failedRun = (
  output: Record<string, unknown>,
  error?: unknown,
): World => ({
  run: runOf(RUN, { status: "failed", finishedAt: stamp(30) }),
  steps: [
    stepOf(RUN.runId, 21, "team@1.writer", "completed", { output }),
    stepOf(RUN.runId, 22, "team@2.builder", "failed", {
      error: error ?? { code: "STEP_FAILED" },
      finishedAt: stamp(25),
    }),
  ],
  sessionSteps: [],
  streamSteps: [],
  unreadable: [],
});

const offer = (page: Page) =>
  page.getByRole("button", { name: /^Start fresh from/ });

const RUN_WRITE = ["run:write"];

const FRESH_LINE =
  "This run starts from main. Bakery first removes the earlier change from the machine's copy. Nothing in the repository changes.";

test("offers to start fresh when the machine's copy holds the last run's change", async ({ page }) => {
  await open(page, failedRun(COMMITTED), RUN_WRITE);
  await expect(offer(page)).toHaveText("Start fresh from main");
  await expect(page.locator('[data-fresh="reason"]')).toHaveText(
    "The machine's copy still has the change from the last run, so a new run builds on top of it.",
  );
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toBeVisible();
  await still(page, "start-fresh-offered");
});

test("offers nothing when the machine's copy is clean", async ({ page }) => {
  await open(page, failedRun(UNCHANGED), RUN_WRITE);
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toBeVisible();
  await expect(offer(page)).toHaveCount(0);
  await expect(page.locator('[data-fresh="reason"]')).toHaveCount(0);
  await still(page, "start-fresh-not-offered");
});

test("offers nothing to someone who may not start runs", async ({ page }) => {
  await open(page, failedRun(COMMITTED), []);
  await expect(offer(page)).toHaveCount(0);
});

const formHeading = (page: Page) =>
  page.getByRole("heading", { name: "Start a run" });

test("Start fresh from main opens the run form with focus on its heading, and Cancel returns to the offer", async ({ page }) => {
  await open(page, failedRun(COMMITTED), RUN_WRITE);
  await offer(page).focus();
  await page.keyboard.press("Enter");
  await expect(formHeading(page)).toBeFocused();
  await expect(page.getByText(FRESH_LINE)).toBeVisible();
  await expect(offer(page)).toHaveCount(0);
  await still(page, "start-fresh-form");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(offer(page)).toBeFocused();
  await expect(formHeading(page)).toHaveCount(0);
});

test("the action row waits for the steps instead of flashing", async ({ page }) => {
  const world = failedRun(COMMITTED);
  await open(page, world, RUN_WRITE);
  let release!: () => void;
  const held = new Promise<void>((resolve) => release = resolve);
  await page.route(`**/v1/runs/${RUN.runId}/steps*`, async (route) => {
    await held;
    return route.fulfill({ json: pageOf(world.steps) });
  });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Current run" }))
    .toBeVisible();
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toHaveCount(0);
  release();
  await expect(offer(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toBeVisible();
});

test("Start fresh from main starts the run asking for a fresh start", async ({ page }) => {
  await open(page, failedRun(COMMITTED), RUN_WRITE);
  const started: unknown[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => release = resolve);
  await page.route(`**/v1/tasks/${RUN.taskId}/runs`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    started.push(route.request().postDataJSON());
    await held;
    return route.fulfill({
      status: 201,
      json: {
        ...runOf(RUN, { status: "running" }),
        id: uuid(99),
        workflowVersionId: uuid(22),
        repositoryProfileId: uuid(7),
      },
    });
  });
  await offer(page).click();
  await expect(page.getByRole("combobox", { name: /^Workflow/ })).toHaveValue(
    "fixed-coding",
  );
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect.poll(() => started.length).toBe(1);
  await expect(page.getByRole("button", { name: "Starting run…" }))
    .toBeVisible();
  await still(page, "start-fresh-starting");
  release();
  expect(started[0]).toMatchObject({
    executionMode: "repository",
    startFresh: true,
  });
});

test("a plain Start a new run does not ask for a fresh start", async ({ page }) => {
  await open(page, failedRun(COMMITTED), RUN_WRITE);
  const started: unknown[] = [];
  await page.route(`**/v1/tasks/${RUN.taskId}/runs`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    started.push(route.request().postDataJSON());
    return route.fulfill({
      status: 201,
      json: {
        ...runOf(RUN, { status: "running" }),
        id: uuid(99),
        workflowVersionId: uuid(22),
        repositoryProfileId: uuid(7),
      },
    });
  });
  const startNew = page.getByRole("button", { name: "Start a new run" });
  await startNew.click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(startNew).toBeFocused();
  await startNew.click();
  await expect(page.getByRole("combobox", { name: /^Workflow/ })).toHaveValue(
    "fixed-coding",
  );
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect.poll(() => started.length).toBe(1);
  expect(started[0]).not.toHaveProperty("startFresh");
});

test("Start a new run brings the whole form into view, Start run included", async ({ page, isMobile }) => {
  const projectWindow = page.viewportSize();
  await page.setViewportSize({ width: 1440, height: 640 });
  await open(page, failedRun(COMMITTED), RUN_WRITE);
  await page.getByRole("button", { name: "Start a new run" }).click();
  await expect(page.getByRole("heading", { name: "Start a run" }))
    .toBeFocused();
  const startRun = page.getByRole("button", {
    name: "Start agent",
    exact: true,
  });
  await expect(startRun).toBeInViewport();
  if (projectWindow !== null) await page.setViewportSize(projectWindow);
  await still(
    page,
    "start-run-form-in-view",
    undefined,
    isMobile ? {} : { scrollTo: startRun },
  );
});

const finishedRun = (pullRequests: unknown[] = []): World => ({
  run: runOf(RUN, { status: "completed", finishedAt: stamp(30) }),
  steps: [
    stepOf(RUN.runId, 21, "team@1.writer", "completed", {
      output: UNCHANGED,
      finishedAt: stamp(25),
    }),
  ],
  sessionSteps: [],
  streamSteps: [],
  unreadable: [],
  pullRequests,
});

const presetOf = (id: string, nameKey: string) =>
  presetRead({
    id,
    revision: 2,
    digest: "a".repeat(64),
    nameKey,
    steps: [{ id: "implement", uses: "harness.implement" }],
    acceptsTarget: false,
    defaultBudgetLimitUsd: "5.00",
    availability: {
      minimumBudgetLimitUsd: null,
      status: "ready",
      reasons: [],
    },
  });

test("a run that finished without a pull request offers a new run with Deliver picked", async ({ page }) => {
  await open(page, finishedRun(), RUN_WRITE);
  await page.route("**/v1/workflow-presets*", (route) =>
    route.fulfill({
      json: pageOf([
        presetOf("fixed-coding", "workflowPresets.fixedCoding.name"),
        presetOf("deliver-oneshot", "workflowPresets.deliverOneshot.name"),
      ]),
    }));
  const startNew = page.getByRole("button", { name: "Start a new run" });
  await expect(startNew).toBeVisible();
  await startNew.click();
  await expect(page.getByRole("combobox", { name: /^Workflow/ })).toHaveValue(
    "deliver-oneshot",
  );
  await still(page, "finished-without-pull-request-new-run");
});

test("a run that finished with a pull request offers no new run", async ({ page }) => {
  const pullRequestsRead = page.waitForResponse((response) =>
    response.url().includes("/v1/pull-requests")
  );
  await open(
    page,
    finishedRun([{
      id: uuid(601),
      taskId: RUN.taskId,
      repositoryId: uuid(5),
      runId: RUN.runId,
      providerNumber: 1,
      url: "https://github.com/o/r/pull/1",
      headSha: "b".repeat(40),
      baseSha: "a".repeat(40),
      status: "open",
      mergedSha: null,
      createdAt: stamp(28),
      updatedAt: stamp(28),
      version: 1,
      mayMerge: true,
      mergeMethod: "squash",
      targetBranch: "main",
    }]),
    RUN_WRITE,
  );
  await pullRequestsRead;
  await expect(page.getByText("1 step in 29 s")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toHaveCount(0);
});

test("a pull request list that cannot be read says so and reads it again", async ({ page }) => {
  let failing = true;
  await open(page, finishedRun(), RUN_WRITE);
  await page.route(
    "**/v1/pull-requests?*",
    (route) =>
      failing
        ? route.fulfill({ status: 500, json: { code: "internal" } })
        : route.fulfill({ json: pageOf([]) }),
  );
  await page.reload();
  const notice = page.getByTestId("finished-pull-requests-error");
  await expect(notice).toContainText(
    "Bakery couldn't check whether this run opened a pull request.",
    { timeout: 20_000 },
  );
  failing = false;
  await notice.getByRole("button", { name: "Try again" }).click();
  await expect(notice).toHaveCount(0);
});

test("a plain Start a new run after a failed run picks the coding workflow", async ({ page }) => {
  await open(page, failedRun(COMMITTED), RUN_WRITE);
  await page.route("**/v1/workflow-presets*", (route) =>
    route.fulfill({
      json: pageOf([
        presetOf("fixed-coding", "workflowPresets.fixedCoding.name"),
        presetOf("deliver-oneshot", "workflowPresets.deliverOneshot.name"),
      ]),
    }));
  await page.getByRole("button", { name: "Start a new run" }).click();
  await expect(page.getByRole("combobox", { name: /^Workflow/ })).toHaveValue(
    "fixed-coding",
  );
  await expect(page.getByRole("button", { name: "Start agent", exact: true }))
    .toBeEnabled();
});

test("a refused clear says why and the offer comes back", async ({ page }) => {
  await open(
    page,
    failedRun(UNCHANGED, { code: "CLAUDE_HARNESS_START_FRESH_BASE_MISSING" }),
    RUN_WRITE,
  );
  await expect(
    page.getByText(
      "Bakery couldn't clear the machine's copy, because it doesn't have the commit this run starts from. Fetch the repository on that machine, then start fresh again.",
    ),
  ).toBeVisible();
  await expect(offer(page)).toBeVisible();
  await still(page, "start-fresh-refused");
});
