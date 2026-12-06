import { expect, type Page, type Route, test } from "@playwright/test";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const stamp = (second: number) =>
  `2026-01-01T00:00:${String(second).padStart(2, "0")}.000Z`;
const PARENT = { taskId: uuid(12), runId: uuid(20) };
const CHILD = { taskId: uuid(13), runId: uuid(30) };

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

type Mount = {
  readonly shown: ReturnType<typeof runOf>;
  readonly ids: { taskId: string; runId: string };
  readonly title: string;
  readonly steps: unknown[];
  readonly others: readonly ReturnType<typeof runOf>[];
  readonly cancelable?: readonly string[];
};

async function open(page: Page, mount: Mount) {
  const { ids, shown } = mount;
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
    `**/v1/runs/${ids.runId}/requests/mine*`,
    (r) => r.fulfill({ json: { requests: [] } }),
  );
  await page.route(
    `**/v1/tasks/${ids.taskId}/runs*`,
    (r) => r.fulfill({ json: pageOf([shown]) }),
  );
  await page.route(
    `**/v1/tasks/${ids.taskId}`,
    (r) => r.fulfill({ json: taskOf(ids, mount.title) }),
  );
  await page.route("**/v1/runs?*", (r) => r.fulfill({ json: pageOf([shown]) }));
  await page.route(
    `**/v1/runs/${ids.runId}`,
    (r) => r.fulfill({ json: shown }),
  );
  for (const other of mount.others) {
    await page.route(
      `**/v1/runs/${other.id}`,
      (r) => r.fulfill({ json: other }),
    );
  }
  await page.route(
    `**/v1/runs/${ids.runId}/steps*`,
    (r) => r.fulfill({ json: pageOf(mount.steps) }),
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
  await page.route(`**/v1/runs/*/controls`, (r) => {
    const runId = new URL(r.request().url()).pathname.split("/")[3] ?? "";
    return r.fulfill({
      json: {
        runId,
        actions: (mount.cancelable ?? []).includes(runId)
          ? [{ action: "cancel", canRequest: true, reason: "allowed" }]
          : [],
      },
    });
  });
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

const childRun = (status: string, spentUsd: string) => ({
  id: CHILD.runId,
  number: 7,
  status,
  workflowName: "Check the release",
  versionNumber: 3,
  spentUsd,
});

const parentRead = runOf(PARENT);

test("a step that ran a workflow shows its child run and can cancel it", async ({ page }) => {
  await open(page, {
    ids: PARENT,
    title: "Ship the release",
    shown: parentRead,
    steps: [
      stepOf(PARENT.runId, 21, "team@1.writer", "completed"),
      stepOf(PARENT.runId, 22, "team@2.reviewer", "running", {
        childRun: childRun("running", "0.42"),
      }),
    ],
    others: [runOf(CHILD)],
    cancelable: [CHILD.runId],
  });
  await expect(page.getByText("Reviewer · 2: ran Check the release, version 3"))
    .toBeVisible();
  await expect(page.getByRole("link", { name: "Open run 7" })).toHaveAttribute(
    "href",
    `/tasks/${CHILD.taskId}`,
  );
  await expect(page.getByText(/from this run's budget\./)).toBeVisible();
  await still(page, "run-child-running");

  const canceled: unknown[] = [];
  await page.route(`**/v1/runs/${CHILD.runId}/controls`, (route) => {
    if (route.request().method() === "POST") {
      canceled.push(route.request().postDataJSON());
      return route.fulfill({ json: runOf(CHILD, { status: "canceling" }) });
    }
    return route.fallback();
  });
  await page.getByRole("button", { name: "Cancel workflow run" }).click();
  await expect(
    page.getByText("The parent run stops waiting and this step fails."),
  ).toBeVisible();
  await still(page, "run-child-cancel-confirm");
  await page.getByRole("group", { name: "Cancel workflow run" }).getByRole(
    "button",
    { name: "Cancel workflow run" },
  ).click();
  await expect.poll(() => canceled.length).toBe(1);
  expect(canceled[0]).toMatchObject({ action: "cancel" });
});

test("a cancel the server refuses keeps the confirm open and says so", async ({ page }) => {
  await open(page, {
    ids: PARENT,
    title: "Ship the release",
    shown: parentRead,
    steps: [
      stepOf(PARENT.runId, 22, "team@2.reviewer", "running", {
        childRun: childRun("running", "0.42"),
      }),
    ],
    others: [runOf(CHILD)],
    cancelable: [CHILD.runId],
  });
  await page.route(`**/v1/runs/${CHILD.runId}/controls`, (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill({
        status: 409,
        contentType: "application/problem+json",
        json: {
          type: "about:blank",
          title: "Conflict",
          status: 409,
          detail: "The run has already ended.",
        },
      });
    }
    return route.fallback();
  });
  await page.getByRole("button", { name: "Cancel workflow run" }).click();
  const confirm = page.getByRole("group", { name: "Cancel workflow run" });
  await confirm.getByRole("button", { name: "Cancel workflow run" }).click();
  await expect(
    confirm.getByText(
      "The workflow run was not canceled. Nothing changed. Try again.",
    ),
  ).toBeVisible();
  await expect(
    confirm.getByRole("button", { name: "Cancel workflow run" }),
  ).toBeEnabled();
  await still(page, "run-child-cancel-failed");
});

test("a child run's page says which run it is part of and whose budget it spends", async ({ page }) => {
  await open(page, {
    ids: CHILD,
    title: "Check the release",
    shown: runOf(CHILD, { parentRun: { id: PARENT.runId, number: 3 } }),
    steps: [stepOf(CHILD.runId, 31, "check", "running")],
    others: [runOf(PARENT)],
  });
  const line = page.getByText(/^Part of run 3\./);
  await expect(line).toBeVisible();
  await expect(line.getByRole("link", { name: "run 3" })).toHaveAttribute(
    "href",
    `/tasks/${PARENT.taskId}`,
  );
  await expect(line).toContainText("It spends from that run's budget.");
  await still(page, "run-child-page");
});

test("a parent whose child run stopped says why, in the child's words", async ({ page }) => {
  await open(page, {
    ids: PARENT,
    title: "Ship the release",
    shown: runOf(PARENT, { status: "failed", finishedAt: stamp(30) }),
    steps: [
      stepOf(PARENT.runId, 21, "team@1.writer", "completed"),
      stepOf(PARENT.runId, 22, "team@2.reviewer", "failed", {
        childRun: childRun("failed", "1.10"),
        error: {
          code: "CHILD_RUN_FAILED",
          message: "The workflow run failed.",
        },
      }),
    ],
    others: [
      runOf(CHILD, {
        status: "failed",
        workflowStop: {
          stepId: uuid(31),
          reason:
            "The release checks found a failing test. Nothing was merged.",
        },
      }),
    ],
  });
  await expect(
    page.getByText(
      "Check the release stopped: The release checks found a failing test.",
    ),
  ).toBeVisible();
  await still(page, "run-child-stopped");
});
