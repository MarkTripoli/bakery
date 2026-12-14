import { expect, type Page, type Route, test } from "@playwright/test";
import { registerPageHealth } from "./helpers/page-health.ts";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { rawOutput } from "./helpers/run-view.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const stamp = (second: number) =>
  `2026-01-01T00:00:${String(second).padStart(2, "0")}.000Z`;
const RUN = { taskId: uuid(12), runId: uuid(20) };
const AGENT_STEP = uuid(22);
const OUTPUT_STEP = uuid(23);
const SESSION = uuid(40);
const STREAM = uuid(30);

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
  sessionSteps: string[];
  streamSteps: string[];
  unreadable: string[];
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
      "**/v1/pull-requests?*",
      "**/v1/merge-attempts?*",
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
  await page.goto(`/tasks/${ids.taskId}`);
}

const failedWorld = (): World => ({
  run: runOf(RUN, { status: "failed", finishedAt: stamp(30) }),
  steps: [
    stepOf(RUN.runId, 21, "team@1.writer", "completed"),
    stepOf(RUN.runId, 22, "team@2.builder", "failed", {
      error: { code: "STEP_FAILED" },
      finishedAt: stamp(25),
    }),
    stepOf(RUN.runId, 23, "team@3.checker", "failed", {
      error: { code: "STEP_FAILED" },
      finishedAt: stamp(26),
    }),
    stepOf(RUN.runId, 24, "team@4.reviewer", "failed", {
      error: { code: "STEP_FAILED" },
      finishedAt: stamp(27),
    }),
  ],
  sessionSteps: [AGENT_STEP],
  streamSteps: [AGENT_STEP, OUTPUT_STEP],
  unreadable: [],
});

const row = (page: Page, name: string) =>
  page.getByRole("list", { name: "Run steps" }).getByRole("listitem").filter({
    hasText: name,
  });

test("each failed step offers to read what was recorded, by what was recorded", async ({ page }) => {
  await open(page, failedWorld(), []);
  await expect(
    row(page, "Builder").getByRole("button", {
      name: /^See what the agent did/,
    }),
  ).toHaveCount(1);
  await expect(
    row(page, "Checker").getByRole("button", { name: /^See its output/ }),
  ).toHaveCount(1);
  await expect(
    row(page, "Reviewer").getByText("Nothing was recorded for this step."),
  ).toBeVisible();
  await expect(
    row(page, "Reviewer").getByRole("button", {
      name: /See/,
    }),
  ).toHaveCount(0);
  await expect(row(page, "Writer").getByRole("button", { name: /See/ }))
    .toHaveCount(0);
  await still(page, "run-transcript-offered");
});

test("a step whose records cannot be read offers nothing to read", async ({ page }) => {
  await open(page, { ...failedWorld(), unreadable: [uuid(24)] }, []);
  await expect(
    row(page, "Builder").getByRole("button", {
      name: /^See what the agent did/,
    }),
  ).toHaveCount(1);
  await expect(row(page, "Reviewer")).toBeVisible();
  await expect(row(page, "Reviewer").getByRole("button", { name: /See/ }))
    .toHaveCount(0);
  await expect(
    row(page, "Reviewer").getByText("Nothing was recorded for this step."),
  ).toHaveCount(0);
});

test("seeing what the agent did selects that step and opens its output", async ({ page }) => {
  await open(page, failedWorld(), []);
  const step = page.getByRole("combobox", { name: "Step" });
  await row(page, "Builder").getByRole("button", {
    name: /^See what the agent did/,
  }).click();
  await expect(step).toHaveValue(AGENT_STEP);
  await expect(page.getByText("I read the retention window")).toBeVisible();
  const raw = rawOutput(page);
  await expect(raw).toBeVisible();
  await expect(raw).toBeInViewport();
  await expect(page.getByText("exit 1: nothing to change", { exact: false }))
    .toBeInViewport();
  await still(page, "run-transcript-opened");
});

test("seeing the output of a step with no agent session opens its output", async ({ page }) => {
  await open(page, failedWorld(), []);
  await row(page, "Checker").getByRole("button", { name: /^See its output/ })
    .click();
  await expect(page.getByRole("combobox", { name: "Step" })).toHaveValue(
    OUTPUT_STEP,
  );
  await expect(
    page.getByText("This step has no agent session.", { exact: false }),
  )
    .toBeVisible();
  await expect(rawOutput(page)).toBeVisible();
});

test(
  "the button keeps its natural width and a 44 px target on a phone",
  async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "phone layout only");
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, failedWorld(), []);
    const button = row(page, "Builder").getByRole("button", {
      name: /^See what the agent did/,
    });
    const box = (await button.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeLessThan(260);
    await still(page, "run-transcript-phone");
  },
);

test(
  "a long step name never runs under its date on a phone",
  async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "phone layout only");
    await page.setViewportSize({ width: 390, height: 844 });
    const world = failedWorld();
    world.steps[1] = stepOf(
      RUN.runId,
      22,
      "team@2.retention-window-purge-rule-migration-builder-for-every-tenant",
      "failed",
      { error: { code: "STEP_FAILED" }, finishedAt: stamp(25) },
    );
    await open(page, world, []);
    const item = page.getByRole("list", { name: "Run steps" }).getByRole(
      "listitem",
    ).filter({
      has: page.getByRole("button", { name: /^See what the agent did/ }),
    });
    const title = (await item.locator("strong").boundingBox())!;
    const date = (await item.locator("time").boundingBox())!;
    const beside = title.x + title.width <= date.x;
    const above = title.y + title.height <= date.y;
    expect(beside || above).toBe(true);
    expect(title.x + title.width).toBeLessThanOrEqual(390);
    await expect(item.locator("strong")).toHaveText(
      "Retention window purge rule migration builder for every tenant · 2",
    );
    const cut = await item.locator("strong, .ui-tclc__summary").evaluateAll((
      parts,
    ) => parts.filter((part) => part.scrollWidth > part.clientWidth).length);
    expect(cut).toBe(0);
    await still(page, "run-transcript-long-name-phone");
  },
);
