import { expect, type Page, type Route, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { runState, runStepRows } from "./helpers/run-view.ts";
import { still } from "./helpers/stills.ts";
import { expectOpensInTaskPanel } from "./helpers/panel-item.ts";

registerPageHealth(test);

const EVIDENCE = process.env.BAKERY_EVIDENCE_DIR;
const SCHEME = process.env.BAKERY_EVIDENCE_SCHEME === "dark" ? "dark" : "light";

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const taskId = uuid(12);
const runId = uuid(20);
const childTaskId = uuid(13);
const parentTaskId = uuid(14);
const stamp = (second: number) =>
  `2026-01-01T00:00:${String(second).padStart(2, "0")}.000Z`;

const run = {
  id: runId,
  taskId,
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

const task = {
  id: taskId,
  applicationId: uuid(4),
  repositoryId: uuid(5),
  conversationId: uuid(6),
  parentTaskId: null,
  title: "Add partial refunds",
  description: "Persisted description",
  taskType: "feature",
  status: "draft",
  priority: 50,
  createdBy: uuid(1),
  currentRunId: runId,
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

const step = (n: number, stepKey: string, status: string) => ({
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
});

const entry = (n: number, over: Record<string, unknown>) => ({
  id: uuid(200 + n),
  at: stamp(20 + n),
  actorKind: "agent",
  actorName: null,
  stepKey: null,
  message: null,
  steersReviewer: false,
  taskId: null,
  taskTitle: null,
  refusalReason: null,
  limit: null,
  ...over,
});

const ACTIVITY = [
  entry(0, {
    kind: "started_by_agent",
    taskId: parentTaskId,
    taskTitle: "Rework the refund flow",
  }),
  entry(1, {
    kind: "steered",
    stepKey: "review",
    message: "Check the rounding on partial refunds before you finish.",
    steersReviewer: true,
  }),
  entry(2, {
    at: stamp(10),
    kind: "steered",
    actorKind: "person",
    actorName: "Ana Silva",
    stepKey: "implement",
    message: "Keep the public API as it is.",
  }),
  entry(3, {
    kind: "started_task",
    taskId: childTaskId,
    taskTitle: "Add refund rounding tests",
  }),
  entry(4, {
    kind: "refused_steer",
    stepKey: "implement",
    refusalReason: "steer_own_run",
  }),
  entry(5, {
    kind: "refused_start_task",
    refusalReason: "spawn_count_exceeded",
    limit: 5,
  }),
  entry(6, {
    kind: "refused_steer",
    refusalReason: "steer_requires_grant",
  }),
];

const pageOf = <T>(items: T[]) => ({ items, nextCursor: null });

async function open(
  page: Page,
  over: Readonly<{
    steps?: unknown[];
    activity?: "failing" | unknown[];
    run?: Record<string, unknown>;
    actions?: unknown[];
  }> = {},
) {
  const shown = { ...run, ...over.run };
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
      `**/v1/runs/${runId}/checks*`,
      `**/v1/runs/${runId}/reviews*`,
      `**/v1/runs/${runId}/delivery-decisions*`,
      `**/v1/runs/${runId}/route-continuations`,
    ]
  ) await page.route(pattern, empty);
  await page.route(
    `**/v1/runs/${runId}/requests/mine*`,
    (r) => r.fulfill({ json: { requests: [] } }),
  );
  await page.route(
    `**/v1/tasks/${taskId}/runs*`,
    (r) => r.fulfill({ json: pageOf([shown]) }),
  );
  await page.route(`**/v1/tasks/${taskId}`, (r) => r.fulfill({ json: task }));
  await page.route(`**/v1/runs/${runId}`, (r) => r.fulfill({ json: shown }));
  await page.route("**/v1/runs?*", (r) => r.fulfill({ json: pageOf([shown]) }));
  await page.route(`**/v1/runs/${runId}/steps*`, (r) =>
    r.fulfill({
      json: pageOf(
        over.steps ??
          [step(21, "implement", "running"), step(23, "review", "completed")],
      ),
    }));
  await page.route(`**/v1/runs/${runId}/steps/*/given*`, (r) =>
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
  await page.route(
    `**/v1/runs/${runId}/controls`,
    (r) => r.fulfill({ json: { runId, actions: over.actions ?? [] } }),
  );
  await page.route(
    `**/v1/runs/${runId}/activity*`,
    (r) =>
      over.activity === "failing"
        ? r.fulfill({ status: 500, json: { code: "INTERNAL_ERROR" } })
        : r.fulfill({ json: pageOf(over.activity ?? ACTIVITY) }),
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
  await page.goto(`/tasks/${taskId}`);
}

const rows = runStepRows;
const row = (page: Page, text: string) => rows(page).filter({ hasText: text });

test.describe("what agents did, in the run record", () => {
  test("a team turn is named in the activity as it is on its step", async ({ page }) => {
    const stepKey = "team@2.lead_reviewer";
    await open(page, {
      steps: [{
        ...step(21, stepKey, "running"),
        passes: [{ loop: "route", pass: 2, max: 3 }],
      }],
      activity: [
        entry(1, { kind: "steered", stepKey, message: "Look again." }),
      ],
    });
    await expect(row(page, "Agent steered Lead reviewer · turn 2"))
      .toContainText("Look again.");
  });

  test("a turn the gates sent the work to says what it was heading for", async ({ page }) => {
    await open(page, {
      steps: [
        {
          ...step(21, "team@1.writer", "completed"),
          passes: [{ loop: "route", pass: 1, max: 5 }],
        },
        {
          ...step(22, "team@2.reviewer", "running"),
          passes: [{
            loop: "route",
            pass: 2,
            max: 5,
            gatedFor: "done",
            gatedForExit: true,
          }],
        },
      ],
      activity: [],
    });
    await expect(row(page, "Reviewer · turn 2")).toContainText(
      "Sent to Reviewer first: done needs Reviewer's turn.",
    );
    await expect(row(page, "Writer · turn 1")).not.toContainText("Sent to");
    await still(page, "run-gated-turn");
  });

  const turnOf = (
    n: number,
    stepKey: string,
    status: string,
    route: Record<string, unknown>,
    code?: string,
  ) => ({
    ...step(n, stepKey, status),
    error: code === undefined ? null : { code, message: "Stopped." },
    passes: [{ loop: "route", pass: n - 20, max: 7, ...route }],
  });

  test("a stuck seat reads as one more turn and then someone else deciding", async ({ page }) => {
    await open(page, {
      steps: [
        turnOf(21, "team@1.writer", "failed", {
          ifStuck: "extra_turn",
        }, "FREEFORM_HANDOFF_CAPPED_TURNS"),
        turnOf(22, "team@2.writer", "failed", {
          extraTurn: true,
          ifStuck: "escalate",
          escalation: "lead",
        }, "FREEFORM_HANDOFF_MISSING"),
        turnOf(23, "team@3.lead", "running", {
          deciding: true,
          stuckSeat: "writer",
        }),
      ],
      activity: [],
    });
    await expect(row(page, "Writer · turn 1")).toContainText(
      "Reached its turn limit before handing the work on. Bakery gives it one more turn. What it wrote is kept.",
    );
    await expect(row(page, "Writer · turn 2")).toContainText(
      "Stopped again, so Lead decides how the run ends.",
    );
    await expect(row(page, "Writer · turn 2")).not.toContainText(
      "One more turn",
    );
    await expect(row(page, "Lead · decides")).toContainText(
      "Deciding how the run ends: Writer got stuck twice.",
    );
    await still(page, "run-stuck-seat-escalated");
  });

  test("the extra turn a stuck seat gets says why it is there", async ({ page }) => {
    await open(page, {
      steps: [
        turnOf(21, "team@1.writer", "failed", {
          ifStuck: "extra_turn",
        }, "FREEFORM_HANDOFF_CAPPED_TIME"),
        turnOf(22, "team@2.writer", "running", {
          extraTurn: true,
          ifStuck: "escalate",
          escalation: "lead",
        }),
      ],
      activity: [],
    });
    await expect(row(page, "Writer · turn 1")).toContainText(
      "Reached its time limit before handing the work on.",
    );
    await expect(row(page, "Writer · turn 2")).toContainText(
      "One more turn to finish or hand the work on.",
    );
    await still(page, "run-stuck-seat-extra-turn");
  });

  test("a stuck seat with nobody left to decide fails the run and says what to do", async ({ page }) => {
    await open(page, {
      steps: [
        turnOf(21, "team@1.writer", "failed", {
          ifStuck: "extra_turn",
        }, "FREEFORM_HANDOFF_OFF_PATH"),
        turnOf(22, "team@2.writer", "failed", {
          extraTurn: true,
          ifStuck: "fail",
        }, "FREEFORM_HANDOFF_UNREADABLE"),
      ],
      activity: [],
      run: { status: "failed", finishedAt: stamp(30), seatStuckStop: true },
    });
    await expect(row(page, "Writer · turn 1")).toContainText(
      "Didn't hand the work on correctly: it chose a path it doesn't have. Bakery gives it one more turn.",
    );
    await expect(row(page, "Writer · turn 2")).toContainText(
      "Writer got stuck twice, and no other seat can decide. Raise its limit or change its instructions, then start a new run.",
    );
    await expect(rows(page).filter({ hasText: /Ask agent/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Start a new run" }))
      .toBeVisible();
    await still(page, "run-stuck-seat-failed");
  });

  test("a run waiting for a full seat says which seat and how full it is", async ({ page }) => {
    await open(page, {
      steps: [{
        ...step(21, "team@1.writer", "completed"),
        passes: [{ loop: "route", pass: 1, max: 5 }],
      }],
      activity: [],
      run: {
        status: "waiting_capacity",
        seatWait: {
          limit: "seat",
          team: "team",
          seat: "writer",
          capacity: 3,
          inUse: 3,
        },
      },
    });
    await expect(
      page.getByText(
        "Waiting for a place at Writer: 3 of 3 in use. It starts when one frees up.",
      ),
    ).toBeVisible();
    await expect(page.getByText("Waiting for capacity").first()).toBeVisible();
    await still(page, "run-waiting-for-seat");
  });

  for (
    const [limit, counter, capacity, line, name] of [
      [
        "runs",
        undefined,
        12,
        "Waiting for a place in Team: 12 of 12 runs going. It starts when one frees up.",
        "run-waiting-for-team",
      ],
      [
        "sessions",
        undefined,
        8,
        "Waiting for a free seat: 8 of 8 seats working. It starts when one frees up.",
        "run-waiting-for-session",
      ],
      [
        "counter",
        "open_pull_requests",
        5,
        "Waiting at Writer: 5 of 5 open pull requests. It starts when one frees up.",
        "run-waiting-for-counter",
      ],
      [
        "counter",
        "items_held",
        2,
        "Waiting at Writer: 2 of 2 other runs that reached Writer or Reviewer are unfinished. It starts when one finishes.",
        "run-waiting-for-runs-at-seats",
      ],
    ] as const
  ) {
    test(`a run waiting on a team ${counter ?? limit} limit says what is full`, async ({ page }) => {
      await open(page, {
        steps: [{
          ...step(21, "team@1.writer", "completed"),
          passes: [{ loop: "route", pass: 1, max: 5 }],
        }],
        activity: [],
        actions: [{ action: "cancel", canRequest: true, reason: "allowed" }],
        run: {
          status: "waiting_capacity",
          seatWait: {
            limit,
            team: "team",
            seat: "writer",
            ...(counter === undefined
              ? {}
              : { counter, counterSeats: ["writer", "reviewer"] }),
            capacity,
            inUse: capacity,
          },
        },
      });
      await expect(page.getByText(line)).toBeVisible();
      const dock = page.locator('[data-run-dock="status"]');
      await expect(dock.getByText(line)).toBeVisible();
      const state = (await runState(page).boundingBox())!;
      const sentence = (await page.getByText(line).boundingBox())!;
      const actions = (await page.getByRole("button", { name: "Run actions" })
        .boundingBox())!;
      const composer = (await page.getByRole("textbox", {
        name: "Message this task",
      }).boundingBox())!;
      expect(sentence.x).toBeGreaterThanOrEqual(state.x - 1);
      expect(sentence.y + sentence.height).toBeLessThanOrEqual(composer.y + 1);
      const beside = sentence.x + sentence.width <= actions.x + 1;
      const under = sentence.y >= actions.y + actions.height - 1;
      const over = sentence.y + sentence.height <= actions.y + 1;
      expect(beside || under || over).toBe(true);
      expect(actions.x + actions.width).toBeLessThanOrEqual(
        page.viewportSize()!.width,
      );
      await still(page, name);
    });
  }

  test("a run waiting for capacity with no seat named still says when it started", async ({ page }) => {
    await open(page, {
      activity: [],
      run: { status: "waiting_capacity", seatWait: null },
    });
    await expect(page.getByText(/^Started /).first()).toBeVisible();
    await expect(page.getByText(/Waiting for a place/)).toHaveCount(0);
  });

  test("steers, started tasks and refusals are rows with the actor's name", async ({ page }) => {
    await open(page);

    const agentSteer = row(page, "Agent steered Review");
    await expect(agentSteer).toContainText(
      "Check the rounding on partial refunds before you finish.",
    );
    await expect(row(page, "Ana Silva steered Implement")).toContainText(
      "Keep the public API as it is.",
    );
    const started = row(page, "Agent started Add refund rounding tests");
    await expect(
      started.getByRole("link", { name: "Add refund rounding tests" }),
    ).toHaveAttribute("href", `/tasks/${childTaskId}`);

    for (
      const sentence of [
        "Agent tried to steer Implement, and Bakery didn't allow it: an agent can't steer its own run.",
        "Agent tried to start a task, and Bakery didn't allow it: it has already started 5 tasks, the most allowed.",
        "Agent tried to steer a step, and Bakery didn't allow it: the workflow doesn't let agents do this.",
      ]
    ) await expect(row(page, sentence)).toHaveAttribute("data-tone", "muted");

    const reviewRow = rows(page).filter({
      has: page.getByText("Steered", { exact: true }),
    });
    await expect(reviewRow).toHaveCount(1);
    await expect(reviewRow).toContainText("Review");

    const startedBy = page.locator('[data-ui-region="started-by-agent"]');
    await expect(startedBy).toHaveText(
      "Started by Agent from Rework the refund flow",
    );
    await expect(
      startedBy.getByRole("link", { name: "Rework the refund flow" }),
    ).toHaveAttribute("href", `/tasks/${parentTaskId}`);
    await expect(row(page, "Started by Agent")).toHaveCount(0);

    const axe = await new AxeBuilder({ page })
      .include('[data-ui-component="runTimeline"]')
      .include('[data-ui-region="started-by-agent"]')
      .analyze();
    expect(axe.violations).toEqual([]);

    if (EVIDENCE) {
      const phone = test.info().project.name === "mobile";
      await page.emulateMedia({ colorScheme: SCHEME });
      const suffix = `${phone ? "mobile" : "desktop"}-${SCHEME}`;
      await page.setViewportSize(
        phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      );
      await page.screenshot({
        path: `${EVIDENCE}/task-title--${suffix}.png`,
        animations: "disabled",
      });
      await row(page, "tried to start a task").scrollIntoViewIfNeeded();
      await page.setViewportSize(
        phone ? { width: 390, height: 2000 } : { width: 1440, height: 1400 },
      );
      await page.locator('[data-ui-component="runTimeline"]').screenshot({
        path: `${EVIDENCE}/run-record--${suffix}.png`,
        animations: "disabled",
      });
    }
    await expectOpensInTaskPanel(
      page,
      startedBy.getByRole("link", { name: "Rework the refund flow" }),
      `/tasks/${parentTaskId}`,
    );
  });

  test("steps, steers and started tasks read newest first", async ({ page }) => {
    await open(page);

    await expect(row(page, "Ana Silva steered Implement")).toBeVisible();
    await expect(rows(page)).toHaveText([
      /tried to steer a step/,
      /tried to start a task/,
      /tried to steer Implement/,
      /Agent started Add refund rounding tests/,
      /Agent steered Review/,
      /^Review/,
      /Ana Silva steered Implement/,
      /^Implement/,
    ]);
  });

  test("a linked task with no id stays an unlinked row", async ({ page }) => {
    await open(page, {
      activity: [
        entry(0, { kind: "started_by_agent" }),
        entry(3, { kind: "started_task" }),
      ],
    });

    const started = row(page, "Agent started a task");
    await expect(started).toBeVisible();
    await expect(started.getByRole("link")).toHaveCount(0);
    const startedBy = page.locator('[data-ui-region="started-by-agent"]');
    await expect(startedBy).toHaveText("Started by Agent from another task");
    await expect(startedBy.getByRole("link")).toHaveCount(0);
  });

  test("a run with no steps yet still shows a refusal", async ({ page }) => {
    await open(page, { steps: [], activity: [ACTIVITY[5]] });
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText("Agent tried to start a task");
  });

  test("a task a person started has no started-by line, and a failed read leaves the steps", async ({ page }) => {
    await open(page, { activity: "failing" });
    await expect(row(page, "Implement")).toBeVisible();
    await expect(row(page, "Review")).toBeVisible();
    await expect(rows(page)).toHaveCount(2);
    await expect(page.locator('[data-ui-region="started-by-agent"]'))
      .toHaveCount(0);
  });
});
