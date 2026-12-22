import {
  expect,
  type Locator,
  type Page,
  type Route,
  test,
  type WebSocketRoute,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";
import { closeTools, openRunTool } from "./helpers/run-view.ts";

registerPageHealth(test);

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const id = uuid(12);
const runId = uuid(20);
const doneStepId = uuid(21);
const waitingStepId = uuid(22);
const approvalId = uuid(50);
const BASE = "a7254e7".padEnd(40, "c");
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

const run = {
  id: runId,
  taskId: id,
  workflowVersionId: uuid(23),
  repositoryProfileId: null,
  repositoryProfileRevision: null,
  repositoryProfileDigest: null,
  observationId: null,
  observationDigest: null,
  baseSha: BASE,
  workspaceBaseSha: null,
  requestedBy: uuid(1),
  inngestRunId: null,
  environment: "live",
  status: "running",
  budgetLimitUsd: "10.00",
  startedAt: "2026-01-01T00:00:01.000Z",
  finishedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:01:00.000Z",
  version: 4,
  waitingOnModel: false,
  budgetSummary: {
    installation: null,
    run: {
      scope: "run",
      runId,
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
const stepRow = (stepId: string, stepKey: string, status: string) => ({
  id: stepId,
  runId,
  stepKey,
  iteration: 1,
  seatMemory: null,
  status,
  input: {},
  output: null,
  error: null,
  startedAt: "2026-01-01T00:00:02.000Z",
  finishedAt: null,
  createdAt: stepKey === "design"
    ? "2026-01-01T00:00:02.000Z"
    : "2026-01-01T00:00:03.000Z",
  updatedAt: "2026-01-01T00:00:03.000Z",
  version: 1,
  handoffManifest: null,
});
const task = {
  id,
  applicationId: uuid(4),
  repositoryId: uuid(5),
  conversationId: uuid(6),
  parentTaskId: null,
  title: "Add invoice export",
  description: "Persisted description",
  taskType: "feature",
  status: "draft",
  priority: 50,
  createdBy: uuid(1),
  currentRunId: runId,
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: 1,
  repositoryProfileId: null,
  repositoryProfileRevision: null,
  repositoryProfileDigest: null,
  observationId: null,
  observationDigest: null,
  baseSha: BASE,
};
const approval = (over: Record<string, unknown> = {}) => ({
  id: approvalId,
  kind: "approval",
  taskId: id,
  conversationId: uuid(6),
  turnId: null,
  runId: null,
  prompt: "Approve the design before Bakery builds.",
  status: "open",
  subjectType: "run_step",
  subjectId: runId,
  subjectDigest: "d".repeat(64),
  scope: null,
  policyDigest: "e".repeat(64),
  decision: null,
  decisionComment: null,
  decidedBy: null,
  decidedAt: null,
  consumedAt: null,
  consumedByRunId: null,
  revokedAt: null,
  revokedBy: null,
  expiresAt: iso(7 * 86_400_000 + 60_000),
  createdAt: iso(-60_000),
  updatedAt: iso(-60_000),
  version: 1,
  mayDecide: true,
  ...over,
});
const problem = (status: number, code: string, reason?: string) => ({
  type: "about:blank",
  title: code,
  status,
  code,
  detail: code,
  requestId: uuid(110),
  traceId: uuid(111),
  retryable: false,
  ...(reason === undefined ? {} : { reason }),
});
const list = <T>(items: T[]) => ({ items, nextCursor: null });

const runOutput = {
  id: uuid(70),
  taskId: id,
  artifactType: "plan",
  name: "Export plan",
  currentVersionId: uuid(71),
  createdAt: "2026-01-01T00:00:30.000Z",
  updatedAt: "2026-01-01T00:00:30.000Z",
  version: 1,
  pinnedAt: null,
  pinnedBy: null,
};

type State = {
  approvals: ReturnType<typeof approval>[];
  decisions: { key: string | undefined; body: Record<string, unknown> }[];
  reply?: (route: Route) => Promise<void>;
  runStatus: string;
  stepStatus: string;
  push: () => void;
  tick: () => void;
};

type OpenOptions = {
  stepsBefore?: number;
  prepare?: (page: Page, state: State) => Promise<void>;
  route?: Record<string, unknown>;
  teamSteps?: boolean;
  mayDecide?: boolean;
  unreadable?: boolean;
  waitingFor?: { principalId: string; displayName: string }[];
  target?: (route: Route) => Promise<void>;
  finished?: boolean;
  outputs?: boolean;
  path?: string;
  teamRows?: (waitingStatus: string) => Record<string, unknown>[];
};

async function open(page: Page, options: OpenOptions = {}): Promise<State> {
  const teamSteps = options.teamSteps ?? (options.route !== undefined ||
    options.unreadable === true);
  const state: State = {
    approvals: options.unreadable ? [] : [
      approval({
        ...(options.route === undefined ? {} : { route: options.route }),
        ...(options.mayDecide === undefined
          ? {}
          : { mayDecide: options.mayDecide }),
      }),
    ],
    decisions: [],
    runStatus: "running",
    stepStatus: "waiting",
    push: () => {},
    tick: () => {},
  };
  await mockAuthenticatedSession(page);
  await page.route(`**/v1/tasks/${id}`, (r) => r.fulfill({ json: task }));
  await page.route(
    `**/v1/runs/${runId}`,
    (r) => r.fulfill({ json: { ...run, status: state.runStatus } }),
  );
  const before = options.stepsBefore ?? 0;
  let stepReads = 0;
  await page.route(
    `**/v1/runs/${runId}/steps*`,
    (r) => {
      stepReads += 1;
      if (before > 0 && stepReads === 1) {
        return r.fulfill({
          json: {
            items: Array.from(
              { length: before },
              (_, index) => stepRow(uuid(30 + index), "design", "completed"),
            ),
            nextCursor: "page-2",
          },
        });
      }
      return r.fulfill({
        json: list(
          options.teamRows?.(state.stepStatus) ?? (teamSteps
            ? [
              {
                ...stepRow(doneStepId, "team@1.writer", "completed"),
                passes: [{ loop: "route", pass: 1, max: 5 }],
              },
              {
                ...stepRow(waitingStepId, "team@2.reviewer", state.stepStatus),
                passes: [{ loop: "route", pass: 2, max: 5 }],
                ...(options.waitingFor === undefined
                  ? {}
                  : { waitingFor: options.waitingFor }),
              },
            ]
            : [
              stepRow(doneStepId, "design", "completed"),
              stepRow(waitingStepId, "signoff", state.stepStatus),
            ]),
        ),
      });
    },
  );
  await page.route(`**/v1/runs/${runId}/controls`, (r) => {
    const ended = state.runStatus === "completed";
    return r.fulfill({
      json: {
        runId,
        actions: ["pause", "resume", "cancel", "interrupt"].map((action) => ({
          action,
          canRequest: !ended,
          reason: ended ? "already_terminal" : "allowed",
        })),
      },
    });
  });
  const empty = (r: Route) => r.fulfill({ json: list([]) });
  for (
    const pattern of [
      "**/v1/artifacts?*",
      "**/v1/conversations/*/messages*",
      "**/v1/conversations/*/turns*",
      "**/v1/plan-revisions*",
      "**/v1/questions*",
      "**/v1/coordination-plans*",
      "**/v1/conversations/*/workflow-definition-proposals*",
      "**/v1/pull-requests?*",
      "**/v1/merge-attempts?*",
      `**/v1/runs/${runId}/checks*`,
      `**/v1/runs/${runId}/reviews*`,
      `**/v1/runs/${runId}/delivery-decisions*`,
      `**/v1/runs/${runId}/route-continuations`,
    ]
  ) await page.route(pattern, empty);
  if (options.outputs) {
    await page.route("**/v1/artifacts?*", (r) =>
      r.fulfill({
        json: list(
          new URL(r.request().url()).searchParams.has("artifactType")
            ? []
            : [runOutput],
        ),
      }));
  }
  await page.route("**/v1/conversations/*/participants*", (r) =>
    r.fulfill({
      json: list([
        {
          principalId: uuid(1),
          principalType: "human",
          displayName: "Ana Ruiz",
        },
      ]),
    }));
  await page.route(
    "**/v1/approvals?*",
    (r) => r.fulfill({ json: list(state.approvals) }),
  );
  await page.route(
    (url) => url.pathname === `/v1/tasks/${id}/runs`,
    (r) => r.fulfill({ json: list([{ ...run, status: state.runStatus }]) }),
  );
  await page.route(
    `**/v1/runs/${runId}/requests/mine*`,
    (r) => r.fulfill({ json: { requests: [] } }),
  );
  await page.route("**/v1/approvals/*/decision", async (r) => {
    const request = r.request();
    state.decisions.push({
      key: request.headers()["idempotency-key"],
      body: request.postDataJSON() as Record<string, unknown>,
    });
    if (state.reply) return await state.reply(r);
    const body = request.postDataJSON() as { decision: string };
    state.approvals = [
      approval({
        status: "answered",
        decision: body.decision,
        version: 2,
      }),
    ];
    await r.fulfill({ json: state.approvals[0] });
  });
  if (options.target) {
    await page.route(`**/v1/tasks/${id}/target`, options.target);
  }
  const sockets: WebSocketRoute[] = [];
  const requests = new Map<WebSocketRoute, string>();
  let sequence = 1;
  await page.routeWebSocket(/\/v1\/events/, (socket) => {
    sockets.push(socket);
    socket.send(JSON.stringify({
      type: "hello",
      protocolVersion: 1,
      connectionId: crypto.randomUUID(),
      highwater: "1",
      retainedFrom: "0",
    }));
    socket.onMessage((message) => {
      const frame = JSON.parse(String(message)) as Record<string, unknown>;
      if (frame.type !== "subscribe") return;
      requests.set(socket, String(frame.requestId));
      sequence += 1;
      socket.send(JSON.stringify({
        type: "cursor",
        requestId: requests.get(socket),
        cursor: `cursor-${sequence}`,
        highwater: String(sequence),
      }));
    });
  });
  state.tick = () => {
    const socket = sockets.at(-1);
    if (!socket) return;
    sequence += 1;
    socket.send(JSON.stringify({
      type: "cursor",
      requestId: requests.get(socket),
      cursor: `cursor-${sequence}`,
      highwater: String(sequence),
    }));
  };
  state.push = () => {
    const socket = sockets.at(-1);
    if (!socket) return;
    sequence += 1;
    socket.send(JSON.stringify({
      type: "events",
      requestId: requests.get(socket),
      events: [],
      highwater: String(sequence),
    }));
    socket.send(JSON.stringify({
      type: "cursor",
      requestId: requests.get(socket),
      cursor: `cursor-${sequence}`,
      highwater: String(sequence),
    }));
  };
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
  await options.prepare?.(page, state);
  await page.goto(options.path ?? `/tasks/${id}?tool=run`);
  return state;
}

const pane = (page: Page) =>
  page.locator(
    '[data-ui-region="step-approval"], [data-ui-region="step-approval-inline"]',
  );

async function review(page: Page, name = "Review the signoff") {
  await page.getByRole("button", { name }).click();
  await expect(pane(page).first()).toBeVisible();
}

const DECIDED = "Your decision on the signoff was recorded.";
const answered = (decision: string, comment: string | null = null) =>
  approval({
    status: "answered",
    decision,
    decisionComment: comment,
    decidedBy: uuid(1),
    decidedAt: iso(-30_000),
    version: 2,
  });

const decideAs = (state: State, decision: string) => {
  state.reply = async (route) => {
    const body = route.request().postDataJSON() as { comment?: string };
    state.approvals = [answered(decision, body.comment ?? null)];
    state.runStatus = decision === "approve" ? "running" : "canceled";
    await route.fulfill({ json: state.approvals[0] });
  };
};

test("an approval past the first page of steps still names its step", async ({ page }) => {
  await open(page, { stepsBefore: 25 });
  await expect(
    page.getByText("The signoff needs your approval before Bakery builds."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Review the signoff" }))
    .toBeVisible();
});

test("an approval after five hundred steps is still named right", async ({ page }) => {
  await open(page, { stepsBefore: 500 });
  await expect(
    page.getByText("The signoff needs your approval before Bakery builds."),
  ).toBeVisible();
});

test("a run waiting at an approval step says so and offers the review", async ({ page }) => {
  await open(page);
  await expect(page.getByText("Waiting for you", { exact: true }))
    .toBeVisible();
  await expect(
    page.getByText("The signoff needs your approval before Bakery builds."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Review the signoff" }))
    .toBeVisible();
  const status = page.locator('[data-ui-region="task-status"]');
  await expect(status).toContainText("Waiting for approval");
  await expect(status).toHaveAttribute("data-status", "needsYou");
  await page.mouse.move(5, 5);
  await still(page, "step-approval-waiting");
});

test("a phone keeps the waiting status on one line beside its sentence", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const state = page.locator('[data-slot="run-state"]');
  await expect(state).toHaveText("Waiting for you");
  expect((await state.boundingBox())!.height).toBeLessThan(28);
  const review = page.getByRole("button", { name: "Review the signoff" });
  await expect(review).toBeVisible();
  const row = (await page.locator('[data-slot="run-status"]').boundingBox())!;
  const reviewBox = (await review.boundingBox())!;
  expect(reviewBox.x - row.x).toBeLessThan(12);
});

test("a notification about a step approval lands on the open review", async ({ page }) => {
  await page.clock.install();
  await open(page, { path: `/tasks/${id}?at=approval:${approvalId}` });
  await expect(page.locator("#step-approval-heading")).toBeVisible();
  await expect(page.locator(`[data-approval-id="${approvalId}"]`))
    .toBeVisible();
  await page.clock.runFor(4_500);
  await expect(page.locator("#step-approval-heading")).toBeVisible();
  await expect(
    page.getByText("The part this notification was about is no longer here"),
  ).toHaveCount(0);
});

test("a live tick with no new events never re-reads the approvals", async ({ page }) => {
  let reads = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/v1/approvals") reads += 1;
  });
  await page.clock.install();
  const state = await open(page);
  await expect(page.getByRole("button", { name: "Review the signoff" }))
    .toBeVisible();
  await page.waitForLoadState("networkidle");
  const settled = reads;
  for (let tick = 0; tick < 6; tick += 1) {
    state.tick();
    await page.clock.runFor(250);
    await page.waitForLoadState("networkidle");
  }
  expect(reads - settled, "ticks alone cause no reads").toBeLessThanOrEqual(1);
  const beforePush = reads;
  state.push();
  await expect.poll(() => reads - beforePush).toBeGreaterThanOrEqual(1);
});

test("a Deliver plan sign-off is named for the plan, never for its step key (#429)", async ({ page }) => {
  await open(page, {
    teamRows: (waitingStatus) => [
      stepRow(doneStepId, "plan", "completed"),
      stepRow(waitingStepId, "plan_signoff.approve", waitingStatus),
    ],
    prepare: async (page, state) => {
      state.approvals = [
        approval({ prompt: "Approve the plan before the build starts." }),
      ];
      await page.route(
        `**/v1/runs/${runId}`,
        (r) =>
          r.fulfill({
            json: { ...run, status: state.runStatus, stage: "plan" },
          }),
      );
    },
  });
  await expect(page.locator('[data-ui-region="task-status"]'))
    .toContainText(/^Plan · /);
  await expect(
    page.getByText("The plan needs your approval before Bakery builds."),
  ).toBeVisible();
  await expect(
    page.getByRole("list", { name: "Run steps" }).getByText(
      "Approve the plan",
      { exact: true },
    ),
  ).toBeVisible();
  const offer = page.getByRole("button", { name: "Review the plan" });
  await expect(offer).toBeVisible();
  await expect(page.getByText(/signoff/i)).toHaveCount(0);
  await page.mouse.move(5, 5);
  await still(page, "sign-off-waiting-plan");
  await review(page, "Review the plan");
  const named = { name: "Approve the plan" };
  await expect(
    page.getByRole("region", named).or(page.getByRole("dialog", named))
      .first(),
  ).toBeVisible();
  await expect(pane(page).first()).not.toContainText(/signoff/i);
  await page.mouse.move(5, 5);
  await still(page, "sign-off-review-plan");
});

test("Request changes at a plan sign-off says the plan will be redone, and the run goes on (#1985)", async ({ page }) => {
  const state = await open(page, {
    teamRows: (waitingStatus) => [
      stepRow(doneStepId, "plan", "completed"),
      stepRow(waitingStepId, "plan_signoff.approve", waitingStatus),
    ],
    prepare: async (page, state) => {
      state.approvals = [
        approval({ prompt: "Approve the plan before the build starts." }),
      ];
      await page.route(
        `**/v1/runs/${runId}`,
        (r) =>
          r.fulfill({
            json: { ...run, status: state.runStatus, stage: "plan" },
          }),
      );
    },
  });
  decideAs(state, "request_changes");
  await review(page, "Review the plan");
  await expect(
    pane(page).first().getByText(
      "The plan will be redone with your note.",
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Request changes" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("The plan will be redone with your note.");
  await expect(dialog).not.toContainText("This ends the run");
  await dialog.getByLabel("What should change?").fill("Cover refunds too.");
  await dialog.getByRole("button", { name: "Ask for changes" }).click();
  expect(state.decisions[0].body).toEqual({
    decision: "request_changes",
    comment: "Cover refunds too.",
    expectedVersion: 1,
  });
  await expect(page.locator('[data-ui-region="step-approval-announcement"]'))
    .toHaveText("Changes asked for. The plan will be redone with your note.");
});

test("a long note keeps Ask for changes on screen and scrolls the note instead (#1985)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  const state = await open(page, {
    path: `/tasks/${id}`,
    teamRows: (waitingStatus) => [
      stepRow(doneStepId, "plan", "completed"),
      stepRow(waitingStepId, "plan_signoff.approve", waitingStatus),
    ],
    prepare: (_page, state) => {
      state.approvals = [
        approval({ prompt: "Approve the plan before the build starts." }),
      ];
      return Promise.resolve();
    },
  });
  decideAs(state, "request_changes");
  await review(page, "Review the plan");
  await page.getByRole("button", { name: "Request changes" }).click();
  const dialog = page.getByRole("alertdialog");
  const note = Array.from(
    { length: 60 },
    (_, line) => `Line ${line + 1}: cover this case too.`,
  ).join("\n");
  await dialog.getByLabel("What should change?").fill(note);
  const submit = dialog.getByRole("button", { name: "Ask for changes" });
  await expect(submit).toBeInViewport({ ratio: 1 });
  const body = dialog.locator("[data-ask-body]");
  expect(
    await body.evaluate((element) =>
      element.scrollHeight > element.clientHeight
    ),
  ).toBe(true);
  await submit.click();
  expect(state.decisions[0].body).toMatchObject({
    decision: "request_changes",
    comment: note,
  });
});

test("a Deliver design sign-off says the plan comes next, not the build (#429)", async ({ page }) => {
  await open(page, {
    teamRows: (waitingStatus) => [
      stepRow(doneStepId, "design", "completed"),
      stepRow(waitingStepId, "design_signoff.approve", waitingStatus),
    ],
    prepare: async (page, state) => {
      state.approvals = [
        approval({ prompt: "Approve the design before it is planned." }),
      ];
      await page.route(
        `**/v1/runs/${runId}`,
        (r) =>
          r.fulfill({
            json: { ...run, status: state.runStatus, stage: "plan" },
          }),
      );
    },
  });
  await expect(
    page.getByText(
      "The design needs your approval before Bakery plans the work.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Review the design" }))
    .toBeVisible();
  await page.mouse.move(5, 5);
  await still(page, "sign-off-waiting-design");
});

test("someone outside the audience is told, and offered no decision", async ({ page }) => {
  const state = await open(page);
  state.approvals = [approval({ mayDecide: false })];
  await page.reload();
  await expect(
    page.getByText(
      "This decision is for the people on this task. Ask one of them.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Review the/ })).toHaveCount(
    0,
  );
  const status = page.locator('[data-ui-region="task-status"]');
  await expect(status).toHaveText("Waiting for the people on this task");
  await expect(status).toHaveAttribute("data-status", "waitingOnOthers");
  await expect(status).toHaveAttribute("data-tone", "quiet");
  await page.mouse.move(5, 5);
  await still(page, "step-approval-outside-audience");
});

test("a re-read of what you were asked that times out shows no error", async ({ page }) => {
  await page.clock.install();
  await open(page);
  await review(page);
  let timeouts = 0;
  await page.route(`**/v1/runs/${runId}/requests/mine*`, (r) => {
    timeouts += 1;
    return r.fulfill({
      status: 504,
      contentType: "application/problem+json",
      json: problem(504, "DEPENDENCY_TIMEOUT"),
    });
  });
  await expect.poll(async () => {
    await page.clock.runFor(16_000);
    await page.evaluate(() => {
      globalThis.dispatchEvent(new Event("offline"));
      globalThis.dispatchEvent(new Event("online"));
    });
    return timeouts;
  }).toBeGreaterThan(0);
  await page.clock.runFor(1_000);
  await expect(pane(page).first()).toBeVisible();
  await expect(page.getByText("What you were asked did not load.")).toHaveCount(
    0,
  );
});

test("a run with no open step approval shows no review", async ({ page }) => {
  const state = await open(page);
  state.approvals = [];
  await page.reload();
  await expect(page.getByRole("heading", { name: "Add invoice export" }))
    .toBeVisible();
  await expect(page.getByRole("button", { name: /^Review the/ })).toHaveCount(
    0,
  );
});

test("the pane is titled by its step and leads with the workflow's question", async ({ page }) => {
  await open(page, { outputs: true });
  await review(page);
  await expect(page.getByText("What you were asked did not load.")).toHaveCount(
    0,
  );
  await still(page, "step-approval-pane");
  const region = page.locator('[data-ui-region="step-approval"]');
  await expect(region).toContainText(
    "Approve the design before Bakery builds.",
  );
  await expect(region).toContainText("the request expires");
  await expect(region).not.toContainText("Step ");
  await expect(region).not.toContainText("7 days");
  await expect(region.getByRole("link", { name: "See what this run wrote" }))
    .toBeVisible();
  for (const name of ["Reject", "Request changes", "Approve"]) {
    await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  }
});

test("the link to what the run wrote takes you to the run outputs (#446)", async ({ page }) => {
  await open(page, { outputs: true });
  await review(page);
  await page.getByRole("link", { name: "See what this run wrote" }).click();
  const outputs = page.locator(
    '[data-ui-region="tool-panel"][data-tool="artifacts"]',
  );
  await expect(outputs).toBeVisible();
  await expect(outputs).toContainText("Export plan");
});

test("a viewer with no run output on the page gets no link to it (#446)", async ({ page }) => {
  await open(page);
  await review(page);
  await expect(pane(page).first()).toContainText(
    "Approve the design before Bakery builds.",
  );
  await expect(page.locator("#task-run-artifacts")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "See what this run wrote" }))
    .toHaveCount(0);
});

test("the pane shows no document, however the run's artifacts look", async ({ page }) => {
  await open(page);
  await review(page);
  await expect(page.locator('[data-ui-region="step-approval"]')).not
    .toContainText("Reading the document");
  await expect(page.getByLabel("The signoff document")).toHaveCount(0);
});

test("Close is an icon button in the header, not a footer button", async ({ page }) => {
  await open(page);
  await review(page);
  const close = page.getByRole("button", { name: "Close", exact: true });
  await expect(close).toHaveCount(1);
  const edge = async (box: Locator) => {
    const held = (await box.boundingBox())!;
    return held.x + held.width;
  };
  const holder = page.locator(
    '[data-ui-region="step-approval-inline"]',
  ).filter({ has: close }).last();
  expect(await edge(holder) - await edge(close)).toBeLessThanOrEqual(32);
  expect((await close.boundingBox())!.width).toBeLessThanOrEqual(48);
  const heading = (await holder.getByRole("heading", { name: "Signoff" })
    .boundingBox())!;
  const asked = (await holder.getByText(/^Asked /).boundingBox())!;
  expect(asked.y - (heading.y + heading.height)).toBeLessThanOrEqual(32);
  await close.click();
  await expect(pane(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Review the signoff" }))
    .toBeVisible();
});

test("Approve decides at once, closes the pane, announces it and says nothing is recorded", async ({ page }) => {
  const state = await open(page);
  decideAs(state, "approve");
  await review(page);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(pane(page)).toHaveCount(0);
  await expect(page.locator('[data-ui-region="step-approval-announcement"]'))
    .toHaveText("Approved. The run goes on.");
  await expect(page.getByText(DECIDED)).toHaveCount(0);
  await expect(page.locator("#task-run-heading")).toBeFocused();
  expect(state.decisions).toHaveLength(1);
  expect(state.decisions[0].body).toEqual({
    decision: "approve",
    expectedVersion: 1,
  });
  expect(state.decisions[0].key).toBeTruthy();
});

test("after Approve the run card follows the run to Completed without a reload", async ({ page }) => {
  const state = await open(page);
  decideAs(state, "approve");
  await review(page);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(pane(page)).toHaveCount(0);
  const card = page.locator('[data-run-dock="status"]');
  await expect(card.getByText("Running", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Run actions" }))
    .toBeVisible();
  state.runStatus = "completed";
  state.stepStatus = "completed";
  state.push();
  await expect(card.getByText("Completed", { exact: true })).toBeVisible();
  await expect(card.getByText("Running", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Run actions" }))
    .toHaveCount(0);
  await expect(page.getByText("Waiting", { exact: true })).toHaveCount(0);
});

test("Request changes confirms, needs a note, and shows the run's outcome", async ({ page }) => {
  const state = await open(page);
  decideAs(state, "request_changes");
  await review(page);
  await page.getByRole("button", { name: "Request changes" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Ask for changes to signoff?");
  await expect(dialog).toContainText(
    "This ends the run. Your note is recorded on the task for whoever starts the next run.",
  );
  await dialog.getByRole("button", { name: "Ask for changes" }).click();
  await expect(dialog.getByText("Say what should change.")).toBeVisible();
  expect(state.decisions).toHaveLength(0);
  await dialog.getByLabel("What should change?").fill("Cover refunds too.");
  await dialog.getByRole("button", { name: "Ask for changes" }).click();
  await expect(pane(page)).toHaveCount(0);
  expect(state.decisions[0].body).toEqual({
    decision: "request_changes",
    comment: "Cover refunds too.",
    expectedVersion: 1,
  });
  await expect(page.locator('[data-ui-region="step-approval-announcement"]'))
    .toHaveText("Changes asked for. The run has ended.");
  await expect(page.locator('[data-ui-region="task-status"]'))
    .toHaveText("Changes requested");
  await expect(page.getByText("Changes requested", { exact: true }))
    .toHaveCount(2);
  await expect(page.getByText("asked for changes: “Cover refunds too.”"))
    .toBeVisible();
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toBeVisible();
  await expect(
    page.locator('[data-placement="line"]').filter({ hasText: "Ana Ruiz" }),
  ).toBeVisible();
  await expect(page.getByText("Canceled", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("status", { name: "Run updates" })).not
    .toContainText("Canceled");
  await expect(page.getByRole("button", { name: "Run actions" })).toHaveCount(
    0,
  );
});

test("Reject confirms, its reason is optional, and the run reads Rejected", async ({ page }) => {
  const state = await open(page);
  decideAs(state, "reject");
  await review(page);
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Reject signoff?");
  await expect(dialog).toContainText(
    "This ends the run, and nothing more is built from it. Your decision is recorded on the task.",
  );
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.decisions).toHaveLength(0);
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", {
    name: "Reject",
    exact: true,
  }).click();
  await expect(pane(page)).toHaveCount(0);
  expect(state.decisions[0].body).toEqual({
    decision: "reject",
    expectedVersion: 1,
  });
  await expect(page.locator('[data-ui-region="task-status"]'))
    .toHaveText("Rejected");
  await expect(page.getByText("Rejected", { exact: true })).toHaveCount(2);
  await expect(page.getByText(/rejected signoff\./)).toBeVisible();
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toBeVisible();
  await expect(page.getByText("Canceled", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("status", { name: "Run updates" })).not
    .toContainText("Canceled");
  await expect(page.getByRole("button", { name: "Run actions" })).toHaveCount(
    0,
  );
});

test("a sign-off nobody answered reads Stopped, says why and offers a new run (#429)", async ({ page }) => {
  await open(page, {
    teamRows: () => [
      stepRow(doneStepId, "plan", "completed"),
      {
        ...stepRow(waitingStepId, "plan_signoff.approve", "failed"),
        error: {
          code: "APPROVAL_EXPIRED",
          message: "The approval window closed with no decision.",
        },
      },
    ],
    prepare: async (page, state) => {
      state.runStatus = "failed";
      state.approvals = [approval({ status: "expired", mayDecide: false })];
      await page.route(
        `**/v1/tasks/${id}`,
        (r) =>
          r.fulfill({ json: { ...task, status: "failed", stopped: true } }),
      );
      await page.route(
        `**/v1/runs/${runId}`,
        (r) => r.fulfill({ json: { ...run, status: "failed", stage: "plan" } }),
      );
    },
  });
  await expect(
    page.getByText(
      "Nobody signed off on the plan in time, so the run stopped.",
    ),
  ).toBeVisible();
  await expect(page.getByText("The approval window closed with no decision."))
    .toHaveCount(0);
  await expect(
    page.getByRole("list", { name: "Run steps" }).getByText(
      "Approve the plan",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.locator('[data-ui-region="task-status"]')).toHaveText(
    "Plan · Stopped",
  );
  await expect(page.getByRole("status", { name: "Run updates" }))
    .toContainText("Current run: Stopped");
  const heading = page.locator('[data-run-dock="status"]');
  await expect(heading.getByText("Stopped", { exact: true })).toBeVisible();
  await expect(heading.getByText("Failed", { exact: true })).toHaveCount(0);
  const startNew = page.getByRole("button", { name: "Start a new run" });
  await expect(startNew).toBeVisible();
  await startNew.scrollIntoViewIfNeeded();
  await still(page, "sign-off-nobody-answered");
});

test("a run canceled by hand at its sign-off asks nothing more (#429)", async ({ page }) => {
  await open(page, {
    teamRows: () => [
      stepRow(doneStepId, "plan", "completed"),
      stepRow(waitingStepId, "plan_signoff.approve", "canceled"),
    ],
    prepare: async (page, state) => {
      state.runStatus = "canceled";
      state.approvals = [approval({ status: "withdrawn", mayDecide: false })];
      await page.route(
        `**/v1/tasks/${id}`,
        (r) => r.fulfill({ json: { ...task, status: "canceled" } }),
      );
      await page.route(
        `**/v1/runs/${runId}`,
        (r) =>
          r.fulfill({
            json: {
              ...run,
              status: "canceled",
              stage: "plan",
              finishedAt: "2026-01-01T00:01:00.000Z",
            },
          }),
      );
    },
  });
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toBeVisible();
  await expect(page.locator('[data-ui-region="task-status"]')).toHaveText(
    "Plan · Canceled",
  );
  await expect(page.getByText("Waiting for you")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^(Review|Approve)\b/ }).and(
      page.locator(':not([data-slot="collapsible-trigger"])'),
    ),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Start a new run" })
    .scrollIntoViewIfNeeded();
  await still(page, "sign-off-canceled-by-hand");
});

test("a reason typed for Reject is sent", async ({ page }) => {
  const state = await open(page);
  decideAs(state, "reject");
  await review(page);
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByLabel("Why?").fill("Wrong scope.");
  await dialog.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(pane(page)).toHaveCount(0);
  expect(state.decisions[0].body).toEqual({
    decision: "reject",
    comment: "Wrong scope.",
    expectedVersion: 1,
  });
});

for (
  const [decision, sentence] of [
    ["approve", /already approved this/],
    ["request_changes", /already asked for changes/],
    ["reject", /already rejected this/],
  ] as const
) {
  test(`a 409 after someone decided names them: ${decision}`, async ({ page }) => {
    const state = await open(page);
    state.reply = async (route) => {
      state.approvals = [answered(decision)];
      await route.fulfill({
        status: 409,
        contentType: "application/problem+json",
        json: problem(409, "STATE_CONFLICT", "approval_decided"),
      });
    };
    await review(page);
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    const region = page.locator('[data-ui-region="step-approval"]');
    await expect(region).toContainText("Ana Ruiz");
    await expect(region).toContainText(sentence);
  });
}

test("a 409 after a decision by someone unnamed says what was decided", async ({ page }) => {
  const state = await open(page);
  state.reply = async (route) => {
    state.approvals = [{ ...answered("request_changes"), decidedBy: uuid(77) }];
    await route.fulfill({
      status: 409,
      contentType: "application/problem+json",
      json: problem(409, "STATE_CONFLICT", "approval_decided"),
    });
  };
  await review(page);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(
    page.getByText("Someone already decided this: Changes requested."),
  ).toBeVisible();
});

const REFUSALS: [string, number, string | undefined, string][] = [
  [
    "approval_superseded",
    409,
    "approval_superseded",
    "There is a newer version. It is shown now.",
  ],
  [
    "approval_stale",
    409,
    "approval_stale",
    "There is a newer version. It is shown now.",
  ],
  [
    "approval_revoked",
    409,
    "approval_revoked",
    "This request was withdrawn. Nothing waits for a decision.",
  ],
  [
    "approval_unavailable",
    409,
    "approval_unavailable",
    "This request closed while you were deciding. The current state is shown.",
  ],
  [
    "outside the audience",
    404,
    undefined,
    "This decision is for the people on this task. Ask one of them.",
  ],
  ["forbidden", 403, undefined, "You are not allowed to decide on this."],
  [
    "a target file no longer open",
    403,
    "target_hidden",
    "Your decision wasn't recorded: you can no longer open the file this task changes. Ask for access to it, then decide again.",
  ],
  [
    "a target file deleted for good",
    403,
    "target_deleted",
    "Your decision wasn't recorded: the file this task changes was deleted, so only an administrator can decide. Ask one to decide, or cancel the run.",
  ],
  [
    "another failure",
    422,
    undefined,
    "Your decision was not recorded. Try again.",
  ],
];

for (const [name, status, reason, sentence] of REFUSALS) {
  test(`a refusal says one thing: ${name}`, async ({ page }) => {
    const state = await open(page);
    state.reply = (route) =>
      route.fulfill({
        status,
        contentType: "application/problem+json",
        json: problem(
          status,
          status === 409
            ? "STATE_CONFLICT"
            : status === 403
            ? "AUTH_FORBIDDEN"
            : "REFUSED",
          reason,
        ),
      });
    await review(page);
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText(sentence)).toBeVisible();
    if (reason === "target_hidden") await still(page, "decision-file-not-open");
    if (reason === "target_deleted") await still(page, "decision-file-deleted");
  });
}

test("a lost answer keeps the decision and Retry sends it with the same key", async ({ page }) => {
  const state = await open(page);
  let first = true;
  state.reply = async (route) => {
    if (first) {
      first = false;
      return await route.fulfill({
        status: 503,
        contentType: "application/problem+json",
        json: { ...problem(503, "UNAVAILABLE"), retryable: true },
      });
    }
    decideAs(state, "approve");
    await state.reply!(route);
  };
  await review(page);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText(/may not have been recorded/)).toBeVisible();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(pane(page)).toHaveCount(0);
  expect(state.decisions).toHaveLength(2);
  expect(state.decisions[1].key).toBe(state.decisions[0].key);
});

test("the pane has no accessibility violations", async ({ page }) => {
  await open(page);
  await review(page);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test("the review as a phone shows it inline, Approve there, then the run line", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await open(page, { path: `/tasks/${id}` });
  decideAs(state, "approve");
  await review(page);
  await expect(page.locator('[data-ui-region="step-approval-inline"]'))
    .toBeVisible();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.locator('[data-ui-region="step-approval-inline"]'))
    .toHaveCount(0);
  await expect(page.locator('[data-ui-region="step-approval-announcement"]'))
    .toHaveText("Approved. The run goes on.");
  expect(state.decisions).toHaveLength(1);
});

const seatRoute = (over: Record<string, unknown> = {}) => ({
  seat: "reviewer",
  seatTitle: "Reviewer",
  deciding: false,
  fromSeat: "writer",
  fromSeatTitle: "Writer",
  fromSummary: "The draft covers export and the error states.",
  fromStepKey: "team@1.writer",
  targets: [
    { name: "done", title: "Done", exit: true },
    { name: "writer", title: "Writer", exit: false },
  ],
  handoff: null,
  deciders: [],
  fromDocuments: [],
  ...over,
});

test("a person seat shows what came in and hands the work to a seat", async ({ page }) => {
  const state = await open(page, { route: seatRoute() });
  decideAs(state, "approve");
  await review(page, "Take your turn");
  await expect(page.getByText("Your turn as Reviewer").first()).toBeVisible();
  await expect(page.getByText("From Writer")).toBeVisible();
  await expect(
    page.getByText("The draft covers export and the error states."),
  ).toBeVisible();
  const choices = page.getByRole("radiogroup", { name: "Send the work to" })
    .getByRole("radio");
  await expect(choices).toHaveCount(2);
  await expect(choices.nth(0)).not.toBeChecked();
  await expect(page.getByText("Request changes and Reject end the run."))
    .toBeVisible();
  await page.getByRole("button", { name: "Hand over" }).click();
  await expect(page.getByText("Choose where the work goes next."))
    .toBeVisible();
  await expect(page.getByText("Write what you're handing over."))
    .toBeVisible();
  expect(state.decisions).toHaveLength(0);
  await page.getByRole("radio", { name: "Writer" }).check();
  await page.getByLabel("What you're handing over").fill("Tighten the intro.");
  await expect(page.getByText("Writer reads this first.")).toBeVisible();
  await still(page, "step-approval-person-seat");
  await page.getByRole("button", { name: "Hand over" }).click();
  await expect(pane(page)).toHaveCount(0);
  expect(state.decisions[0].body).toEqual({
    decision: "approve",
    expectedVersion: 1,
    handoff: { to: "writer", summary: "Tighten the intro." },
  });
  await expect(page.locator('[data-ui-region="step-approval-announcement"]'))
    .toHaveText("Handed over to Writer.");
});

test("on the deciding visit a person seat offers only the exits", async ({ page }) => {
  const state = await open(page, { route: seatRoute({ deciding: true }) });
  decideAs(state, "approve");
  await review(page, "Take your turn");
  await expect(
    page.getByText(
      "The team reached its handoff limit, so you decide how the run ends.",
    ),
  ).toBeVisible();
  await expect(pane(page).getByRole("radio")).toHaveCount(1);
  await page.getByRole("radio", { name: "End the run: Done" }).check();
  await expect(page.getByText("Saved with the run's result.")).toBeVisible();
  await page.getByLabel("What you're handing over").fill("Ship it.");
  await page.getByRole("button", { name: "End the run" }).click();
  await expect(pane(page)).toHaveCount(0);
  expect(state.decisions[0].body).toEqual({
    decision: "approve",
    expectedVersion: 1,
    handoff: { to: "done", summary: "Ship it." },
  });
  await expect(page.locator('[data-ui-region="step-approval-announcement"]'))
    .toHaveText("The run ended.");
});

const stuckTurn = (
  stepId: string,
  pass: number,
  stepKey: string,
  status: string,
  route: Record<string, unknown>,
) => ({
  ...stepRow(stepId, stepKey, status),
  createdAt: `2026-01-01T00:00:0${pass + 1}.000Z`,
  error: status === "failed"
    ? { code: "FREEFORM_HANDOFF_MISSING", message: "Stopped." }
    : null,
  passes: [{ loop: "route", pass, max: 7, ...route }],
});

const rowsAfterWriterGotStuck = (waitingStatus: string) => [
  stuckTurn(uuid(40), 1, "team@1.writer", "failed", { ifStuck: "extra_turn" }),
  stuckTurn(doneStepId, 2, "team@2.writer", "failed", {
    extraTurn: true,
    ifStuck: "escalate",
    escalation: "reviewer",
  }),
  stuckTurn(waitingStepId, 3, "team@3.reviewer", waitingStatus, {
    deciding: true,
    stuckSeat: "writer",
  }),
];

test("after a seat got stuck, the person seat is told which one and offers only the exits", async ({ page }) => {
  await open(page, {
    teamRows: rowsAfterWriterGotStuck,
    route: seatRoute({
      deciding: true,
      fromSeatStuck: true,
      fromSummary: null,
      fromStepKey: "team@2.writer",
      fromDocuments: [{
        artifactId: "018f0000-0000-7000-8000-0000000000d1",
        versionId: "018f0000-0000-7000-8000-0000000000d2",
        name: "invoice-export-notes.md",
      }],
    }),
  });
  await expect(page.getByText(/^Reviewer · decides: waiting for you$/))
    .toBeVisible();
  await expect(page.getByText("Stopped again, so Reviewer decides"))
    .toBeVisible();
  await review(page, "Take your turn");
  await expect(page.getByText("Your turn as Reviewer").first()).toBeVisible();
  await expect(
    page.getByText("Writer got stuck twice, so you decide how the run ends."),
  ).toBeVisible();
  await expect(page.getByText("From Writer")).toBeVisible();
  await expect(
    pane(page).getByRole("link", { name: "invoice-export-notes.md" }),
  ).toBeVisible();
  await expect(page.getByText(/handoff limit/)).toHaveCount(0);
  await expect(pane(page).getByRole("radio")).toHaveCount(1);
  await expect(pane(page).getByRole("radio")).toBeEnabled();
  await expect(page.getByText(/handed over is hidden/)).toHaveCount(0);
  await still(page, "step-approval-person-seat-stuck");
});

test("the run line names the person seat's turn and opens it", async ({ page }) => {
  await open(page, { route: seatRoute(), teamSteps: true });
  await expect(page.getByText(/^Reviewer.*: waiting for you$/)).toBeVisible();
  await page.getByRole("button", { name: "Take your turn" }).click();
  await expect(page.getByText("Your turn as Reviewer").first()).toBeVisible();
});

test("someone else's person seat reads as waiting for a person", async ({ page }) => {
  await open(page, { route: seatRoute(), teamSteps: true, mayDecide: false });
  const runLine = page.locator('[data-placement="line"]').filter({
    hasText: "waiting for",
  });
  await expect(runLine).toHaveText(
    /^Reviewer.*: waiting for a person on this task$/,
  );
  await expect(page.getByRole("button", { name: "Take your turn" }))
    .toHaveCount(0);
  const status = page.locator('[data-ui-region="task-status"]');
  await expect.poll(async () =>
    (await status.textContent()) === (await runLine.textContent())
  ).toBe(true);
  await expect(status).toHaveAttribute("data-status", "waitingOnOthers");
});

test("the header and the run line name the same person a seat waits for", async ({ page }) => {
  await open(page, {
    route: seatRoute({
      deciders: [{ principalId: uuid(70), displayName: "Dana Reyes" }],
    }),
    teamSteps: true,
    mayDecide: false,
  });
  const runLine = page.locator('[data-placement="line"]').filter({
    hasText: "waiting for",
  });
  await expect(runLine).toHaveText(/^Reviewer.*: waiting for Dana Reyes$/);
  const status = page.locator('[data-ui-region="task-status"]');
  await expect.poll(async () =>
    (await status.textContent()) === (await runLine.textContent())
  ).toBe(true);
  await expect(status).toHaveAttribute("data-status", "waitingOnOthers");
  await expect(status).toHaveAttribute("data-tone", "quiet");
  await expect(page.getByRole("button", { name: "Take your turn" }))
    .toHaveCount(0);
  await page.mouse.move(5, 5);
  await still(page, "step-approval-waiting-on-others");
});

test("someone else's person seat names who it is waiting for, without reading the approval", async ({ page }) => {
  const state = await open(page, {
    unreadable: true,
    waitingFor: [{ principalId: uuid(70), displayName: "Dana Reyes" }],
  });
  await page.route(
    new RegExp(`/v1/runs/${runId}/requests(\\?.*)?$`),
    (r) =>
      r.fulfill({
        json: {
          requests: [{
            id: uuid(401),
            runId,
            stepKey: "team@2.reviewer",
            intent: "approve",
            recipient: { principalId: uuid(70), displayName: "Dana Reyes" },
            askedBy: { principalId: uuid(2), displayName: "Sam Rivera" },
            askedByKind: "person",
            note: null,
            neededBy: null,
            status: "open",
            expiresAt: "2027-01-01T00:00:00.000Z",
            ownerFallback: false,
            fallbackForName: null,
            createdAt: "2026-01-01T00:01:00.000Z",
            updatedAt: "2026-01-01T00:01:00.000Z",
            version: 1,
            questionId: null,
            audience: null,
            artifactVersionId: null,
            nextAsk: null,
            passedOn: false,
            passes: [{ loop: "route", pass: 2, max: 5 }],
          }],
        },
      }),
  );
  await page.reload();
  await expect(page.getByText(/^Reviewer.*: waiting for Dana Reyes$/))
    .toBeVisible();
  await expect(page.locator('[data-ui-region="waiting-for"]'))
    .toContainText("Expires");
  await expect(page.getByText("Waiting for Dana Reyes.")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Take your turn" }))
    .toHaveCount(0);
  expect(state.approvals).toHaveLength(0);
});

test("a person seat with more than five places to send the work uses a list", async ({ page }) => {
  const seats = ["writer", "editor", "designer", "legal", "support"];
  const state = await open(page, {
    route: seatRoute({
      targets: [
        ...seats.map((name) => ({
          name,
          title: name[0]!.toUpperCase() + name.slice(1),
          exit: false,
        })),
        { name: "done", title: "Done", exit: true },
      ],
    }),
  });
  decideAs(state, "approve");
  await review(page, "Take your turn");
  await expect(pane(page).getByRole("radio")).toHaveCount(0);
  const list = pane(page).getByLabel("Send the work to");
  await expect(list.locator("option")).toHaveCount(7);
  await list.selectOption("legal");
  await expect(page.getByText("Legal reads this first.")).toBeVisible();
  await page.getByLabel("What you're handing over").fill("Check the terms.");
  await page.getByRole("button", { name: "Hand over" }).click();
  await expect(pane(page)).toHaveCount(0);
  expect(state.decisions[0].body).toEqual({
    decision: "approve",
    expectedVersion: 1,
    handoff: { to: "legal", summary: "Check the terms." },
  });
  await expect(page.locator('[data-ui-region="step-approval-announcement"]'))
    .toHaveText("Handed over to Legal.");
});

test("on the first visit a person seat shows the task description", async ({ page }) => {
  await open(page, {
    route: seatRoute({
      fromSeat: null,
      fromSeatTitle: null,
      fromSummary: null,
      fromStepKey: null,
    }),
  });
  await review(page, "Take your turn");
  await expect(page.getByText("From the task")).toBeVisible();
  await expect(pane(page).getByText("Persisted description")).toBeVisible();
});

test("a person seat shows the seat's instructions and opens long ones on request", async ({ page }) => {
  const long = Array.from(
    { length: 9 },
    (_, line) => `Step ${line + 1}: check the export.`,
  ).join("\n");
  const state = await open(page, { route: seatRoute() });
  state.approvals[0] = { ...state.approvals[0]!, prompt: long };
  await review(page, "Take your turn");
  const instructions = pane(page).locator(
    '[data-ui-region="seat-instructions"]',
  );
  await expect(instructions.getByText("Your instructions")).toBeVisible();
  const text = instructions.getByText("Step 1: check the export.", {
    exact: false,
  });
  const shownLines = () =>
    text.evaluate((element) =>
      Math.round(
        element.getBoundingClientRect().height /
          parseFloat(getComputedStyle(element).lineHeight),
      )
    );
  await expect(text).toHaveAttribute("data-lines", "6");
  expect(await shownLines()).toBe(6);
  const toggle = instructions.getByRole("button", { name: "Show all" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(instructions.getByRole("button", { name: "Show less" }))
    .toHaveAttribute("aria-expanded", "true");
  await expect(instructions.locator("[data-lines]")).toHaveCount(0);
  expect(await shownLines()).toBe(9);
});

test("a short instruction shows in full with no toggle", async ({ page }) => {
  await open(page, { route: seatRoute() });
  await review(page, "Take your turn");
  const instructions = pane(page).locator(
    '[data-ui-region="seat-instructions"]',
  );
  await expect(
    instructions.getByText("Approve the design before Bakery builds."),
  ).toBeVisible();
  await expect(instructions.getByRole("button")).toHaveCount(0);
});

test("a person seat links each document the previous seat saved", async ({ page }) => {
  await open(page, {
    route: seatRoute({
      fromDocuments: [
        { artifactId: uuid(80), versionId: uuid(81), name: "Export plan" },
        { artifactId: uuid(82), versionId: uuid(83), name: "Error states" },
      ],
    }),
  });
  await review(page, "Take your turn");
  await expect(pane(page).getByRole("link", { name: "Export plan" }))
    .toHaveAttribute(
      "href",
      `/tasks/${id}/artifacts/${uuid(80)}?version=${uuid(81)}`,
    );
  await expect(pane(page).getByRole("link", { name: "Error states" }))
    .toHaveAttribute(
      "href",
      `/tasks/${id}/artifacts/${uuid(82)}?version=${uuid(83)}`,
    );
  await expect(page.getByRole("link", { name: "See what Writer wrote" }))
    .toHaveCount(0);
});

test("a person seat links to what the previous seat wrote on that visit", async ({ page }) => {
  await open(page, { route: seatRoute(), teamSteps: true });
  await review(page, "Take your turn");
  await expect(page.getByRole("link", { name: "See what Writer wrote" }))
    .toHaveAttribute("href", `/tasks/${id}?at=step:${doneStepId}`);
});

for (
  const [name, fileState, sentence, frame] of [
    [
      "closed to the person",
      "hidden",
      "What Writer handed over is hidden: you can no longer open the file this task changes. Ask for access to it.",
      "step-approval-handover-hidden",
    ],
    [
      "deleted for good",
      "removed",
      "What Writer handed over is hidden: the file this task changes was deleted. Ask an administrator to decide, or cancel the run.",
      "step-approval-handover-deleted",
    ],
  ] as const
) {
  test(`a person seat says the handover is hidden once the task's file is ${name}`, async ({ page }) => {
    await open(page, {
      route: seatRoute({ fromSummary: null, fromStepKey: null }),
      teamSteps: true,
      target: (route) =>
        route.fulfill({
          json: target({
            fileName: null,
            fileState,
            baseRevision: null,
            currentVersionId: null,
            currentRevision: null,
            state: "awaiting_result",
            resultVersionId: null,
            maySave: false,
          }),
        }),
    });
    await review(page, "Take your turn");
    await expect(pane(page).getByText("From Writer")).toBeVisible();
    await expect(pane(page).getByText(sentence)).toBeVisible();
    await expect(page.getByRole("link", { name: "See what Writer wrote" }))
      .toHaveCount(0);
    await expect(page.getByRole("link", { name: "See what this run wrote" }))
      .toHaveCount(0);
    await expect(pane(page).getByRole("radio").first()).toBeDisabled();
    const box = pane(page).locator('textarea[name="handover-summary"]');
    await expect(box).toBeDisabled();
    await expect(box).toHaveCSS("opacity", "0.5");
    await expect(box).toHaveCSS("cursor", "not-allowed");
    for (const name of ["Hand over", "Request changes", "Reject"]) {
      await expect(page.getByRole("button", { name, exact: true }))
        .toBeDisabled();
    }
    await still(page, frame);
  });
}

const targetFileId = uuid(60);
const baseVersionId = uuid(61);
const currentVersionId = uuid(62);
const resultVersionId = uuid(63);
const savedVersionId = uuid(64);
const newerVersionId = uuid(65);
const publishStepRowId = uuid(66);

const target = (over: Record<string, unknown> = {}) => ({
  fileId: targetFileId,
  fileName: "report.md",
  fileState: "present",
  baseVersionId,
  baseRevision: 1,
  currentVersionId,
  currentRevision: 3,
  state: "needs_choice",
  resultVersionId,
  savedFileId: null,
  savedFileName: null,
  savedVersionId: null,
  savedRevision: null,
  maySave: true,
  ...over,
});
const savedTarget = target({
  state: "saved",
  currentVersionId: savedVersionId,
  currentRevision: 4,
  savedFileId: targetFileId,
  savedFileName: "report.md",
  savedVersionId,
  savedRevision: 4,
});

type Saves = {
  reread: () => void;
  target: ReturnType<typeof target>;
  sent: { key: string | undefined; body: unknown }[];
  reply: (route: Route) => Promise<void>;
};

async function openChoice(
  page: Page,
  over: Record<string, unknown> = {},
): Promise<Saves> {
  const saves: Saves = {
    reread: () => {},
    target: target(over),
    sent: [],
    reply: async (route) => {
      saves.target = savedTarget;
      await route.fulfill({ json: saves.target });
    },
  };
  const opened = await open(page, {
    outputs: true,
    prepare: async (page, state) => {
      state.approvals = [];
      state.runStatus = "completed";
      await page.route(`**/v1/runs/${runId}/steps*`, (r) =>
        r.fulfill({
          json: list([
            stepRow(doneStepId, "design", "completed"),
            {
              ...stepRow(publishStepRowId, "publish", "completed"),
              output: { artifact: { versionId: resultVersionId } },
            },
          ]),
        }));
      await page.route(
        (url) => url.pathname.startsWith(`/v1/tasks/${id}/target`),
        async (route) => {
          const request = route.request();
          if (request.method() === "GET") {
            return await route.fulfill({ json: saves.target });
          }
          saves.sent.push({
            key: request.headers()["idempotency-key"],
            body: request.postDataJSON(),
          });
          await saves.reply(route);
        },
      );
    },
  });
  saves.reread = () => opened.push();
  return saves;
}

const result = (page: Page) => page.locator('[data-ui-region="target-result"]');
const choice = (page: Page, name: string) =>
  result(page).getByRole("button", { name, exact: true });
const WAITING_ROW = "Waiting for you to choose where to save";
const UNSAVED_ROW = "Result not saved";
const MOVED =
  "report.md changed since this task started. This result was made from version 1; the latest is version 3.";

test("an approved run whose file moved asks where to save, then names the saved version (#446)", async ({ page }) => {
  const saves = await openChoice(page);
  await expect(page.getByRole("region", { name: "Save the result" }))
    .toBeVisible();
  await expect(result(page)).toContainText(
    "Approved. Choose where to save the result.",
  );
  await expect(result(page).getByRole("status")).toHaveText(MOVED);
  await expect(page.getByText(WAITING_ROW)).toBeVisible();
  await expect(choice(page, "Save as a new file")).toBeEnabled();
  await expect(choice(page, "Start again from version 3")).toBeEnabled();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.mouse.move(5, 5);
  await still(page, "task-target-save-choose");
  await choice(page, "Save as version 4 anyway").click();
  const outcome = page.locator('[data-ui-region="target-outcome"]');
  await expect(outcome).toBeFocused();
  const saved = outcome.getByRole("link", {
    name: "Saved as version 4 of report.md.",
  });
  await expect(saved).toHaveAttribute(
    "href",
    new RegExp(`/files/versions/${savedVersionId}$`),
  );
  await expect(page.getByText(WAITING_ROW)).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Save the result" }))
    .toHaveCount(0);
  expect(saves.sent.map((sent) => sent.body)).toEqual([
    { saveAs: "next_version_anyway", currentVersionId },
  ]);
  await still(page, "task-target-saved");
});

test("a save refused because the file moved again keeps the choices with the new number (#446)", async ({ page }) => {
  const saves = await openChoice(page);
  saves.reply = async (route) => {
    saves.target = target({
      currentVersionId: newerVersionId,
      currentRevision: 4,
    });
    await route.fulfill({
      status: 409,
      contentType: "application/problem+json",
      json: problem(409, "STATE_CONFLICT", "target_version_moved"),
    });
  };
  await choice(page, "Save as version 4 anyway").click();
  await expect(result(page).getByRole("status")).toHaveText(
    "report.md changed again. The latest is version 4.",
  );
  await expect(result(page).getByRole("status")).toBeFocused();
  await expect(choice(page, "Save as version 5 anyway")).toBeEnabled();
  await expect(choice(page, "Start again from version 4")).toBeEnabled();
  await page.mouse.move(5, 5);
  await still(page, "task-target-save-moved-again");
});

test("a lost save holds the choices and Try again sends the same request (#446)", async ({ page }) => {
  const saves = await openChoice(page);
  const answer = saves.reply;
  saves.reply = (route) => route.abort("failed");
  await choice(page, "Save as a new file").click();
  await expect(result(page).getByRole("status")).toContainText(
    "Bakery couldn't confirm the save. Try again.",
  );
  await expect(result(page).getByRole("status")).toBeFocused();
  await expect(choice(page, "Save as a new file")).toBeDisabled();
  await expect(choice(page, "Save as version 4 anyway")).toBeDisabled();
  await still(page, "task-target-save-unknown");
  const lost = saves.sent.length;
  saves.reply = answer;
  await choice(page, "Try again").click();
  await expect(page.getByRole("link", { name: /^Saved as/ })).toBeVisible();
  expect(saves.sent).toHaveLength(lost + 1);
  expect(new Set(saves.sent.map((sent) => sent.key)).size).toBe(1);
  expect(saves.sent.at(-1)?.body).toEqual({
    saveAs: "new_file",
    currentVersionId,
  });
});

test("a lost save that landed moves focus to the saved line and announces it (#446)", async ({ page }) => {
  const saves = await openChoice(page);
  saves.reply = (route) => route.abort("failed");
  await choice(page, "Save as version 4 anyway").click();
  await expect(result(page).getByRole("status")).toBeFocused();
  saves.target = savedTarget;
  saves.reread();
  const line = page.locator('[data-ui-region="target-outcome"]');
  await expect(line).toHaveText(
    "Saved as version 4 of report.md. (opens in a new tab)",
  );
  await expect(line).toBeFocused();
  await expect(line).toHaveAttribute("role", "status");
  await expect(line).toHaveAttribute("aria-live", "polite");
  await still(page, "task-target-save-landed");
});

const composer = (page: Page) =>
  page.getByRole("textbox", { name: "Message this task" });

const framesToSettle = (page: Page) =>
  page.evaluate(async () => {
    for (let frame = 0; frame < 6; frame += 1) {
      await new Promise((done) => requestAnimationFrame(done));
    }
  });

async function keepsTyping(page: Page, answerArrives: () => Promise<void>) {
  await composer(page).click();
  await page.keyboard.type("half a ");
  await answerArrives();
  await framesToSettle(page);
  await expect(composer(page)).toBeFocused();
  await page.keyboard.type("thought");
  await expect(composer(page)).toHaveValue("half a thought");
}

test("a lost save found while the person types leaves focus in the message box (#446)", async ({ page }) => {
  const saves = await openChoice(page);
  saves.reply = (route) => route.abort("failed");
  await choice(page, "Save as version 4 anyway").click();
  await expect(result(page).getByRole("status")).toBeFocused();
  const line = page.locator('[data-ui-region="target-outcome"]');
  await keepsTyping(page, async () => {
    saves.target = savedTarget;
    saves.reread();
    await expect(line).toHaveText(
      "Saved as version 4 of report.md. (opens in a new tab)",
    );
  });
  await expect(line).toHaveAttribute("aria-live", "polite");
});

test("a slow save answered while the person types leaves focus in the message box (#446)", async ({ page }) => {
  const saves = await openChoice(page);
  const answer = saves.reply;
  let release = () => {};
  const held = new Promise<void>((done) => release = done);
  saves.reply = async (route) => {
    await held;
    await answer(route);
  };
  await choice(page, "Save as version 4 anyway").click();
  await keepsTyping(page, async () => {
    release();
    await expect(page.getByRole("link", { name: /^Saved as/ })).toBeVisible();
  });
});

const refuseForAccess = async (page: Page) => {
  const saves = await openChoice(page);
  saves.reply = (route) => {
    saves.target = target({ maySave: false });
    return route.fulfill({
      status: 403,
      contentType: "application/problem+json",
      json: problem(403, "AUTH_FORBIDDEN"),
    });
  };
  await choice(page, "Save as version 4 anyway").click();
  await expect(result(page).getByRole("button")).toHaveCount(0);
  await expect(page.locator('[data-ui-region="target-outcome"]'))
    .toBeFocused();
  await expect(page.getByText(UNSAVED_ROW, { exact: true })).toBeVisible();
  return async () => {
    saves.target = target();
    saves.reread();
    await expect(choice(page, "Save as a new file")).toBeEnabled();
  };
};

test("edit access granted after a refused save brings the choices back and focuses them (#446)", async ({ page }) => {
  const allow = await refuseForAccess(page);
  await allow();
  await expect(choice(page, "Save as version 4 anyway")).toBeFocused();
  await expect(page.getByText(WAITING_ROW)).toBeVisible();
});

test("edit access granted while the person types leaves focus in the message box (#446)", async ({ page }) => {
  const allow = await refuseForAccess(page);
  await keepsTyping(page, allow);
});

test("a save refused for access says so and keeps the result reachable (#446)", async ({ page }) => {
  const saves = await openChoice(page);
  saves.reply = (route) =>
    route.fulfill({
      status: 403,
      contentType: "application/problem+json",
      json: problem(403, "AUTH_FORBIDDEN"),
    });
  await choice(page, "Save as version 4 anyway").click();
  await expect(result(page)).toContainText(
    "You can't change report.md. Ask for edit access to it. The result stays in this task.",
  );
  await expect(result(page).getByRole("button")).toHaveCount(0);
  await expect(page.locator('[data-ui-region="target-outcome"]'))
    .toBeFocused();
  await expect(result(page).getByRole("link", { name: "See the result" }))
    .toBeVisible();
  await expect(page.getByText(UNSAVED_ROW, { exact: true })).toBeVisible();
  await expect(page.getByText(WAITING_ROW)).toHaveCount(0);
  await still(page, "task-target-save-forbidden");
});

test("a person who may only view the file gets no save choices until they may edit it (#446)", async ({ page }) => {
  const saves = await openChoice(page, { maySave: false });
  await expect(result(page)).toContainText(
    "You can't change report.md. Ask for edit access to it. The result stays in this task.",
  );
  await expect(result(page).getByRole("button")).toHaveCount(0);
  await expect(result(page).getByRole("link", { name: "See the result" }))
    .toBeVisible();
  await expect(page.getByText(UNSAVED_ROW, { exact: true })).toBeVisible();
  await expect(page.getByText(WAITING_ROW)).toHaveCount(0);
  await still(page, "task-target-save-view-only");
  saves.target = target();
  await page.reload();
  await expect(choice(page, "Save as a new file")).toBeEnabled();
});

test("after Approve the save choice appears with the finished run, without a reload (#446)", async ({ page }) => {
  let saved = target({ state: "awaiting_result", resultVersionId: null });
  const state = await open(page, {
    target: (route) => route.fulfill({ json: saved }),
  });
  decideAs(state, "approve");
  await review(page);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(pane(page)).toHaveCount(0);
  const card = page.locator('[data-run-dock="status"]');
  await expect(card.getByText("Running", { exact: true })).toBeVisible();
  saved = target();
  state.runStatus = "completed";
  state.stepStatus = "completed";
  state.push();
  await expect(card.getByText("Completed", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Save the result" }))
    .toBeVisible({ timeout: 1500 });
});

test("a save that failed on an unmoved file offers the next version without starting again (#446)", async ({ page }) => {
  await openChoice(page, {
    currentVersionId: baseVersionId,
    currentRevision: 1,
  });
  await expect(result(page).getByRole("status")).toHaveText(
    "Bakery couldn't save the result to report.md.",
  );
  await expect(choice(page, "Save as version 2")).toBeEnabled();
  await expect(choice(page, "Save as a new file")).toBeEnabled();
  await expect(result(page).getByRole("button")).toHaveCount(2);
});

for (
  const { name, over, said, links } of [
    {
      name: "in Trash",
      over: { fileState: "trashed" },
      said:
        "report.md is in Trash, so the result isn't saved. The result stays in this task.",
      links: ["See the result"],
    },
    {
      name: "deleted",
      over: {
        fileState: "removed",
        fileName: null,
        currentVersionId: null,
        currentRevision: null,
        baseRevision: null,
      },
      said:
        "The file this task changed was deleted. The result stays in this task.",
      links: ["See the result"],
    },
    {
      name: "no longer open to the approver",
      over: {
        fileState: "hidden",
        fileName: null,
        currentVersionId: null,
        currentRevision: null,
        baseRevision: null,
      },
      said:
        "Bakery didn't save the result: you can no longer open the file this task changes. Ask for access to it to see the result.",
      links: [],
    },
  ]
) {
  test(`a result whose file is ${name} says where it is (#446)`, async ({ page }) => {
    await openChoice(page, over);
    await expect(result(page)).toContainText(said);
    await expect(result(page).getByRole("link")).toHaveText(links);
    await expect(result(page).getByRole("button")).toHaveCount(0);
    await expect(page.getByText(UNSAVED_ROW, { exact: true })).toBeVisible();
    await expect(page.getByText(WAITING_ROW)).toHaveCount(0);
    await still(
      page,
      `task-target-save-${
        name === "in Trash"
          ? "trashed"
          : name === "deleted"
          ? "deleted"
          : "hidden"
      }`,
    );
  });
}

test("a save state that cannot be read says so and Try again reads it (#446)", async ({ page }) => {
  const outage = { on: true };
  await open(page, {
    prepare: async (page, state) => {
      state.approvals = [];
      state.runStatus = "completed";
      await page.route(
        `**/v1/tasks/${id}/target`,
        (r) =>
          outage.on
            ? r.fulfill({
              status: 500,
              contentType: "application/problem+json",
              json: problem(500, "INTERNAL"),
            })
            : r.fulfill({ json: target() }),
      );
    },
  });
  const failed = page.getByText("Couldn't check where this result was saved.");
  await expect(failed).toBeVisible();
  await page.exposeFunction("endOutage", () => {
    outage.on = false;
  });
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  await retry.evaluate((button) =>
    button.addEventListener(
      "click",
      () => (globalThis as unknown as { endOutage: () => void }).endOutage(),
      { capture: true },
    )
  );
  await retry.click();
  await expect(page.getByRole("region", { name: "Save the result" }))
    .toBeVisible();
  await expect(failed).toHaveCount(0);
});

test("the approval pane warns that the file moved before Approve (#446)", async ({ page }) => {
  const state = await open(page, {
    prepare: async (page) => {
      await page.route(`**/v1/tasks/${id}/target`, (r) =>
        r.fulfill({
          json: target({ state: "awaiting_result", resultVersionId: null }),
        }));
    },
  });
  decideAs(state, "approve");
  await review(page);
  await expect(pane(page).first()).toContainText(MOVED);
  await expect(pane(page).first()).toContainText(
    "You choose where to save it after you approve.",
  );
  await expect(result(page)).toHaveCount(0);
  await page.mouse.move(5, 5);
  await still(page, "task-target-approval-moved");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(pane(page)).toHaveCount(0);
  expect(state.decisions).toHaveLength(1);
});

const planArtifactId = uuid(80);
const planVersionId = uuid(81);
const PLAN_TEXT = [
  "# Plan",
  "",
  ...Array.from({ length: 6 }, (_, index) => [
    `## Phase ${index + 1}: Step ${index + 1} of the export`,
    `Do part ${index + 1}.`,
    "",
  ]).flat(),
].join("\n");

function planRows(waitingStatus: string) {
  return [
    {
      ...stepRow(doneStepId, "plan", "completed"),
      output: {
        artifacts: [{
          artifactId: planArtifactId,
          versionId: planVersionId,
          sha256: "a".repeat(64),
        }],
      },
    },
    stepRow(waitingStepId, "approve", waitingStatus),
  ];
}

async function workflowPlan(
  page: Page,
  extract: (route: Route) => Promise<void> = fulfilPlan,
  options: { signoff?: "none" | "stuck"; chatPlan?: boolean } = {},
) {
  return await open(page, {
    path: `/tasks/${id}?tool=plan`,
    teamRows: planRows,
    prepare: async (p, state) => {
      if (options.signoff === "none") state.approvals = [];
      if (options.chatPlan) {
        await p.route(
          "**/v1/plan-revisions*",
          (r) => r.fulfill({ json: list([chatPlanRevision]) }),
        );
      }
      await p.route(
        `**/v1/runs/${runId}`,
        (r) => {
          const needed = options.signoff === "stuck" ||
            state.approvals[0]?.status === "open";
          return r.fulfill({
            json: {
              ...run,
              status: state.runStatus,
              workflowName: "Deliver: small change",
              stage: needed || options.signoff === "none"
                ? "plan"
                : "implement",
              ...(options.signoff === "none"
                ? {}
                : { planSignoff: needed ? "needed" : "approved" }),
            },
          });
        },
      );
      await p.route(
        `**/v1/artifact-versions/${planVersionId}/extract*`,
        extract,
      );
    },
  });
}

const chatPlanRevision = {
  id: uuid(90),
  taskId: id,
  conversationId: uuid(6),
  revision: 1,
  body: {
    title: "Invoice export from the chat",
    steps: [{
      id: "s1",
      title: "Agree the CSV columns",
      detail: "Pick the columns with finance.",
    }],
    repositoryId: uuid(5),
  },
  digest: "1".repeat(64),
  status: "approved",
  proposedByTurnId: null,
  supersedesRevision: null,
  createdAt: "2026-01-01T00:00:10.000Z",
  updatedAt: "2026-01-01T00:00:10.000Z",
  version: 1,
};

function fulfilPlan(route: Route) {
  return route.fulfill({
    json: {
      versionId: planVersionId,
      sha256: "a".repeat(64),
      mediaType: "text/markdown",
      startByte: 0,
      endByteExclusive: PLAN_TEXT.length,
      text: PLAN_TEXT,
      hasMore: false,
    },
  });
}

const planSection = (page: Page) =>
  page.locator('[data-ui-region="workflow-plan"]');

test("the plan step's plan shows in Plan with its phases and the decision", async ({ page }) => {
  await workflowPlan(page);
  const section = planSection(page);
  await expect(section).toBeVisible();
  await expect(section).toContainText("Awaiting your decision");
  await expect(section).toContainText(
    "From the plan step · Deliver: small change",
  );
  await expect(section.locator("li")).toHaveCount(5);
  await expect(section).toContainText("Do part 1.");
  await section.getByRole("button", { name: "Show all 6 phases" }).click();
  await expect(section.locator("li")).toHaveCount(6);
  await expect(section.getByRole("link", { name: "Open plan.md" }))
    .toHaveAttribute(
      "href",
      `/tasks/${id}/artifacts/${planArtifactId}?version=${planVersionId}`,
    );
  await expect(section).toContainText(
    "The plan needs your approval before Bakery builds.",
  );
  await expect(page.getByText("No plan yet")).toHaveCount(0);
  await section.getByRole("link", { name: "Open plan.md" }).click();
  await expect(
    page.locator('[data-ui-region="tool-panel"]').getByRole("tab", {
      name: "Artifacts",
      exact: true,
    }),
  ).toHaveAttribute("aria-selected", "true");
  const opened = new URL(page.url());
  expect(opened.pathname).toBe(`/tasks/${id}`);
  expect(opened.searchParams.get("item")).toBe(
    `artifact:${planArtifactId}@${planVersionId}`,
  );
});

test("Approve in the plan decides the open step approval", async ({ page }) => {
  const state = await workflowPlan(page);
  const section = planSection(page);
  await section.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.poll(() => state.decisions.length).toBe(1);
  expect(state.decisions[0].body.decision).toBe("approve");
  await expect(section).toContainText("Approved. The run goes on.");
  await expect(section.getByRole("button", { name: "Approve", exact: true }))
    .toHaveCount(0);
});

test("Request changes in the plan opens the step approval dialog", async ({ page }) => {
  await workflowPlan(page);
  await planSection(page).getByRole("button", { name: "Request changes" })
    .click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
});

test("the task status leads to the plan decision", async ({ page }) => {
  await workflowPlan(page);
  const chip = page.locator(
    'a[data-ui-region="task-status"][href="#workflow-plan"]',
  );
  await expect(chip).toHaveText("Plan · Waiting for approval");
  await expect(chip).toBeVisible();
  const before = page.url();
  await chip.click();
  await expect(page.locator("#workflow-plan")).toBeInViewport();
  expect(page.url()).toBe(before);
});

test("a plan that fails to load still offers the review", async ({ page }) => {
  await workflowPlan(
    page,
    (r) => r.fulfill({ status: 500, json: problem(500, "INTERNAL") }),
  );
  const section = planSection(page);
  await expect(section).toContainText("Bakery could not load the plan.");
  await section.getByRole("button", { name: "Review the plan" }).click();
  await expect(pane(page).first()).toBeVisible();
});

test("the task status opens a closed Plan and lands on the decision", async ({ page }) => {
  await workflowPlan(page);
  await expect(planSection(page)).toBeVisible();
  await closeTools(page);
  await expect(planSection(page)).toBeHidden();
  await page.locator('a[data-ui-region="task-status"][href="#workflow-plan"]')
    .click();
  await expect(planSection(page)).toBeVisible();
  await expect(page.locator("#workflow-plan")).toBeInViewport();
});

test("the decision buttons sit on one row at every width", async ({ page, isMobile }) => {
  await workflowPlan(page);
  const decision = page.locator('[data-ui-region="workflow-plan-decision"]');
  const names = ["Approve", "Request changes", "Reject"];
  const boxes = await Promise.all(
    names.map(async (name) =>
      (await decision.getByRole("button", { name, exact: true })
        .boundingBox())!
    ),
  );
  expect(boxes[0].x).toBeLessThan(boxes[1].x);
  expect(boxes[1].x).toBeLessThan(boxes[2].x);
  expect(Math.round(boxes[1].y)).toBe(Math.round(boxes[0].y));
  expect(Math.round(boxes[2].y)).toBe(Math.round(boxes[0].y));
  expect(boxes[0].width).toBeLessThan(300);
  if (isMobile) {
    for (const box of boxes) expect(box.height).toBeGreaterThanOrEqual(44);
  }
});

test("the run card names the plan decision once and leaves the buttons to Plan", async ({ page }) => {
  await workflowPlan(page);
  await expect(planSection(page)).toContainText(
    "The plan needs your approval before Bakery builds.",
  );
  await openRunTool(page);
  await expect(page.locator('[data-ui-region="run-plan-decision"]'))
    .toHaveText("Waiting for your plan decision");
  await expect(page.getByRole("button", { name: "Review the signoff" }))
    .toHaveCount(0);
  await expect(
    page.getByText(
      "No messages yet. Ask about the plan or say what to change.",
    ),
  ).toHaveCount(1);
});

test("the task status stops asking for approval as soon as the plan decision lands", async ({ page }) => {
  const state = await workflowPlan(page, fulfilPlan, { signoff: "stuck" });
  const strip = page.locator('[data-ui-region="task-status"]');
  await expect(strip).toContainText("Waiting for approval");
  await planSection(page).getByRole("button", { name: "Approve", exact: true })
    .click();
  await expect.poll(() => state.decisions.length).toBe(1);
  await expect(planSection(page)).toContainText("Approved. The run goes on.");
  await expect(strip).not.toContainText("Waiting for approval");
});

test("a plan with no sign-off ahead shows no status badge", async ({ page }) => {
  await workflowPlan(page, fulfilPlan, { signoff: "none" });
  const section = planSection(page);
  await expect(section).toContainText("Do part 1.");
  await expect(section.locator(".ui-plan-revision__status")).toHaveCount(0);
  await expect(section.locator('[data-ui-region="workflow-plan-decision"]'))
    .toHaveCount(0);
});

test("with a chat plan too, the workflow plan leads and the chat plan stays collapsed", async ({ page }) => {
  await workflowPlan(page, fulfilPlan, { chatPlan: true });
  const section = planSection(page);
  await expect(section).toBeVisible();
  await expect(section.getByRole("heading")).toHaveCount(0);
  await expect(
    page.locator('[data-ui-region="tool-panel"]').getByRole("tab", {
      name: "Plan",
      exact: true,
    }),
  ).toHaveAttribute("aria-selected", "true");
  const chat = page.locator('[data-ui-region="chat-plan"]');
  await expect(chat).toContainText("Chat plan");
  await expect(chat).not.toHaveAttribute("open");
  await expect(page.getByText("Agree the CSV columns")).toBeHidden();
  const [plan, chatBox] = [
    await section.boundingBox(),
    await chat.boundingBox(),
  ];
  expect(plan!.y).toBeLessThan(chatBox!.y);
});
