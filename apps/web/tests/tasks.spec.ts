import { expect, type Locator, type Page, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
  mockUserPreferences,
} from "./helpers/mock-session.ts";
import { revealShellNavigation } from "./helpers/shell-navigation.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { firstRender } from "./helpers/first-render.ts";
import { still, windowStill } from "./helpers/stills.ts";
import { quietTaskReads } from "./helpers/quiet-task-reads.ts";
import { presetRead } from "./helpers/preset-read.ts";
import {
  cancelRun,
  chooseRunAction,
  openRunActions,
  runAction,
  runActionsTrigger,
} from "./helpers/run-actions.ts";
import {
  backToThread,
  openRunTool,
  rawOutput,
  runState,
  runStepsToggle,
  showRunStepDetails,
  showRunSteps,
  openPanelTab,
} from "./helpers/run-view.ts";
import { NOT_PROBED, problem } from "./helpers/artifact-page-fixture.ts";
import { fulfillTasks } from "./helpers/task-list-reads.ts";
import {
  REPOSITORY_ID,
  repositoryFixture,
} from "./helpers/repository-fixture.ts";

registerPageHealth(test);

const id = "00000000-0000-4000-8000-000000000012";
const runId = "00000000-0000-4000-8000-000000000020";
const stepId = "00000000-0000-4000-8000-000000000021";
const run = {
  id: runId,
  taskId: id,
  workflowVersionId: "00000000-0000-4000-8000-000000000022",
  repositoryProfileId: null,
  repositoryProfileRevision: null,
  repositoryProfileDigest: null,
  observationId: null,
  observationDigest: null,
  baseSha: null,
  workspaceBaseSha: null,
  requestedBy: "00000000-0000-4000-8000-000000000001",
  inngestRunId: null,
  // Required since #921: the run's pinned environment.
  environment: "live",
  status: "completed",
  budgetLimitUsd: "10.00",
  startedAt: "2026-01-01T00:00:01.000Z",
  finishedAt: "2026-01-01T00:01:00.000Z",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:01:00.000Z",
  version: 1,
  budgetSummary: {
    installation: null,
    run: {
      scope: "run",
      runId,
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
const step = {
  id: stepId,
  runId,
  stepKey: "publish",
  iteration: 1,
  seatMemory: null,
  status: "completed",
  input: {},
  output: null,
  error: null,
  startedAt: "2026-01-01T00:00:02.000Z",
  finishedAt: "2026-01-01T00:00:03.000Z",
  createdAt: "2026-01-01T00:00:02.000Z",
  updatedAt: "2026-01-01T00:00:03.000Z",
  version: 1,
  handoffManifest: null,
};
const syncEvent = {
  id: "00000000-0000-4000-8000-000000000023",
  sequence: "1",
  type: "run.completed",
  schemaVersion: 1,
  occurredAt: "2026-01-01T00:01:00.000Z",
  taskId: id,
  repositoryId: "00000000-0000-4000-8000-000000000005",
  payload: { runId },
  conversationId: "00000000-0000-4000-8000-000000000006",
};
const task = {
  id,
  applicationId: "00000000-0000-4000-8000-000000000004",
  repositoryId: "00000000-0000-4000-8000-000000000005",
  conversationId: "00000000-0000-4000-8000-000000000006",
  parentTaskId: null,
  title: "Authoritative task",
  description: "Persisted description",
  taskType: "feature",
  status: "draft",
  priority: 50,
  createdBy: "00000000-0000-4000-8000-000000000001",
  currentRunId: null,
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: 1,
  repositoryProfileId: null,
  repositoryProfileRevision: null,
  repositoryProfileDigest: null,
  observationId: null,
  observationDigest: null,
  baseSha: null,
};

async function mockControlReads(page: Page, status: () => string) {
  await page.route(
    `**/v1/tasks/${id}`,
    (route) => route.fulfill({ json: { ...task, currentRunId: runId } }),
  );
  await page.route(
    `**/v1/runs/${runId}`,
    (route) => route.fulfill({ json: { ...run, status: status() } }),
  );
  await page.route(
    `**/v1/runs/${runId}/steps*`,
    (route) => route.fulfill({ json: { items: [step], nextCursor: null } }),
  );
}
async function quietRunControlsPage(page: Page) {
  await quietTaskReads(page);
  await page.route(
    "**/v1/coordination-plans*",
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.route(
    `**/v1/runs/${runId}/delivery`,
    (route) =>
      route.fulfill({
        status: 404,
        contentType: "application/problem+json",
        json: {
          type: "about:blank",
          title: "Not Found",
          status: 404,
          code: "RESOURCE_NOT_FOUND",
          detail: "No delivery trace.",
          requestId: "00000000-0000-4000-8000-000000000112",
          traceId: "00000000-0000-4000-8000-000000000113",
          retryable: false,
        },
      }),
  );
  await page.route(
    `**/v1/runs/${runId}/steps/*/given*`,
    (route) =>
      route.fulfill({
        json: {
          stepKey: new URL(route.request().url()).pathname.split("/").at(-2),
          startedAt: "2026-01-01T00:00:00.000Z",
          ranAnAgent: false,
          facts: [],
          factsOmitted: 0,
          documents: [],
          folders: [],
          documentsHidden: 0,
          documentsGone: 0,
          documentsUnchecked: 0,
        },
      }),
  );
}
const STAMP = "2026-01-01T00:00:00.000Z";
const emptyPage = { items: [], nextCursor: null };
const repositoryRead = {
  id: task.repositoryId,
  applicationId: task.applicationId,
  slug: "api-service",
  integrationConnectionId: "00000000-0000-4000-8000-000000000008",
  providerRepoId: "5001",
  owner: "acme",
  name: "api-service",
  defaultBranch: "main",
  activeProfileId: null,
  archivedAt: null,
  createdAt: STAMP,
  updatedAt: STAMP,
  version: 1,
};
const applicationRead = {
  id: task.applicationId,
  slug: "checkout",
  name: "Checkout",
  description: "The checkout service",
  archivedAt: null,
  createdAt: STAMP,
  updatedAt: STAMP,
  version: 1,
};
const repositoryRulesRead = {
  repositoryId: task.repositoryId,
  profileId: "00000000-0000-4000-8000-000000000007",
  profileRevision: 4,
  organizationRevision: 1,
  entries: [],
  supersededOverrides: [],
  digest: "a".repeat(64),
  repositoryVersion: 1,
  checkers: { state: "configured", unavailableRuleKeys: [] },
  providerProtection: { state: "unknown", reason: "not_checked" },
};
async function stubReadAt(page: Page, pathname: string, body: unknown) {
  await page.route(
    (url) => url.pathname === pathname,
    (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      return route.fulfill({ json: body });
    },
  );
}
async function stubEveryTaskRead(page: Page) {
  await quietRunControlsPage(page);
  await page.route(
    `**/v1/runs/${runId}/requests`,
    (route) => route.fulfill({ json: { requests: [] } }),
  );
  await page.route(
    "**/v1/runs/*/activity*",
    (route) => route.fulfill({ json: emptyPage }),
  );
  await page.route(
    "**/v1/tasks/*/target",
    (route) =>
      route.fulfill({
        status: 404,
        contentType: "application/problem+json",
        json: {
          type: "about:blank",
          title: "RESOURCE_NOT_FOUND",
          status: 404,
          code: "RESOURCE_NOT_FOUND",
          detail: "This task changes no file.",
          requestId: "00000000-0000-4000-8000-000000000110",
          traceId: "00000000-0000-4000-8000-000000000111",
          retryable: false,
        },
      }),
  );
  await page.route(
    "**/v1/workflow-presets*",
    (route) => route.fulfill({ json: emptyPage }),
  );
  await stubReadAt(
    page,
    `/v1/applications/${task.applicationId}`,
    applicationRead,
  );
  await stubReadAt(
    page,
    `/v1/repositories/${task.repositoryId}`,
    repositoryRead,
  );
  await stubReadAt(
    page,
    `/v1/repositories/${task.repositoryId}/rules`,
    repositoryRulesRead,
  );
  await stubReadAt(page, "/v1/repositories", {
    items: [repositoryRead],
    nextCursor: null,
  });
  await stubReadAt(page, "/v1/workers", emptyPage);
  await stubReadAt(page, "/v1/tasks", emptyPage);
  await stubReadAt(page, "/v1/plugin-pages", emptyPage);
  await stubReadAt(
    page,
    `/v1/organizations/${MOCK_ORGANIZATION_ID}/effective-access`,
    {
      organizationId: MOCK_ORGANIZATION_ID,
      role: "admin",
      capabilities: [],
    },
  );
}
const ERROR_BANNER_TEXTS = [
  "What you were asked did not load",
  "The plan, approvals or questions could not be loaded",
  "This proposal could not be loaded",
  "The conversation could not be loaded",
  "Bakery couldn't check whether this run opened a pull request",
  "Bakery couldn't refresh this run",
];
async function expectNoErrorBanner(page: Page) {
  await expect(page.getByRole("alert")).toHaveCount(0);
  for (const text of ERROR_BANNER_TEXTS) {
    await expect(page.getByText(text)).toHaveCount(0);
  }
}
const controlSnapshot = (terminal = false) => ({
  runId,
  actions: ["pause", "resume", "cancel", "interrupt"].map((action) => ({
    action,
    canRequest: !terminal,
    reason: terminal ? "already_terminal" : "allowed",
  })),
});
const controlProblem = (status: number, retryable = false) => ({
  type: "about:blank",
  title: status === 403 ? "Forbidden" : "Conflict",
  status,
  code: retryable
    ? "IDEMPOTENCY_IN_FLIGHT"
    : status === 403
    ? "AUTH_FORBIDDEN"
    : "STATE_CONFLICT",
  detail: "Control admission was rejected by the server.",
  requestId: "00000000-0000-4000-8000-000000000110",
  traceId: "00000000-0000-4000-8000-000000000111",
  retryable,
});

test.beforeEach(async ({ page }) => {
  await mockAuthenticatedSession(page);
  await page.route(
    `**/v1/runs/${runId}/controls`,
    (route) => route.fulfill({ json: controlSnapshot(true) }),
  );
  await page.route(
    "**/v1/artifacts?*",
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.route(
    "**/v1/sync*",
    (route) =>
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
      }),
  );
});

/** Collects every rejection no handler caught, in the page and its console. */
async function collectRejections(page: Page) {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.addInitScript(() => {
    const seen: string[] = [];
    (globalThis as unknown as { __rejections: string[] }).__rejections = seen;
    globalThis.addEventListener("unhandledrejection", (event) => {
      seen.push(String(event.reason));
    });
  });
  return {
    pageErrors,
    rejections: () =>
      page.evaluate(() =>
        (globalThis as unknown as { __rejections?: string[] }).__rejections ??
          []
      ),
  };
}

const organizationsProblem = (status: number, code: string) => ({
  status,
  contentType: "application/problem+json",
  body: JSON.stringify({
    type: "about:blank",
    title: code,
    status,
    code,
    detail: `Stubbed ${code}.`,
    requestId: "00000000-0000-4000-8000-000000000301",
    traceId: "00000000-0000-4000-8000-000000000302",
    retryable: false,
  }),
});

test.describe("tasks organization restore", () => {
  test.beforeEach(async ({ page }) => {
    await page.route(
      "**/v1/tasks?*",
      (route) => fulfillTasks(route, [task]),
    );
  });

  test("an aborted lookup on load is not an unhandled rejection", async ({ page }) => {
    const observed = await collectRejections(page);
    await page.goto("/tasks");
    await expect(
      page.getByTestId("task-list").getByRole("link", {
        name: "Authoritative task",
      }),
    )
      .toBeVisible();
    expect(await observed.rejections()).toEqual([]);
    expect(observed.pageErrors).toEqual([]);
  });

  test("leaving mid-lookup is not an unhandled rejection", async ({ page }) => {
    const observed = await collectRejections(page);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let lookups = 0;
    await page.route("**/v1/organizations", async (route) => {
      lookups += 1;
      await held;
      await route.fallback();
    });
    await page.goto("/tasks");
    await expect.poll(() => lookups).toBeGreaterThan(0);
    await revealShellNavigation(page);
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(page).toHaveURL(/\/settings/);
    const isOrganizations = (request: { url(): string }) =>
      new URL(request.url()).pathname === "/v1/organizations";
    const answered = Promise.race([
      page.waitForEvent("requestfinished", isOrganizations),
      page.waitForEvent("requestfailed", isOrganizations),
    ]);
    release();
    await answered;
    expect(await observed.rejections()).toEqual([]);
    expect(observed.pageErrors).toEqual([]);
  });

  // The organization lookup is the startup gate's (#343): until it answers,
  // no page content shows, and a failure is the gate's own state.
  test("a failed lookup is reported by the startup gate and Try again recovers the queue", async ({ page }) => {
    const observed = await collectRejections(page);
    let failing = true;
    await page.route(
      "**/v1/organizations",
      (route) =>
        failing
          ? route.fulfill(organizationsProblem(500, "INTERNAL_ERROR"))
          : route.fallback(),
    );
    await page.goto("/tasks");
    const gate = page.getByTestId("startup-error");
    await expect(gate).toContainText("Bakery could not load your organization");
    await expect(page.getByTestId("task-list"))
      .toHaveCount(0);
    failing = false;
    const taskRequest = page.waitForRequest((request) =>
      new URL(request.url()).pathname === "/v1/tasks"
    );
    await gate.getByRole("button", { name: "Try again", exact: true }).click();
    await taskRequest;
    await expect(
      page.getByTestId("task-list").getByRole("link", {
        name: "Authoritative task",
      }),
    )
      .toBeVisible();
    expect(await observed.rejections()).toEqual([]);
    expect(observed.pageErrors).toEqual([]);
  });

  test("an unreachable lookup reads as offline with Try again", async ({ page }) => {
    await page.route("**/v1/organizations", (route) => route.abort("failed"));
    await page.goto("/tasks");
    const gate = page.getByTestId("startup-error");
    await expect(gate).toContainText("You are offline");
    await expect(gate.getByRole("button", { name: "Try again", exact: true }))
      .toBeVisible();
  });

  test("a forbidden lookup says the account is turned off, offers Sign out and no Try again", async ({ page }) => {
    await page.route(
      "**/v1/organizations",
      (route) => route.fulfill(organizationsProblem(403, "AUTH_FORBIDDEN")),
    );
    await page.goto("/tasks");
    await expect(page.getByRole("heading", {
      name: "Your account is turned off",
    })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign out", exact: true }))
      .toBeVisible();
    await expect(page.getByRole("button", { name: "Try again", exact: true }))
      .toHaveCount(0);
    await expect(page.locator("h1")).toHaveCount(1);
    await still(page, "account-off");
    await expect(page.getByTestId("task-list"))
      .toHaveCount(0);
  });

  test("a failed lookup on a task is the startup gate's error, and Try again opens the task", async ({ page }) => {
    const observed = await collectRejections(page);
    let failing = true;
    await page.route(
      "**/v1/organizations",
      (route) =>
        failing
          ? route.fulfill(organizationsProblem(500, "INTERNAL_ERROR"))
          : route.fallback(),
    );
    await page.route(
      `**/v1/tasks/${id}`,
      (route) => route.fulfill({ json: task }),
    );
    await page.goto(`/tasks/${id}`);
    const gate = page.getByTestId("startup-error");
    await expect(gate).toContainText("Bakery could not load your organization");
    failing = false;
    await gate.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(page.getByText("Persisted description").first())
      .toBeVisible();
    expect(await observed.rejections()).toEqual([]);
    expect(observed.pageErrors).toEqual([]);
  });
});

const runStep = (page: Page, name: string) =>
  page.getByRole("list", { name: "Run steps" }).getByText(name, {
    exact: true,
  });

test("intercepted run view renders server current run and survives reload", async ({ page }) => {
  await page.route(
    "**/v1/tasks?*",
    (route) => fulfillTasks(route, [task]),
  );
  await page.route(
    `**/v1/tasks/${id}`,
    (route) => route.fulfill({ json: { ...task, currentRunId: runId } }),
  );
  await page.route(
    `**/v1/runs/${runId}`,
    (route) => route.fulfill({ json: run }),
  );
  await page.route(
    `**/v1/runs/${runId}/steps*`,
    (route) => route.fulfill({ json: { items: [step], nextCursor: null } }),
  );
  await page.route(
    "**/v1/sync*",
    (route) =>
      route.fulfill({
        json: {
          resourceState: {},
          highwater: "0",
          events: [],
          nextCursor: null,
          resetRequired: false,
        },
      }),
  );
  await page.goto("/tasks");
  await expect(page).toHaveTitle(/^Tasks · Bakery$/);
  await page.getByTestId("task-list").getByRole("link", { name: task.title })
    .click();
  await expect(page).toHaveTitle(new RegExp(`^${task.title} · `));
  // The run id is not on the page until Details is opened, and then it is short.
  await openRunTool(page);
  await expect(page.getByTestId("run-id-row")).toContainText(runId.slice(0, 8));
  await showRunSteps(page);
  await expect(runStep(page, "Publish")).toBeVisible();
  await page.reload();
  await openRunTool(page);
  await expect(page.getByTestId("run-id-row")).toContainText(runId.slice(0, 8));
  await showRunSteps(page);
  await expect(runStep(page, "Publish")).toBeVisible();
});

test("a queued run says why it waits and what to do", async ({ page }) => {
  let placementReason:
    | "no_machine_online"
    | "no_permitted_account"
    | undefined = "no_permitted_account";
  await mockControlReads(page, () => "queued");
  await page.route(`**/v1/runs/${runId}`, (route) =>
    route.fulfill({
      json: {
        ...run,
        status: "queued",
        startedAt: null,
        finishedAt: null,
        ...(placementReason ? { placementReason } : {}),
      },
    }));
  await quietTaskReads(page);
  await page.clock.install({ time: new Date("2026-01-01T00:00:30.000Z") });
  await page.goto(`/tasks/${id}`);

  await expect(
    page.getByText(
      "No online machine has a sign-in for this task's coding agent.",
    ),
  ).toBeVisible();
  await expect(page.getByText("Waiting", { exact: true })).toBeVisible();
  await still(page, "run-wait-no-sign-in");
  const signIn = page.getByRole("link", { name: "Sign in on a machine" });
  await expect(signIn).toHaveAttribute("href", "/machines");
  await expect(signIn).toHaveAttribute("target", "_blank");

  placementReason = "no_machine_online";
  await page.goto(`/tasks/${id}`);
  await expect(
    page.getByText("No machine that can run this task's agent is online."),
  ).toBeVisible();
  await still(page, "run-wait-no-machine");
  await expect(page.getByRole("link", { name: "Open Machines" }))
    .toBeVisible();

  placementReason = undefined;
  await page.clock.fastForward(16_000);
  await expect(page.getByText("Waiting for a machine to pick it up."))
    .toBeVisible();
  await still(page, "run-wait-queued");
  await page.clock.fastForward(134_000);
  await expect(
    page.getByText(
      "No machine has picked this up in 3 min. Bakery may be stuck.",
    ),
  ).toBeVisible();
  await expect(page.getByText("Stalled", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel and start again" }))
    .toBeVisible();
  await still(page, "run-wait-stalled");
});

const restartedRunId = "00000000-0000-4000-8000-000000000025";

async function openStalledRun(
  page: Page,
  presetId: string | undefined,
) {
  let status = "queued";
  let currentRunId = runId;
  const controlPosts: unknown[] = [];
  const runPosts: unknown[] = [];
  await mockControlReads(page, () => status);
  await page.route(`**/v1/runs/${runId}`, (route) =>
    route.fulfill({
      json: {
        ...run,
        ...(presetId === undefined ? {} : { presetId }),
        repositoryProfileId: "00000000-0000-4000-8000-000000000007",
        status,
        startedAt: null,
        finishedAt: status === "canceled" ? "2026-01-01T00:03:10.000Z" : null,
      },
    }));
  await page.route(`**/v1/runs/${restartedRunId}`, (route) =>
    route.fulfill({
      json: {
        ...run,
        id: restartedRunId,
        ...(presetId === undefined ? {} : { presetId }),
        repositoryProfileId: "00000000-0000-4000-8000-000000000007",
        status: "queued",
        startedAt: null,
        finishedAt: null,
        createdAt: "2026-01-01T00:03:20.000Z",
        budgetSummary: {
          ...run.budgetSummary,
          run: { ...run.budgetSummary.run, runId: restartedRunId },
        },
      },
    }));
  for (const each of [runId, restartedRunId]) {
    await page.route(
      `**/v1/runs/${each}/steps*`,
      (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
    );
  }
  await page.route(`**/v1/runs/${runId}/controls`, (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: controlSnapshot(status === "canceled") });
    }
    controlPosts.push(route.request().postDataJSON());
    status = "canceled";
    return route.fulfill({ json: { ...run, status: "running" } });
  });
  await page.route(
    `**/v1/runs/${restartedRunId}/controls`,
    (route) =>
      route.fulfill({ json: { ...controlSnapshot(), runId: restartedRunId } }),
  );
  await quietTaskReads(page);
  await page.route(
    `**/v1/tasks/${id}`,
    (route) =>
      route.fulfill({
        json: {
          ...task,
          currentRunId,
          repositoryProfileId: "00000000-0000-4000-8000-000000000007",
          repositoryProfileRevision: 1,
          repositoryProfileDigest: "c".repeat(64),
          baseSha: "a".repeat(40),
        },
      }),
  );
  await page.route(`**/v1/tasks/${id}/runs*`, (route) => {
    if (route.request().method() !== "POST") {
      return route.fulfill({ json: { items: [], nextCursor: null } });
    }
    runPosts.push(route.request().postDataJSON());
    currentRunId = restartedRunId;
    return route.fulfill({
      status: 201,
      json: {
        ...run,
        id: restartedRunId,
        repositoryProfileId: "00000000-0000-4000-8000-000000000007",
        status: "queued",
      },
    });
  });
  await page.route("**/v1/workflow-presets*", (route) =>
    route.fulfill({
      json: {
        items: [presetRead({
          id: "fixed-coding",
          revision: 2,
          digest: "a".repeat(64),
          nameKey: "workflowPresets.fixedCoding.name",
          steps: [{ id: "implement", uses: "harness.implement" }],
          defaultBudgetLimitUsd: "5.00",
          availability: {
            minimumBudgetLimitUsd: null,
            status: "ready",
            reasons: [],
          },
        })],
        nextCursor: null,
      },
    }));
  for (
    const pattern of [
      `**/v1/runs/*/activity*`,
      `**/v1/runs/*/route-continuations*`,
      "**/v1/sessions?*",
      "**/v1/output-streams?*",
      "**/v1/coordination-plans*",
    ]
  ) {
    await page.route(
      pattern,
      (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
    );
  }
  await page.route(`**/v1/runs/*/delivery`, (route) => {
    const deliveryRunId = new URL(route.request().url()).pathname.split("/")
      .at(-2) ?? runId;
    return route.fulfill({
      json: {
        runId: deliveryRunId,
        issue: null,
        run: {
          id: deliveryRunId,
          taskId: id,
          status: deliveryRunId === runId ? status : "queued",
        },
        candidate: null,
        checks: [],
        review: null,
        repairs: { tries: 0, remaining: 3, exhausted: false },
        mergeBlocked: false,
        missingEvidence: [],
        pullRequest: null,
        merge: { state: "none", mergedSha: null, attemptId: null },
        deployment: null,
        pendingApproval: null,
        allowedActions: [],
      },
    });
  });
  const failedReads: string[] = [];
  page.on("response", (response) => {
    const url = response.url();
    if (
      response.status() >= 400 &&
      (url.includes(runId) || url.includes(restartedRunId)) &&
      !url.endsWith("/target")
    ) {
      failedReads.push(url);
    }
  });
  await page.clock.install({ time: new Date("2026-01-01T00:03:00.000Z") });
  await page.goto(`/tasks/${id}`);
  await expect(page.getByText("Stalled", { exact: true })).toBeVisible();
  return { controlPosts, runPosts, failedReads };
}

test("Cancel and start again cancels the stalled run and starts a new run with the same workflow and settings", async ({ page }) => {
  const world = await openStalledRun(page, "fixed-coding");
  await still(page, "run-restart-stalled");
  await openRunActions(page);
  await expect(runAction(page, "Cancel and start again")).toBeVisible();
  await still(page, "run-restart-menu");
  await runAction(page, "Cancel and start again").click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Cancel and start again?");
  await expect(dialog).toContainText(
    "This run stops, and a new run of this task starts with the same workflow and settings.",
  );
  await still(page, "run-restart-confirm");
  await dialog.getByRole("button", { name: "Cancel and start again" }).click();
  await expect(page.locator('[data-restart="starting"]')).toHaveText(
    "Starting a new run with the same workflow and settings…",
  );
  await expect.poll(() => world.runPosts.length).toBe(1);
  expect(world.controlPosts).toEqual([{ action: "cancel" }]);
  expect(world.runPosts[0]).toEqual({
    presetId: "fixed-coding",
    repositoryProfileId: "00000000-0000-4000-8000-000000000007",
    executionMode: "repository",
    budgetLimitUsd: "10.00",
  });
  await expect(page.getByText("Waiting for a machine to pick it up."))
    .toBeVisible();
  await expect(page.getByText("Queued", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Start a run" }))
    .toHaveCount(0);
  await expect(page.getByText(/Server refresh failed/)).toHaveCount(0);
  expect(world.failedReads).toEqual([]);
  await still(page, "run-restart-new-run");
});

test("Cancel and start again asks for a workflow when the run has no preset to repeat", async ({ page }) => {
  const world = await openStalledRun(page, undefined);
  await page.getByRole("button", { name: "Cancel and start again" }).click();
  await page.getByRole("alertdialog").getByRole("button", {
    name: "Cancel and start again",
  }).click();
  await expect(page.getByRole("heading", { name: "Start a run" }))
    .toBeVisible();
  await expect(page.locator('[data-restart="prefilled"]')).toHaveText(
    "Bakery couldn't tell which workflow the last run used. Choose a workflow below, then start the run.",
  );
  expect(world.controlPosts).toEqual([{ action: "cancel" }]);
  expect(world.runPosts).toEqual([]);
  await still(page, "run-restart-prefilled");
  await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Fixed coding",
  });
  await expect(page.locator('[data-restart="prefilled"]')).toHaveText(
    "Bakery couldn't tell which workflow the last run used. Choose a workflow below, then start the run.",
  );
});

test("Cancel and start again says so when the cancel outcome is unknown", async ({ page }) => {
  await mockControlReads(page, () => "queued");
  await page.route(`**/v1/runs/${runId}`, (route) =>
    route.fulfill({
      json: { ...run, status: "queued", startedAt: null, finishedAt: null },
    }));
  await page.route(
    `**/v1/runs/${runId}/steps*`,
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.route(
    `**/v1/runs/${runId}/controls`,
    (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ json: controlSnapshot() })
        : route.abort("failed"),
  );
  await quietTaskReads(page);
  await page.clock.install({ time: new Date("2026-01-01T00:03:00.000Z") });
  await page.goto(`/tasks/${id}`);
  await page.getByRole("button", { name: "Cancel and start again" }).click();
  await page.getByRole("alertdialog").getByRole("button", {
    name: "Cancel and start again",
  }).click();
  await expect(
    page.getByText(
      "Bakery couldn't confirm the run stopped. Check the run before you start a new one.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Start a run" }))
    .toHaveCount(0);
});

test("intercepted duplicate sync event invalidates without duplicate step rows", async ({ page }) => {
  let syncCalls = 0;
  await page.route(
    "**/v1/tasks?*",
    (route) => fulfillTasks(route, [task]),
  );
  await page.route(
    `**/v1/tasks/${id}`,
    (route) => route.fulfill({ json: { ...task, currentRunId: runId } }),
  );
  await page.route(
    `**/v1/runs/${runId}`,
    (route) => route.fulfill({ json: run }),
  );
  await page.route(
    `**/v1/runs/${runId}/steps*`,
    (route) => route.fulfill({ json: { items: [step], nextCursor: null } }),
  );
  await page.route("**/v1/sync*", (route) => {
    syncCalls++;
    return route.fulfill({
      json: {
        resourceState: {},
        highwater: "1",
        events: [syncEvent],
        nextCursor: "cursor-1",
        resetRequired: false,
      },
    });
  });
  await page.goto("/tasks");
  await page.getByTestId("task-list").getByRole("link", { name: task.title })
    .click();
  await showRunSteps(page);
  await expect(runStep(page, "Publish")).toHaveCount(1);
  await page.evaluate(() => globalThis.dispatchEvent(new Event("online")));
  await expect.poll(() => syncCalls).toBeGreaterThan(1);
  await expect(runStep(page, "Publish")).toHaveCount(1);
});

test("background run and step transitions announce politely without moving focus", async ({ page }) => {
  let phase = 0;
  await page.route(
    `**/v1/tasks/${id}`,
    (route) => route.fulfill({ json: { ...task, currentRunId: runId } }),
  );
  await page.route(
    `**/v1/runs/${runId}`,
    (route) =>
      route.fulfill({
        json: { ...run, status: phase === 0 ? "running" : "completed" },
      }),
  );
  await page.route(
    `**/v1/runs/${runId}/steps*`,
    (route) =>
      route.fulfill({
        json: {
          items: [{
            ...step,
            status: phase === 0
              ? "running"
              : phase === 1
              ? "completed"
              : "failed",
          }],
          nextCursor: null,
        },
      }),
  );
  await page.route("**/v1/sync*", (route) => {
    const after = new URL(route.request().url()).searchParams.get("after");
    const cursor = `phase-${phase}`;
    return route.fulfill({
      json: {
        resourceState: {},
        highwater: String(phase),
        events: phase && after !== cursor
          ? [{
            ...syncEvent,
            id: `00000000-0000-4000-8000-00000000002${phase + 3}`,
            sequence: String(phase),
          }]
          : [],
        nextCursor: after === cursor ? null : cursor,
        resetRequired: false,
      },
    });
  });
  const summary = page.getByRole("status", { name: "Run updates" });
  await firstRender(
    () => page.goto(`/tasks/${id}`),
    (timeout) =>
      expect(summary).toHaveAttribute("aria-live", "polite", { timeout }),
  );
  await expect(summary).toHaveAttribute("aria-atomic", "true");
  await expect(summary).toHaveText("Current run: Running");
  await expect(runStep(page, "Publish")).toBeVisible();
  await summary.evaluate((element) =>
    element.setAttribute("data-persistent-probe", "original")
  );
  const focused = page.getByRole("link").first();
  await focused.focus();
  phase = 1;
  await page.evaluate(() => globalThis.dispatchEvent(new Event("online")));
  await expect(summary).toContainText("Current run: Completed");
  await expect(summary).toContainText(
    "Latest step update: publish — Completed",
  );
  await expect(focused).toBeFocused();
  phase = 2;
  await page.evaluate(() => globalThis.dispatchEvent(new Event("online")));
  await expect(summary).toContainText("Latest step update: publish — Failed");
  await expect(summary).toHaveAttribute("data-persistent-probe", "original");
  await expect(focused).toBeFocused();
});

test("intercepted wrong-run response suppresses child reads and controls", async ({ page }) => {
  let stepReads = 0;
  let controlReads = 0;
  page.on("request", (request) => {
    if (request.method() !== "GET") return;
    const path = new URL(request.url()).pathname;
    if (path === `/v1/runs/${runId}/steps`) stepReads += 1;
    if (path === `/v1/runs/${runId}/controls`) controlReads += 1;
  });
  await page.route(
    "**/v1/tasks?*",
    (route) => fulfillTasks(route, [task]),
  );
  await page.route(
    `**/v1/tasks/${id}`,
    (route) => route.fulfill({ json: { ...task, currentRunId: runId } }),
  );
  await page.route(
    `**/v1/runs/${runId}`,
    (route) =>
      route.fulfill({
        json: { ...run, taskId: "00000000-0000-4000-8000-000000000099" },
      }),
  );
  await page.route(
    "**/v1/sync*",
    (route) =>
      route.fulfill({
        json: {
          resourceState: {},
          highwater: "0",
          events: [],
          nextCursor: null,
          resetRequired: false,
        },
      }),
  );
  await page.goto("/tasks");
  await page.getByTestId("task-list").getByRole("link", { name: task.title })
    .click();
  await expect(
    page.getByRole("heading", {
      name: "This run could not be loaded.",
    }),
  ).toBeVisible();
  await expect(page.getByText(step.stepKey, { exact: true })).toHaveCount(0);
  expect(stepReads).toBe(0);
  expect(controlReads).toBe(0);
});

test("controls recover one uncertain intent and render completion over a replayed response", async ({ page }) => {
  let winner = "running";
  const requests: { key: string | undefined; body: unknown }[] = [];
  await mockControlReads(page, () => winner);
  await page.route(`**/v1/runs/${runId}/controls`, (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: controlSnapshot(winner === "completed") });
    }
    const headers = route.request().headers();
    expect(headers["bakery-organization-id"]).toBe(
      "00000000-0000-4000-8000-000000000003",
    );
    requests.push({
      key: headers["idempotency-key"],
      body: route.request().postDataJSON(),
    });
    winner = "completed";
    if (requests.length === 1) return route.abort("failed");
    // An idempotent replay may return an old admission snapshot. GET must win.
    return route.fulfill({ json: { ...run, status: "running" } });
  });
  await page.goto(`/tasks/${id}`);
  await cancelRun(page);
  const receipt = page.getByTestId("run-control-receipt");
  await expect(receipt).toContainText("Request outcome unknown.");
  const observedReceipts = timeline(page).locator('[data-scope="control"]');
  await expect(observedReceipts).toHaveCount(1);
  await expect(observedReceipts.first()).toContainText(
    "Cancellation requested",
  );
  await expect(observedReceipts.first()).toContainText(
    "Request outcome unknown.",
  );
  await expect(page.getByRole("status", { name: "Run updates" })).toHaveText(
    "Current run: Completed",
  );
  // The run finished, so the only entry left is the one that confirms what happened.
  await openRunActions(page);
  await expect(runAction(page, "Cancel run")).toHaveCount(0);
  await runAction(page, "Check again").click();
  await expect(receipt).toContainText("Bakery sent your request.");
  await expect(receipt).toContainText("once the machine acts on it");
  await expect(observedReceipts).toHaveCount(2);
  // The list is newest first.
  await expect(observedReceipts.first()).toContainText(
    "Bakery sent your request.",
  );
  await expect(observedReceipts.first()).toContainText(
    "once the machine acts on it",
  );
  await expect(observedReceipts.first()).not.toHaveAttribute("data-state");
  await expect(page.getByRole("status", { name: "Run updates" })).toHaveText(
    "Current run: Completed",
  );
  expect(requests).toHaveLength(2);
  expect(requests[0].key).toMatch(/^[0-9a-f-]{36}$/);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[0].body).toEqual({ action: "cancel" });
  // Answered and the run is over: there is nothing left to ask for.
  await expect(runActionsTrigger(page)).toHaveCount(0);
  await expect(page.getByRole("status", { name: "Run updates" })).not
    .toContainText("Canceled");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test("controls reject duplicate pending clicks and keep same intent through retryable conflict", async ({ page }) => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const keys: string[] = [];
  await mockControlReads(page, () => "running");
  await page.route(`**/v1/runs/${runId}/controls`, async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: controlSnapshot() });
    }
    keys.push(route.request().headers()["idempotency-key"]);
    if (keys.length === 1) {
      await wait;
      return route.fulfill({
        status: 409,
        contentType: "application/problem+json",
        json: controlProblem(409, true),
      });
    }
    return route.fulfill({ json: { ...run, status: "running" } });
  });
  await page.goto(`/tasks/${id}`);
  await openRunActions(page);
  const pause = runAction(page, "Pause run");
  await expect(pause).toBeEnabled();
  // Both clicks occur in one task, before a disabled React render can protect us.
  await pause.evaluate((element: HTMLButtonElement) => {
    element.click();
    element.click();
  });
  await expect.poll(() => keys.length).toBe(1);
  await expect(page.getByTestId("run-control-receipt"))
    .toContainText("Request pending.");
  release();
  await expect(page.getByTestId("run-control-receipt"))
    .toContainText("Request outcome unknown.");
  await chooseRunAction(page, "Check again");
  await expect(page.getByTestId("run-control-receipt"))
    .toContainText("Bakery sent your request.");
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  await expect(page.getByRole("status", { name: "Run updates" })).toHaveText(
    "Current run: Running",
  );
});

for (const status of [403, 409, 422]) {
  test(`controls show definitive ${status} receipt and refetch the winner`, async ({ page }) => {
    let winner = "running";
    let posts = 0;
    await mockControlReads(page, () => winner);
    await page.route(`**/v1/runs/${runId}/controls`, (route) => {
      if (route.request().method() === "GET") {
        return route.fulfill({ json: controlSnapshot(winner === "completed") });
      }
      posts++;
      winner = "completed";
      return route.fulfill({
        status,
        contentType: "application/problem+json",
        json: controlProblem(status),
      });
    });
    await page.goto(`/tasks/${id}`);
    await chooseRunAction(page, "Interrupt the agent");
    const receipt = page.getByTestId("run-control-receipt");
    await expect(receipt).toContainText(
      status === 403
        ? "not authorized"
        : status === 409
        ? "conflicted"
        : "rejected",
    );
    const observed = timeline(page).locator('[data-scope="control"]');
    await expect(observed).toHaveCount(1);
    await expect(observed).toContainText("Interrupt requested");
    await expect(observed).toContainText(
      status === 403
        ? "not authorized"
        : status === 409
        ? "conflicted"
        : "rejected",
    );
    await expect(page.getByRole("status", { name: "Run updates" })).toHaveText(
      "Current run: Completed",
    );
    // Answered, and the run is over: no menu, nothing to retry.
    await expect(runActionsTrigger(page)).toHaveCount(0);
    expect(posts).toBe(1);
  });
}

test("controls are capability gated, keyboard operable, and offline safe", async ({ page, context }) => {
  let posts = 0;
  let runStatus = "paused";
  await mockControlReads(page, () => runStatus);
  await quietRunControlsPage(page);
  await page.route(`**/v1/runs/${runId}/controls`, (route) => {
    if (route.request().method() !== "GET") {
      posts++;
      expect(route.request().postDataJSON()).toEqual({ action: "resume" });
      runStatus = "running";
      return route.fulfill({ json: { ...run, status: "running" } });
    }
    return route.fulfill({
      json: {
        runId,
        actions: controlSnapshot().actions.map((item) => ({
          ...item,
          canRequest: item.action === "resume",
          reason: item.action === "resume" ? "allowed" : "no_active_attempt",
        })),
      },
    });
  });
  await page.goto(`/tasks/${id}`);
  // A paused run shows Resume run as the one primary button; the server
  // allows nothing else, so there is no menu to open.
  const resume = page.getByRole("button", { name: "Resume run", exact: true });
  await expect(resume).toBeEnabled();
  await expect(runActionsTrigger(page)).toHaveCount(0);
  // Offline, nothing can be sent, so the button is not offered at all.
  await context.setOffline(true);
  await expect(resume).toHaveCount(0);
  expect(posts).toBe(0);
  await context.setOffline(false);
  await expect(resume).toBeEnabled();
  await still(page, "run-controls-before-request");
  await resume.focus();
  await resume.press("Enter");
  await expect(page.getByTestId("run-control-receipt"))
    .toContainText("Bakery sent your request.");
  await still(page, "run-controls-after-request");
  expect(posts).toBe(1);
  await expect(page.getByRole("status", { name: "Run updates" })).toHaveText(
    "Current run: Running",
  );
  await expect(resume).toHaveCount(0);
});

test("a waiting run offers cancel only and cancels from the run view", async ({ page }) => {
  let status = "running";
  const posts: unknown[] = [];
  await mockControlReads(page, () => status);
  await stubEveryTaskRead(page);
  await page.route(`**/v1/runs/${runId}/controls`, (route) => {
    if (route.request().method() !== "GET") {
      posts.push(route.request().postDataJSON());
      status = "canceled";
      return route.fulfill({ json: { ...run, status } });
    }
    const terminal = status === "canceled";
    return route.fulfill({
      json: {
        runId,
        actions: ["pause", "resume", "cancel", "interrupt"].map((action) => ({
          action,
          canRequest: !terminal && action === "cancel",
          reason: terminal
            ? "already_terminal"
            : action === "cancel"
            ? "allowed"
            : "no_active_attempt",
        })),
      },
    });
  });
  await page.goto(`/tasks/${id}`);
  // Only what the server allows is listed: no faded Pause, Resume or Interrupt.
  await openRunActions(page);
  await expect(runAction(page, "Cancel run")).toBeEnabled();
  await expect(runAction(page, "Cancel run")).toHaveAttribute(
    "data-variant",
    "destructive",
  );
  for (const name of ["Pause run", "Resume run", "Interrupt the agent"]) {
    await expect(runAction(page, name)).toHaveCount(0);
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(
      0,
    );
  }
  await runAction(page, "Cancel run").click();
  // Cancel asks first; keeping the run sends nothing.
  await page.getByRole("alertdialog").getByRole("button", {
    name: "Keep running",
    exact: true,
  }).click();
  expect(posts).toEqual([]);
  await cancelRun(page);
  await expect(page.getByTestId("run-control-receipt"))
    .toContainText("Bakery canceled this run.");
  await expect(page.getByTestId("run-control-receipt")).not
    .toContainText("Bakery sent your request");
  expect(posts).toEqual([{ action: "cancel" }]);
  await expect(page.getByRole("status", { name: "Run updates" })).toHaveText(
    "Current run: Canceled",
  );
  await expect(runActionsTrigger(page)).toHaveCount(0);
  await expectNoErrorBanner(page);
  await still(page, "cancel-done");
});

test("a refused cancel on a running run says it kept going", async ({ page }) => {
  let posts = 0;
  await mockControlReads(page, () => "running");
  await stubEveryTaskRead(page);
  await page.route(`**/v1/runs/${runId}/controls`, (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: controlSnapshot() });
    }
    posts++;
    return route.fulfill({
      status: 409,
      contentType: "application/problem+json",
      json: controlProblem(409),
    });
  });
  await page.goto(`/tasks/${id}`);
  await cancelRun(page);
  await expect(page.getByTestId("run-control-receipt")).toContainText(
    "Bakery couldn't cancel this run, so it kept going.",
  );
  await expect(page.getByTestId("run-control-receipt")).not.toContainText(
    "already finished",
  );
  await expect(page.getByTestId("run-control-receipt")).not.toContainText(
    "how it really ended",
  );
  await expect(page.getByRole("status", { name: "Run updates" })).toHaveText(
    "Current run: Running",
  );
  expect(posts).toBe(1);
  await expectNoErrorBanner(page);
  await still(page, "cancel-refused-running");
});

test("controls preserve uncertain receipt through a failed parent task refresh", async ({ page }) => {
  let failedTask = false;
  const keys: string[] = [];
  await mockControlReads(page, () => "running");
  await page.route(
    `**/v1/tasks/${id}`,
    (route) =>
      failedTask
        ? route.fulfill({ status: 500, json: {} })
        : route.fulfill({ json: { ...task, currentRunId: runId } }),
  );
  await page.route(`**/v1/runs/${runId}/controls`, (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: controlSnapshot() });
    }
    keys.push(route.request().headers()["idempotency-key"]);
    if (keys.length === 1) {
      failedTask = true;
      return route.abort("failed");
    }
    return route.fulfill({ json: { ...run, status: "running" } });
  });
  await page.goto(`/tasks/${id}`);
  await cancelRun(page);
  await expect(page.getByTestId("run-control-receipt"))
    .toContainText("Request outcome unknown.");
  // While the task could not be refreshed nothing can be sent: no menu.
  await expect(runActionsTrigger(page)).toHaveCount(0);
  failedTask = false;
  await page.locator('[data-slot="alert"]', {
    hasText: "This task could not be refreshed.",
  }).getByRole("button", { name: "Try again", exact: true }).click();
  await openRunActions(page);
  await expect(runAction(page, "Check again")).toBeEnabled();
  await runAction(page, "Check again").click();
  await expect(page.getByTestId("run-control-receipt"))
    .toContainText("Bakery sent your request.");
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
});

/**
 * Session detail (paper-session structure): the run timeline is built from
 * server run, step and error records only, and the artifact pane reads the
 * task's artifact through the extract endpoint.
 */
const stepOf = (
  stepKey: string,
  status: string,
  extra: Record<string, unknown> = {},
) => ({
  ...step,
  id: `00000000-0000-4000-8000-0000000001${stepKey === "brief" ? "01" : "02"}`,
  stepKey,
  status,
  ...extra,
});
const harnessFault = {
  type: "about:blank",
  title: "Deterministic executor cannot produce action evidence",
  status: 501,
  code: "DETERMINISTIC_EVIDENCE_UNAVAILABLE",
  retryable: false,
};

async function mockSession(
  page: Page,
  options: {
    runStatus: string;
    steps: unknown[];
    finishedAt?: string | null;
    capabilities?: unknown;
    workflowStop?: { stepId: string; reason: string };
    endReason?: { code: string; stepKey?: string; stepOutcome?: string };
    stage?: "plan" | "implement" | "review";
  },
) {
  await mockControlReads(page, () => options.runStatus);
  await page.route(
    `**/v1/runs/${runId}`,
    (route) =>
      route.fulfill({
        json: {
          ...run,
          status: options.runStatus,
          finishedAt: options.finishedAt ?? null,
          workflowStop: options.workflowStop ?? null,
          endReason: options.endReason ?? null,
          ...(options.stage === undefined ? {} : { stage: options.stage }),
        },
      }),
  );
  await page.route(
    `**/v1/runs/${runId}/steps*`,
    (route) =>
      route.fulfill({ json: { items: options.steps, nextCursor: null } }),
  );
  await page.route(
    `**/v1/runs/${runId}/controls`,
    (route) =>
      route.fulfill({
        json: options.capabilities ?? controlSnapshot(
          ["completed", "failed", "canceled", "blocked"].includes(
            options.runStatus,
          ),
        ),
      }),
  );
}

const timeline = (page: Page) =>
  page.getByRole("list", { name: "Run steps", exact: true });

test("timeline shows a queued run from the server record only", async ({ page }) => {
  await mockSession(page, { runStatus: "queued", steps: [] });
  await page.clock.setFixedTime(new Date("2026-01-01T00:00:30.000Z"));
  await page.goto(`/tasks/${id}`);
  // The run line says it once; a run with no steps draws no empty step list.
  await expect(timeline(page)).toHaveCount(0);
  await expect(page.getByText("Waiting for a machine to pick it up."))
    .toBeVisible();
  await expect(page.getByText("No steps have been recorded.")).toHaveCount(0);
  await expect(page.getByRole("status", { name: "Run updates" })).toHaveText(
    "Current run: Queued",
  );
});

test("a blocked run says why, stays blocked and offers no controls", async ({ page }) => {
  await mockSession(page, { runStatus: "blocked", steps: [] });
  await page.goto(`/tasks/${id}`);
  await expect(timeline(page)).toHaveCount(0);
  await expect(
    page.getByText("This run is waiting for another task to finish."),
  )
    .toBeVisible();
  await expect(page.getByRole("status", { name: "Run updates" })).toHaveText(
    "Current run: Blocked",
  );
  await expect(runActionsTrigger(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Resume run", exact: true }))
    .toHaveCount(0);
  // It does not turn into a running or terminal row by itself.
  await expect(page.getByText(/Run (completed|failed|canceled)/))
    .toHaveCount(0);
});

test("a built-in preset run names its steps plainly, repair round included", async ({ page }) => {
  const keys = [
    "flow.brief",
    "flow.implement",
    "flow.check",
    "flow.review",
    "repair@1.repair_implement",
    "repair@1.repair_check",
    "repair@1.repair_review",
  ];
  await mockSession(page, {
    runStatus: "running",
    steps: keys.map((stepKey, index) =>
      stepOf(
        stepKey,
        index === keys.length - 1 ? "running" : "completed",
        {
          id: `00000000-0000-4000-8000-00000000020${index}`,
          ...(index === keys.length - 1 ? { finishedAt: null } : {}),
          ...(stepKey.startsWith("repair@")
            ? { passes: [{ loop: "repeat", pass: 1, max: 3 }] }
            : {}),
        },
      )
    ),
  });
  await page.goto(`/tasks/${id}`);
  const names = [
    "Write task brief",
    "Implement",
    "Check",
    "Review",
    "Fix findings · round 1",
    "Check again · round 1",
    "Review again · round 1",
  ];
  await expect(timeline(page).getByRole("listitem").locator("strong"))
    .toHaveText([...names].reverse());
  await openRunTool(page);
  await expect(
    page.getByRole("combobox", { name: "Step" }).locator("option"),
  ).toHaveText(names);
});

test("a running run shows step progress without a terminal row", async ({ page }) => {
  await mockSession(page, {
    runStatus: "running",
    steps: [
      stepOf("brief", "completed"),
      stepOf("implement", "running", { finishedAt: null }),
    ],
  });
  await page.goto(`/tasks/${id}`);
  // Newest first: the step being worked on is the top row. The run itself is
  // not a row: the badge says it once.
  const items = timeline(page).getByRole("listitem");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText("Implement");
  await expect(items.nth(0)).toContainText("Running");
  await expect(items.nth(1)).toContainText("Write task brief");
  await expect(items.nth(1)).toContainText("Completed");
  await expect(
    timeline(page).getByText(/Run (queued|completed|failed|canceled)/),
  )
    .toHaveCount(0);
});

test("a completed run lists its steps only and says how it went on the run line", async ({ page }) => {
  await mockSession(page, {
    runStatus: "completed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [stepOf("brief", "completed"), stepOf("implement", "completed")],
  });
  await page.goto(`/tasks/${id}`);
  await showRunSteps(page);
  const items = timeline(page).getByRole("listitem");
  await expect(items).toHaveCount(2);
  await expect(items.first()).toContainText("Implement");
  await expect(timeline(page).getByText("Run completed")).toHaveCount(0);
  await expect(page.getByText("2 steps in 59 s", { exact: true }))
    .toBeVisible();
});

test("a failed implement step shows the honest no-harness copy", async ({ page }) => {
  await mockSession(page, {
    runStatus: "failed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [
      stepOf("brief", "completed"),
      stepOf("implement", "failed", { error: harnessFault }),
    ],
  });
  await page.goto(`/tasks/${id}`);
  const items = timeline(page).getByRole("listitem");
  // Newest first: the failed step with the reason, then the step before it.
  await expect(items).toHaveCount(2);
  await expect(items.first()).toContainText(
    "No coding agent is installed on this machine yet.",
  );
  await expect(timeline(page).getByText("Run failed")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toBeVisible();
  await expect(page.getByText("Run completed")).toHaveCount(0);
});

test("a failed step with another fault does not claim the harness is missing", async ({ page }) => {
  await mockSession(page, {
    runStatus: "failed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [
      stepOf("brief", "completed"),
      stepOf("implement", "failed", { error: { code: "WORKER_LOST" } }),
    ],
  });
  await page.goto(`/tasks/${id}`);
  await expect(timeline(page).getByRole("listitem").first()).toContainText(
    "Failed",
  );
  await expect(page.getByText("No coding agent")).toHaveCount(0);
});

test("a run failed by the budget cap names the reason", async ({ page }) => {
  await mockSession(page, {
    runStatus: "failed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [
      stepOf("brief", "completed"),
      stepOf("implement", "failed", {
        error: {
          code: "BUDGET_CAP_EXCEEDED",
          message: "The run budget cannot cover this step's model reservation.",
        },
      }),
    ],
  });
  await page.goto(`/tasks/${id}`);
  await expect(timeline(page).getByRole("listitem").first()).toContainText(
    "The run budget cannot cover this step's model reservation. Start a new run with a higher budget limit.",
  );
  await expect(timeline(page).getByText("Run failed")).toHaveCount(0);
  await expect(page.getByText("No coding agent")).toHaveCount(0);
});

test("a canceled run says when on the run line and adds no row of its own", async ({ page }) => {
  await mockSession(page, {
    runStatus: "canceled",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [stepOf("brief", "completed")],
  });
  await page.goto(`/tasks/${id}`);
  await expect(timeline(page).getByRole("listitem")).toHaveCount(1);
  await expect(timeline(page).getByText("Run canceled")).toHaveCount(0);
  await expect(page.getByText(/^Canceled .+\.$/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toBeVisible();
});

test("a run a workflow stopped says Stopped, why, and which step did it (#429)", async ({ page }) => {
  const reason =
    "The plan has too many phases. Deliver: small change builds one, so start a new run with Deliver: outlined change.";
  const stopping = stepOf("implement", "completed", {
    stepKey: "plan_size.stop_before_building",
    createdAt: "2026-01-01T00:00:04.000Z",
    finishedAt: "2026-01-01T00:00:05.000Z",
  });
  await mockSession(page, {
    runStatus: "canceled",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [stepOf("brief", "completed"), stopping],
    workflowStop: { stepId: stopping.id, reason },
    stage: "plan",
  });
  await page.goto(`/tasks/${id}`);
  const status = page.locator('[data-ui-region="task-status"]');
  await expect(status).toHaveText("Plan · Stopped");
  await expect(status).toHaveAttribute("data-status", "stopped");
  const notice = page.locator('[data-ui-region="run-stopped"]');
  await expect(notice).toHaveText(reason);
  await expect(page.getByText("Run stopped", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Stopped", { exact: true })).toHaveCount(1);
  await expect(page.getByRole("status", { name: "Run updates" })).toHaveText(
    "Current run: Stopped",
  );
  const stoppedRow = timeline(page).getByRole("listitem").filter({
    hasText: "Stopped the run",
  });
  await expect(stoppedRow).toHaveCount(1);
  await expect(stoppedRow).toContainText("Check the plan has one phase");
  await expect(stoppedRow).not.toContainText("Completed");
  const startNew = page.getByRole("button", { name: "Start a new run" });
  await expect(startNew).toBeEnabled();
  expect(
    await startNew.evaluate(
      (button, stopped) =>
        button.getBoundingClientRect().y -
        stopped!.getBoundingClientRect().y,
      await notice.elementHandle(),
    ),
  ).toBeGreaterThan(0);
  await expect(page.getByText("No plan yet")).toHaveCount(0);
  await expect(page.getByText(/^Canceled .+\.$/)).toHaveCount(0);
  await expect(page.getByText("Canceled", { exact: true })).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test("a failed run names the step that failed and stopped it (#2054)", async ({ page }) => {
  await quietTaskReads(page);
  await mockSession(page, {
    runStatus: "failed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [stepOf("brief", "completed"), stepOf("implement", "failed")],
    endReason: {
      code: "step_halted",
      stepKey: "build_result.stop_on_a_failed_phase",
      stepOutcome: "failed",
    },
  });
  await page.goto(`/tasks/${id}`);
  await expect(page.locator('[data-placement="end-reason"]')).toHaveText(
    "Why it failed: Implement failed and stopped the run",
  );
});

test("a run failed because its check could not run says so and that it can be retried (#2147)", async ({ page }) => {
  await quietTaskReads(page);
  await mockSession(page, {
    runStatus: "failed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [stepOf("brief", "completed"), stepOf("implement", "failed")],
    endReason: {
      code: "check_not_run",
      stepKey: "phases@1.build_the_phase",
      stepOutcome: "failed",
    },
  });
  await page.goto(`/tasks/${id}`);
  await expect(page.locator('[data-placement="end-reason"]')).toHaveText(
    "Why it failed: Implement could not run, so the run failed and can be retried from that step",
  );
});

test("a run whose fix step got no findings after a blocking review says so (#2175)", async ({ page }) => {
  await quietTaskReads(page);
  await mockSession(page, {
    runStatus: "failed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [stepOf("brief", "completed"), stepOf("implement", "completed")],
    endReason: {
      code: "repair_findings_missing",
      stepKey: "verification_fix@3.fix_the_verification_findings",
    },
  });
  await page.goto(`/tasks/${id}`);
  await expect(page.locator('[data-placement="end-reason"]')).toHaveText(
    "Why it failed: a fix step was given no findings although the last review asked for changes, so it would have changed nothing",
  );
});

test("a canceled run names the step whose cancel stopped it (#2054)", async ({ page }) => {
  await quietTaskReads(page);
  await mockSession(page, {
    runStatus: "canceled",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [stepOf("brief", "canceled")],
    endReason: {
      code: "step_halted",
      stepKey: "brief",
      stepOutcome: "canceled",
    },
  });
  await page.goto(`/tasks/${id}`);
  await expect(page.locator('[data-placement="end-reason"]')).toHaveText(
    "Why it was canceled: Write task brief was canceled, so the run stopped",
  );
});

for (const subject of ["plan", "outline"] as const) {
  test(`a run stopped by its ${subject} review says nothing was built and names the check (#429)`, async ({ page, isMobile }) => {
    await page.setViewportSize(
      isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    );
    const reason =
      `The ${subject} needs changes. The review asked for them, so nothing was built. Read the review, then start a new run.`;
    const stopping = stepOf("implement", "completed", {
      stepKey: `${subject}_review_verdict.stop_on_${subject}_review`,
      createdAt: "2026-01-01T00:00:04.000Z",
      finishedAt: "2026-01-01T00:00:05.000Z",
    });
    await quietTaskReads(page);
    await mockSession(page, {
      runStatus: "canceled",
      finishedAt: "2026-01-01T00:01:00.000Z",
      steps: [stepOf("brief", "completed"), stopping],
      workflowStop: { stepId: stopping.id, reason },
      stage: "plan",
    });
    await page.goto(`/tasks/${id}`);
    await expect(page.locator('[data-ui-region="run-stopped"]'))
      .toHaveText(reason);
    await expect(
      timeline(page).getByRole("listitem").filter({
        hasText: "Stopped the run",
      }),
    ).toContainText(`Check the ${subject} review`);
    const startNew = page.getByRole("button", { name: "Start a new run" });
    await expect(startNew).toBeEnabled();
    await still(page, `${subject}-review-stop`);
    await startNew.click();
    await expect(page.getByRole("heading", { name: "Start a run" }))
      .toBeVisible();
    await expect(startNew).toHaveCount(0);
  });
}

test("a run stopped because a phase did not finish building says so and names the check (#429)", async ({ page, isMobile }) => {
  await page.setViewportSize(
    isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
  );
  const reason =
    "A phase didn't build. Bakery didn't check the change, so read the failed step, then start a new run.";
  const stopping = stepOf("implement", "completed", {
    stepKey: "build_result.stop_on_a_failed_phase",
    createdAt: "2026-01-01T00:00:04.000Z",
    finishedAt: "2026-01-01T00:00:05.000Z",
  });
  await quietTaskReads(page);
  await mockSession(page, {
    runStatus: "canceled",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [stepOf("brief", "completed"), stopping],
    workflowStop: { stepId: stopping.id, reason },
    stage: "implement",
  });
  await page.goto(`/tasks/${id}`);
  await expect(page.locator('[data-ui-region="run-stopped"]')).toHaveText(
    reason,
  );
  await expect(
    timeline(page).getByRole("listitem").filter({
      hasText: "Stopped the run",
    }),
  ).toContainText("Check every phase was built");
  await expect(page.locator('[data-ui-region="task-status"]')).toHaveText(
    "Implement · Stopped",
  );
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toBeEnabled();
  await still(page, "phase-failed-stop");
});

test("a run that ran out of working time says so in a title and names the limit (#429)", async ({ page, isMobile }) => {
  await page.setViewportSize(
    isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
  );
  const reason =
    "The run ran out of working time. It had 4 days, not counting time spent waiting for a person. Start a new run to carry on.";
  const stopping = stepOf("implement", "completed", {
    stepKey: "build_result.build",
    createdAt: "2026-01-01T00:00:04.000Z",
    finishedAt: "2026-01-01T00:00:05.000Z",
  });
  await quietTaskReads(page);
  await mockSession(page, {
    runStatus: "canceled",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [stepOf("brief", "completed"), stopping],
    workflowStop: { stepId: stopping.id, reason },
    stage: "implement",
  });
  await page.goto(`/tasks/${id}`);
  const notice = page.locator('[data-ui-region="run-stopped"]');
  await expect(notice.getByText("The run ran out of working time", {
    exact: true,
  })).toBeVisible();
  await expect(notice).toContainText(
    "It had 4 days, not counting time spent waiting for a person. Start a new run to carry on.",
  );
  await expect(page.getByText("Stopped", { exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toBeEnabled();
  await still(page, "working-time-stop");
});

test("a step that ran past its time limit says so, and its row keeps only its badge (#429)", async ({ page, isMobile }) => {
  await page.setViewportSize(
    isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
  );
  const reason =
    "A step ran past its time limit. Build had 2 hours, so Bakery stopped the run. Read the step, then start a new run.";
  const stopping = stepOf("implement", "running", {
    stepKey: "build_result.build",
    createdAt: "2026-01-01T00:00:04.000Z",
  });
  await quietTaskReads(page);
  await mockSession(page, {
    runStatus: "canceled",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [stepOf("brief", "completed"), stopping],
    workflowStop: { stepId: stopping.id, reason },
    stage: "implement",
  });
  await page.goto(`/tasks/${id}`);
  const notice = page.locator('[data-ui-region="run-stopped"]');
  await expect(notice.getByText("A step ran past its time limit", {
    exact: true,
  })).toBeVisible();
  await expect(notice).toContainText(
    "Build had 2 hours, so Bakery stopped the run. Read the step, then start a new run.",
  );
  const stepRow = timeline(page).getByRole("listitem").filter({
    hasText: "Build",
  });
  await expect(stepRow).toHaveCount(1);
  await expect(stepRow).not.toContainText("Stopped the run");
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toBeEnabled();
  await still(page, "step-time-stop");
});

for (
  const [status, stage, words, word] of [
    ["failed", "implement", "Implement · Failed", "failed"],
    ["canceled", "implement", "Implement · Canceled", "canceled"],
    ["needs_human", "review", "Review · Stopped", "stopped"],
  ] as const
) {
  test(`a ${status} run's status says how it ended where it ended (#429)`, async ({ page }) => {
    await mockSession(page, {
      runStatus: status,
      finishedAt: "2026-01-01T00:01:00.000Z",
      steps: [stepOf("brief", "completed")],
      stage,
    });
    await page.goto(`/tasks/${id}`);
    const line = page.locator('[data-ui-region="task-status"]');
    await expect(line).toHaveText(words);
    await expect(line).toHaveAttribute("data-status", word);
  });
}

test("a run that failed after Review passed names the failed step in the status (#1989)", async ({ page }) => {
  await mockSession(page, {
    runStatus: "failed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [
      stepOf("review", "completed", {
        id: "00000000-0000-4000-8000-000000000301",
      }),
      stepOf("build", "failed", {
        id: "00000000-0000-4000-8000-000000000302",
      }),
    ],
    stage: "review",
  });
  await page.goto(`/tasks/${id}`);
  const line = page.locator('[data-ui-region="task-status"]');
  await expect(line).toHaveText("Build · Failed");
  await expect(line).toHaveAttribute("data-status", "failed");
});

test("a run whose PR description step failed after Review passed names PR description in the status (#1989)", async ({ page }) => {
  await mockSession(page, {
    runStatus: "failed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [
      stepOf("review", "completed", {
        id: "00000000-0000-4000-8000-000000000311",
      }),
      stepOf("pr_description", "failed", {
        id: "00000000-0000-4000-8000-000000000312",
      }),
    ],
    stage: "review",
  });
  await page.goto(`/tasks/${id}`);
  const line = page.locator('[data-ui-region="task-status"]');
  await expect(line).toHaveText("PR description · Failed");
  await expect(line).toHaveAttribute("data-status", "failed");
});

test("a run whose early failure was retried names the latest failed step in the status (#1989)", async ({ page }) => {
  await mockSession(page, {
    runStatus: "failed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [
      stepOf("build", "failed", {
        id: "00000000-0000-4000-8000-000000000321",
      }),
      stepOf("review", "completed", {
        id: "00000000-0000-4000-8000-000000000322",
      }),
      stepOf("pr_description", "failed", {
        id: "00000000-0000-4000-8000-000000000323",
      }),
    ],
    stage: "review",
  });
  await page.goto(`/tasks/${id}`);
  await expect(page.locator('[data-ui-region="task-status"]')).toHaveText(
    "PR description · Failed",
  );
});

test("a failed step past the first page of steps still names the status (#1989)", async ({ page }) => {
  await mockSession(page, {
    runStatus: "failed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [],
    stage: "review",
  });
  const firstPage = Array.from(
    { length: 25 },
    (_, index) =>
      stepOf("review", "completed", {
        id: `00000000-0000-4000-8000-000000000${String(400 + index)}`,
        iteration: index + 1,
      }),
  );
  await page.route(
    `**/v1/runs/${runId}/steps*`,
    (route) =>
      new URL(route.request().url()).searchParams.size > 0 &&
        [...new URL(route.request().url()).searchParams.values()].includes(
          "page-2",
        )
        ? route.fulfill({
          json: {
            items: [
              stepOf("pr_description", "failed", {
                id: "00000000-0000-4000-8000-000000000499",
              }),
            ],
            nextCursor: null,
          },
        })
        : route.fulfill({ json: { items: firstPage, nextCursor: "page-2" } }),
  );
  await page.goto(`/tasks/${id}`);
  await expect(page.locator('[data-ui-region="task-status"]')).toHaveText(
    "PR description · Failed",
  );
});

test("a stopped task's failed run reads Stopped in the status (#429)", async ({ page }) => {
  await mockSession(page, {
    runStatus: "failed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [stepOf("brief", "completed")],
    stage: "plan",
  });
  await page.route(
    `**/v1/tasks/${id}`,
    (route) =>
      route.fulfill({
        json: { ...task, currentRunId: runId, status: "failed", stopped: true },
      }),
  );
  await page.goto(`/tasks/${id}`);
  await expect(page.locator('[data-ui-region="task-status"]')).toHaveText(
    "Plan · Stopped",
  );
});

test("a phase review's row says its round and time, and every reviewer's row says it was reviewed fresh (#429)", async ({ page, isMobile }) => {
  const ago = (seconds: number) =>
    new Date(Date.now() - seconds * 1000).toISOString();
  const phase = { number: 2, total: 2, title: "Show retries" };
  const reviewOf = (
    n: number,
    stepKey: string,
    status: string,
    extra: Record<string, unknown>,
  ) =>
    stepOf(stepKey, status, {
      id: `00000000-0000-4000-8000-00000000020${n}`,
      createdAt: `2026-01-01T00:00:0${n}.000Z`,
      ...extra,
    });
  const fresh = "Reviewed in a fresh session that didn't see how it was built.";
  await quietTaskReads(page);
  await mockSession(page, {
    runStatus: "running",
    finishedAt: null,
    steps: [
      reviewOf(1, "outline_check", "completed", { review: {} }),
      reviewOf(2, "phases@1.review_the_fix", "completed", {
        finishedAt: "2026-01-01T00:03:00.000Z",
        passes: [{ loop: "forEach", pass: 1, max: 2, phase }],
        review: {
          phaseRound: {
            round: 2,
            maxRounds: 4,
            startedAt: "2026-01-01T00:00:00.000Z",
            passed: true,
          },
        },
      }),
      reviewOf(3, "phases@2.repair@1.repair_review", "running", {
        finishedAt: null,
        passes: [
          { loop: "forEach", pass: 2, max: 2, phase },
          { loop: "repeat", pass: 1, max: 3 },
        ],
        review: {
          phaseRound: {
            round: 1,
            maxRounds: 4,
            startedAt: ago(125),
            passed: false,
          },
        },
      }),
      reviewOf(4, "implement", "completed", {}),
    ],
  });
  await page.goto(`/tasks/${id}`);
  await showRunStepDetails(page);
  const rows = timeline(page).getByRole("listitem");
  const reviewing = rows.filter({ hasText: "Reviewing" });
  await expect(reviewing).toHaveCount(1);
  await expect(reviewing).toContainText("Round 1 of 4");
  await expect(reviewing).toContainText("Repair review");
  await expect(reviewing).not.toContainText("· round");
  await expect(reviewing).not.toContainText("· review");
  await expect(reviewing).not.toContainText("Running");
  await expect(reviewing).toContainText(/2 min \d+ s/);
  await expect(reviewing).toContainText(fresh);
  const passed = rows.filter({ hasText: "Passed after" });
  await expect(passed).toHaveCount(1);
  await expect(passed).toContainText("Passed after 2 rounds, 3 min 0 s.");
  await expect(passed).toContainText(fresh);
  await expect(passed).not.toContainText("Round 2 of 4");
  await expect(rows.filter({ hasText: fresh })).toHaveCount(3);
  await expect(rows.filter({ hasText: /Round \d/ })).toHaveCount(1);
  if (isMobile) {
    const planCard = page.locator('details[data-ui-region="plan-card"]');
    if (await planCard.getAttribute("open") === null) {
      await planCard.locator("summary").click();
    }
    await expect(page.getByText("No plan yet")).toBeVisible();
  }
  await expect(page.getByText("No plan to approve")).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test("two review rounds of one phase stay apart in the Step list while each row counts its round once (#429)", async ({ page }) => {
  const phase = { number: 2, total: 2, title: "Show retries" };
  const round = (pass: number, status: string) =>
    stepOf(`phases@2.repair@${pass}.repair_review`, status, {
      id: `00000000-0000-4000-8000-00000000021${pass}`,
      createdAt: `2026-01-01T00:00:0${pass}.000Z`,
      passes: [
        { loop: "forEach", pass: 2, max: 2, phase },
        { loop: "repeat", pass, max: 3 },
      ],
      review: {
        phaseRound: {
          round: pass + 1,
          maxRounds: 4,
          startedAt: "2026-01-01T00:00:00.000Z",
          passed: false,
        },
      },
    });
  await mockSession(page, {
    runStatus: "running",
    finishedAt: null,
    steps: [round(1, "completed"), round(2, "completed")],
  });
  await page.goto(`/tasks/${id}`);
  await openRunTool(page);
  await expect(
    page.getByRole("combobox", { name: "Step" }).locator("option"),
  ).toHaveText([
    "Repair review · phase 2 of 2 · review 2",
    "Repair review · phase 2 of 2 · review 3",
  ]);
  await showRunStepDetails(page);
  const rows = timeline(page).getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(timeline(page)).not.toContainText("· round");
  await expect(timeline(page)).not.toContainText("· review");
  await expect(timeline(page)).toContainText("Round 2 of 4");
  await expect(timeline(page)).toContainText("Round 3 of 4");
});

/** What the server lets this person do to the run; the rest is not listed. */
const allowing = (...allowed: string[]) => ({
  runId,
  actions: ["pause", "resume", "cancel", "interrupt"].map((action) => ({
    action,
    canRequest: allowed.includes(action),
    reason: allowed.includes(action) ? "allowed" : "no_active_attempt",
  })),
});

test("still: the run line while it works, with the Run actions menu open", async ({ page }) => {
  await mockSession(page, {
    runStatus: "running",
    steps: [
      stepOf("brief", "completed"),
      stepOf("implement", "running", { finishedAt: null }),
    ],
    capabilities: allowing("pause", "interrupt", "cancel"),
  });
  await quietTaskReads(page);
  await page.goto(`/tasks/${id}`);
  await expect(page.getByText(/^Started /)).toBeVisible();
  await openRunActions(page);
  // Only what the server allows is listed, and Resume is not a menu entry.
  await expect(runAction(page, "Pause run")).toBeVisible();
  await expect(runAction(page, "Interrupt the agent")).toBeVisible();
  await expect(runAction(page, "Cancel run")).toBeVisible();
  await expect(runAction(page, "Resume run")).toHaveCount(0);
  const menuRows = await page.getByRole("menu").getByRole("menuitem")
    .allTextContents();
  expect(menuRows[0]).toBe("Cancel and start again");
  expect(menuRows.at(-1)).toBe("Cancel run");
  await still(page, "run-line-running-menu");
});

test("still: a failed step of a known kind says what Bakery was doing and shows the error", async ({ page }) => {
  await mockSession(page, {
    runStatus: "failed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [
      stepOf("brief", "completed"),
      stepOf("implement", "failed", {
        error: {
          code: "SKILL_CACHE_COMMIT_INVALID",
          failureKind: "skill_cache",
          detail: "The skill cache entry's commit record is invalid.",
        },
      }),
    ],
  });
  await quietTaskReads(page);
  await page.goto(`/tasks/${id}`);
  await expect(
    page.getByText("This step failed while preparing skills."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toBeVisible();
  await still(page, "run-failed-known-kind");
  await openRunTool(page);
  await page.getByRole("combobox", { name: "Step" }).selectOption({
    label: "Write task brief",
  });
  await backToThread(page);
  const details = page.getByRole("button", { name: "Show details" });
  await expect(details).toBeVisible();
  await details.click();
  const fault = page.locator('[data-failure="fault"]');
  await expect(fault).toContainText("Error code: SKILL_CACHE_COMMIT_INVALID");
  await expect(fault).toContainText(
    "The skill cache entry's commit record is invalid.",
  );
  await still(page, "run-failed-show-details");
  await openRunTool(page);
  await expect(page.getByRole("combobox", { name: "Step" })).toHaveValue(
    "00000000-0000-4000-8000-000000000102",
  );
});

test("still: a step the agent machine refused names the stored reason (#2268)", async ({ page }) => {
  const reason =
    "The step's instructions are longer than the 65,536 characters an agent accepts.";
  await mockSession(page, {
    runStatus: "failed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [
      stepOf("brief", "completed"),
      stepOf("implement", "failed", {
        error: { code: "CLAUDE_HARNESS_INPUT_INVALID", detail: reason },
      }),
    ],
  });
  await quietTaskReads(page);
  await page.goto(`/tasks/${id}`);
  await expect(
    page.locator('[data-placement="line"]', {
      hasText: `Bakery couldn't start the agent for this step: ${reason}`,
    }),
  ).toBeVisible();
  await expect(page.getByText(/Bakery couldn't tell why/)).toHaveCount(0);
  await still(page, "run-failed-agent-not-started");
});

test("still: a failed step of an unknown kind says Bakery couldn't tell why", async ({ page }) => {
  await mockSession(page, {
    runStatus: "failed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [
      stepOf("brief", "completed"),
      stepOf("implement", "failed", {
        error: { code: "GIT_PUSH_REJECTED", detail: "The push was rejected." },
      }),
    ],
  });
  await quietTaskReads(page);
  await page.goto(`/tasks/${id}`);
  await expect(page.getByText(/Bakery couldn't tell why/).first())
    .toBeVisible();
  await expect(page.getByText(/This step failed while/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Show details" }))
    .toHaveCount(0);
  await still(page, "run-failed-unknown-kind");
});

test("still: the run line when it is paused, with Resume run as the one button", async ({ page }) => {
  await mockSession(page, {
    runStatus: "paused",
    // A run paused at a safe point has finished its steps so far and has none running.
    steps: [stepOf("brief", "completed")],
    capabilities: allowing("resume", "cancel"),
  });
  await quietTaskReads(page);
  await page.goto(`/tasks/${id}`);
  await expect(page.getByText("Nothing runs until it is resumed."))
    .toBeVisible();
  await expect(page.getByRole("button", { name: "Resume run", exact: true }))
    .toBeVisible();
  // No step still reads Running, and the composer does not say a run is in progress.
  await expect(timeline(page).getByText("Running", { exact: true }))
    .toHaveCount(0);
  await expect(
    page.getByText(
      "This run is paused. Your message is saved and the agent reads it when the run is resumed.",
    ),
  ).toBeVisible();
  await expect(page.getByText("A run is in progress.")).toHaveCount(0);
  await still(page, "run-line-paused");
  await openRunTool(page);
  await expect(page.getByRole("combobox", { name: "Step" })).toHaveCount(0);
  await expect(page.getByText("Write task brief has no agent session."))
    .toBeVisible();
  await expect(page.getByText("This step has no agent session."))
    .toHaveCount(0);
});

test(
  "the run section draws only what has something in it, and Run actions ends the run line",
  async ({ page }, testInfo) => {
    await mockSession(page, {
      runStatus: "running",
      steps: [
        stepOf("brief", "completed"),
        stepOf("implement", "running", { finishedAt: null }),
      ],
      capabilities: allowing("pause", "interrupt", "cancel"),
    });
    await quietTaskReads(page);
    await page.goto(`/tasks/${id}`);
    await expect(page.getByRole("heading", { name: "Current run" }))
      .toBeVisible();
    // Nothing recorded yet means nothing drawn: no empty box, no empty sentence,
    // no empty pane section.
    for (
      const absent of [
        "No artifacts to show.",
        "Bakery has not recorded any changes for this run yet.",
        "This run has published no artifact yet.",
      ]
    ) {
      await expect(page.getByText(absent)).toHaveCount(0);
    }
    await expect(page.getByRole("heading", { name: "Changes" })).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: "Artifact" }))
      .toHaveCount(0);
    await expect(page.locator('[data-ui-region="tool-panel"]')).toHaveCount(0);
    await expect(rawOutput(page)).toHaveCount(0);
    const composer = page.locator('[data-ui-region="composer"]');
    await expect(
      composer.getByText(
        testInfo.project.name === "desktop"
          ? "A run is in progress. Your message is saved and the agent reads it at its next step."
          : "Run in progress. The agent reads this at its next step.",
        { exact: true },
      ),
    ).toBeVisible();
    if (testInfo.project.name === "desktop") {
      await expect(composer.locator('[data-slot="composer-note"]'))
        .toHaveText(
          "A run is in progress. Your message is saved and the agent reads it at its next step.",
        );
      await expect(composer.locator('[data-slot="alert"]')).toHaveCount(0);
      // The page's own Implementing pill is gone: the stage strip marks the stage.
      await expect(page.getByText("Implementing", { exact: true })).toHaveCount(
        0,
      );
      // Run actions sits at the end of the run line, level with the step list's end.
      const trigger = (await runActionsTrigger(page).boundingBox())!;
      const list = (await timeline(page).boundingBox())!;
      expect(trigger.x + trigger.width).toBeGreaterThan(
        list.x + list.width - 8,
      );
    } else {
      const trigger = (await runActionsTrigger(page).boundingBox())!;
      const state = (await runState(page).boundingBox())!;
      const viewport = page.viewportSize()!.width;
      expect(Math.abs(
        (trigger.y + trigger.height / 2) - (state.y + state.height / 2),
      )).toBeLessThan(trigger.height);
      expect(trigger.x + trigger.width).toBeGreaterThan(viewport - 40);
      await expect(page.getByText(/^Started /)).toBeVisible();
    }
  },
);

test("still: the run line once it finished, with its steps folded", async ({ page }) => {
  await mockSession(page, {
    runStatus: "completed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [stepOf("brief", "completed"), stepOf("implement", "completed")],
  });
  await quietTaskReads(page);
  await page.goto(`/tasks/${id}`);
  await expect(page.getByText("2 steps in 59 s", { exact: true }))
    .toBeVisible();
  await expect(runActionsTrigger(page)).toHaveCount(0);
  await still(page, "run-line-finished");
});

test("still: the run line after a failure, with the reason on the failed step", async ({ page }) => {
  await mockSession(page, {
    runStatus: "failed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [
      stepOf("brief", "completed"),
      stepOf("implement", "failed", { error: harnessFault }),
    ],
  });
  await quietTaskReads(page);
  await page.goto(`/tasks/${id}`);
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toBeVisible();
  await expect(runActionsTrigger(page)).toHaveCount(0);
  await still(page, "run-line-failed");
});

for (
  const [status, steps] of [
    ["completed", [
      stepOf("brief", "completed"),
      stepOf("implement", "completed"),
    ]],
    ["failed", [
      stepOf("brief", "completed"),
      stepOf("implement", "failed", { error: harnessFault }),
    ]],
    ["running", [
      stepOf("brief", "completed"),
      stepOf("implement", "running", { finishedAt: null }),
    ]],
  ] as const
) {
  test(`the step list sits close under the run line: ${status}`, async ({ page }) => {
    await mockSession(page, {
      runStatus: status,
      finishedAt: status === "running" ? null : "2026-01-01T00:01:00.000Z",
      steps: [...steps],
    });
    await quietTaskReads(page);
    await page.goto(`/tasks/${id}`);
    await showRunSteps(page);
    await expect(timeline(page)).toBeVisible();
    const section = (await page.locator('[data-ui-region="task-run"]')
      .boundingBox())!;
    const above = (await runStepsToggle(page).boundingBox())!;
    const list = (await timeline(page).boundingBox())!;
    expect(list.y - (above.y + above.height)).toBeLessThanOrEqual(40);
    if (status !== "failed") {
      expect(above.y - section.y).toBeLessThanOrEqual(40);
    }
  });
}

test("cancel losing to completion with ALREADY_TERMINAL renders the server winner", async ({ page }) => {
  let winner = "running";
  let posts = 0;
  await mockControlReads(page, () => winner);
  await stubEveryTaskRead(page);
  await page.route(
    `**/v1/runs/${runId}`,
    (route) =>
      route.fulfill({
        json: {
          ...run,
          status: winner,
          finishedAt: winner === "completed" ? run.finishedAt : null,
        },
      }),
  );
  await page.route(`**/v1/runs/${runId}/controls`, (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: controlSnapshot(winner === "completed") });
    }
    posts++;
    winner = "completed";
    return route.fulfill({
      status: 409,
      contentType: "application/problem+json",
      json: { ...controlProblem(409), code: "ALREADY_TERMINAL" },
    });
  });
  await page.goto(`/tasks/${id}`);
  await cancelRun(page);
  await expect(page.getByRole("status", { name: "Run updates" })).toHaveText(
    "Current run: Completed",
  );
  // The finish is the badge and the run line, never a row of the list.
  await expect(timeline(page).locator('[data-scope="run"]')).toHaveCount(0);
  const receipt = timeline(page).locator('[data-scope="control"]');
  await expect(receipt).toHaveCount(1);
  await expect(receipt).toContainText("Cancellation requested");
  await expect(receipt).toContainText(
    "Bakery couldn't cancel this run because it had already finished.",
  );
  await expect(receipt).not.toContainText("Bakery sent your request");
  await expect(page.getByTestId("run-control-receipt")).toContainText(
    "Bakery couldn't cancel this run because it had already finished.",
  );
  await expect(receipt).not.toHaveAttribute("data-state");
  await expect(timeline(page).getByText("Run canceled")).toHaveCount(0);
  await expect(runActionsTrigger(page)).toHaveCount(0);
  expect(posts).toBe(1);
  await expectNoErrorBanner(page);
  await still(page, "cancel-refused-finished");
});

test("offline and reconnecting are announced in the timeline banner, never as rows", async ({ page, context }) => {
  await mockSession(page, {
    runStatus: "running",
    steps: [stepOf("brief", "completed")],
  });
  await page.goto(`/tasks/${id}`);
  // The banner is a persistent status region beside the list, not a row of it.
  const banner = page.locator('[data-ui-region="run-steps"] > [role="status"]');
  await expect(banner).toHaveAttribute("aria-live", "polite");
  await expect(timeline(page).getByRole("listitem")).toHaveCount(1);
  await context.setOffline(true);
  await expect(banner).toContainText(
    "Offline. Showing the last confirmed record.",
  );
  await expect(timeline(page).getByRole("listitem")).toHaveCount(1);
  await context.setOffline(false);
  await expect(banner).not.toContainText("Offline.");
  await expect(timeline(page).getByRole("listitem")).toHaveCount(1);
});

const artifactId = "00000000-0000-4000-8000-000000000030";
const versionIds = [
  "00000000-0000-4000-8000-000000000031",
  "00000000-0000-4000-8000-000000000032",
];
const digest = (char: string) => char.repeat(64);
const artifact = {
  id: artifactId,
  taskId: id,
  // The brief is a run-owned document; type does not gate the card.
  artifactType: "other",
  name: "Task brief",
  currentVersionId: versionIds[1],
  createdAt: "2026-01-01T00:00:02.000Z",
  updatedAt: "2026-01-01T00:00:03.000Z",
  version: 2,
};
const artifactVersion = (index: number, mediaType = "text/markdown") => ({
  id: versionIds[index],
  artifactId,
  revision: index + 1,
  // Published by a step of the current run, which the aside requires.
  runStepId: stepOf("brief", "completed").id,
  authorId: "00000000-0000-4000-8000-000000000001",
  mediaType,
  sizeBytes: 120 + index,
  sha256: digest(index === 0 ? "a" : "b"),
  subjectHeadSha: null,
  subjectBaseSha: null,
  metadata: {},
  createdAt: "2026-01-01T00:00:02.000Z",
  updatedAt: "2026-01-01T00:00:02.000Z",
  version: 1,
});

/** The bytes of one version of the brief; the digest and size below describe these exact bytes. */
const briefText = (index: number, mediaType?: string) =>
  mediaType === "application/json"
    ? JSON.stringify(
      {
        schema: "bakery.task-brief/v1",
        title: `Brief v${index + 1}`,
        description: "<script>alert(1)</script>",
      },
      null,
      2,
    )
    : `# Brief v${index + 1}\n<script>alert(1)</script>`;
const briefDigest = (index: number, mediaType?: string) =>
  createHash("sha256").update(briefText(index, mediaType)).digest("hex");
const briefSize = (index: number, mediaType?: string) =>
  new TextEncoder().encode(briefText(index, mediaType)).byteLength;
/**
 * A version whose record matches its bytes: the preview reads the bytes from
 * /content and refuses any whose digest or length differs from the record.
 */
const briefVersion = (index: number, mediaType = "text/markdown") => ({
  ...artifactVersion(index, mediaType),
  sizeBytes: briefSize(index, mediaType),
  sha256: briefDigest(index, mediaType),
});

async function mockArtifact(
  page: Page,
  options: { mediaType?: string; hasMore?: boolean } = {},
) {
  await mockSession(page, {
    runStatus: "completed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [stepOf("brief", "completed")],
  });
  await page.route(
    "**/v1/artifacts?*",
    (route) => route.fulfill({ json: { items: [artifact], nextCursor: null } }),
  );
  await page.route(
    `**/v1/artifacts/${artifactId}/versions*`,
    (route) =>
      route.fulfill({
        json: {
          items: [
            briefVersion(0, options.mediaType),
            briefVersion(1, options.mediaType),
          ],
          nextCursor: null,
        },
      }),
  );
  const extracts: string[] = [];
  const contents: string[] = [];
  // Nobody has measured the bytes: the preview falls back to the declared media type.
  await page.route(
    "**/v1/artifact-versions/*/probe",
    (route) => route.fulfill({ json: NOT_PROBED }),
  );
  // The bytes the preview shows, with the headers its digest check reads.
  await page.route("**/v1/artifact-versions/*/content", (route) => {
    const versionId =
      route.request().url().match(/artifact-versions\/([^/]+)/)![1];
    contents.push(versionId);
    const index = versionIds.indexOf(versionId);
    return route.fulfill({
      status: 200,
      headers: {
        "content-type": options.mediaType ?? "text/markdown",
        "content-length": String(briefSize(index, options.mediaType)),
        "content-disposition": 'attachment; filename="brief.md"',
        etag: `"${briefDigest(index, options.mediaType)}"`,
      },
      body: briefText(index, options.mediaType),
    });
  });
  await page.route("**/v1/artifact-versions/*/extract*", (route) => {
    const versionId =
      route.request().url().match(/artifact-versions\/([^/]+)/)![1];
    extracts.push(versionId);
    const index = versionIds.indexOf(versionId);
    const text = briefText(index, options.mediaType);
    return route.fulfill({
      json: {
        versionId,
        sha256: briefDigest(index, options.mediaType),
        mediaType: options.mediaType ?? "text/markdown",
        startByte: 0,
        endByteExclusive: new TextEncoder().encode(text).byteLength,
        text,
        hasMore: options.hasMore ?? false,
      },
    });
  });
  return { extracts, contents };
}

test("a task with no artifact draws no artifact pane", async ({ page }) => {
  await mockSession(page, { runStatus: "queued", steps: [] });
  await page.goto(`/tasks/${id}`);
  // The section appears with the run's first artifact, so an empty one is not
  // drawn: no heading, no "published no artifact yet" sentence.
  await expect(page.getByRole("heading", { name: "Current run" }))
    .toBeVisible();
  const pane = page.getByRole("complementary", {
    name: "Artifact",
    exact: true,
  });
  await expect(pane).toHaveCount(0);
  await expect(page.getByText("This run has published no artifact yet."))
    .toHaveCount(0);
});

/**
 * Fan-out artifact list: `entries` pairs one artifact with its in-order
 * versions. Routes serve the right list and the matching versions route.
 */
async function mockArtifacts(
  page: Page,
  entries: {
    artifact: Record<string, unknown>;
    versions: Record<string, unknown>[];
  }[],
  options: { pageSize?: number } = {},
) {
  await mockSession(page, {
    runStatus: "completed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [stepOf("brief", "completed"), stepOf("implement", "completed")],
  });
  const pageSize = options.pageSize ?? entries.length;
  await page.route(
    "**/v1/artifacts?*",
    (route) => {
      const params = new URL(route.request().url()).searchParams;
      const type = params.get("artifactType");
      const matching = entries.filter((entry) =>
        type === null || entry.artifact.artifactType === type
      );
      const start = Number(params.get("cursor") ?? 0);
      const end = start + pageSize;
      return route.fulfill({
        json: {
          items: matching.slice(start, end).map((entry) => entry.artifact),
          nextCursor: end < matching.length ? String(end) : null,
        },
      });
    },
  );
  for (const entry of entries) {
    await page.route(
      `**/v1/artifacts/${entry.artifact.id}/versions*`,
      (route) =>
        route.fulfill({ json: { items: entry.versions, nextCursor: null } }),
    );
  }
  await page.route(
    "**/v1/artifact-versions/*/extract*",
    (route) => {
      const versionId =
        route.request().url().match(/artifact-versions\/([^/]+)/)![1];
      const entry = entries.find((candidate) =>
        candidate.versions.some((version) => version.id === versionId)
      )!;
      const version = entry.versions.find((item) => item.id === versionId)!;
      const mediaType = version.mediaType as string;
      const text = mediaType === "text/x-diff"
        ? "diff --git a/x b/x"
        : `# ${entry.artifact.name as string} ${version.revision as number}`;
      return route.fulfill({
        json: {
          versionId,
          sha256: version.sha256,
          mediaType,
          startByte: 0,
          endByteExclusive: new TextEncoder().encode(text).byteLength,
          text,
          hasMore: false,
        },
      });
    },
  );
}

function storedEntry(
  suffix: number,
  artifactType: string,
  name: string,
  sizeBytes: number,
  revision = 1,
  mediaType = "text/x-diff",
) {
  const entryId = `00000000-0000-4000-8000-0000000005${suffix}0`;
  const versionId = `00000000-0000-4000-8000-0000000005${suffix}1`;
  return {
    artifact: {
      ...artifact,
      id: entryId,
      artifactType,
      name,
      currentVersionId: versionId,
      version: revision + 1,
    },
    versions: [{
      ...artifactVersion(0, mediaType),
      id: versionId,
      artifactId: entryId,
      revision,
      sizeBytes,
    }],
  };
}

async function openTool(page: Page, name: string) {
  const phone = test.info().project.name === "mobile";
  if (phone) {
    await page.getByRole("button", { name: "Tools", exact: true }).click();
  }
  await page.getByRole(phone ? "tab" : "button", { name }).first().click();
}

async function fileActions(page: Page) {
  const trigger = page.getByRole("button", { name: "File actions" });
  if ((await trigger.count()) === 0) {
    return page.locator('[data-ui-region="tool-artifacts-viewer"]');
  }
  await trigger.click();
  return page.getByRole("dialog", { name: "File actions" });
}

test("a task artifact opens in the viewer and pages through the file list", async ({ page }) => {
  const entries = [
    storedEntry(
      8,
      "patch",
      "codex-patch-0b1c2d3e-0000-4000-8000-000000000001-1.diff",
      32,
    ),
    storedEntry(9, "other", "notes.bin", 32, 1, "application/octet-stream"),
  ];
  await mockArtifacts(page, entries);
  await mockBytes(page, entries);
  await page.goto(`/tasks/${id}`);
  const artifacts = await openPanelTab(page, "Artifacts");
  const rows = artifacts.locator("[data-artifact]");
  await expect(rows.filter({ hasText: "Codex patch 1" })).toHaveCount(1);
  await expect(rows.filter({ hasText: "codex-patch-" })).toHaveCount(0);
  await rows.filter({ hasText: "Codex patch 1" })
    .getByRole("button", { name: "Open artifact", exact: true })
    .click();
  const dialog = page.locator('[data-ui-region="tool-panel"]');
  await expect(dialog.getByRole("heading", { name: "Changes", exact: true }))
    .toBeVisible();
  await expect(dialog.locator(".cm-content")).toContainText("0".repeat(32));
  const downloading = page.waitForEvent("download");
  await (await fileActions(page)).getByRole("button", {
    name: "Download",
    exact: true,
  }).click();
  expect((await downloading).suggestedFilename()).toMatch(/^codex-patch-/);
  await showFile(page, "notes.bin");
  await expect(dialog.getByRole("heading", { name: "notes.bin" }))
    .toBeVisible();
  await expect(dialog).toContainText(
    "Bakery can't show this kind of file here.",
  );
  await showFile(page, "Codex patch 1");
  await expect(dialog.getByRole("heading", { name: "Changes", exact: true }))
    .toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}$`));
});

test("a download in flight is dropped when you page to another file", async ({ page }) => {
  const entries = [
    storedEntry(8, "patch", "first.diff", 32),
    storedEntry(9, "other", "second.bin", 32),
  ];
  await mockArtifacts(page, entries);
  await mockBytes(page, entries);
  const release = Promise.withResolvers<void>();
  await page.route(
    `**/v1/artifact-versions/${entries[0].versions[0].id}/content`,
    async (route) => {
      await release.promise;
      await route.fallback();
    },
  );
  const downloads: string[] = [];
  page.on(
    "download",
    (download) => downloads.push(download.suggestedFilename()),
  );
  await page.goto(`/tasks/${id}`);
  await openFirstInPanel(page);
  const dialog = page.locator('[data-ui-region="tool-panel"]');
  const download = async () =>
    (await fileActions(page)).getByRole("button", {
      name: "Download",
      exact: true,
    });
  await (await download()).click();
  await showFile(page, "second.bin");
  await expect(dialog.getByRole("heading", { name: "second.bin" }))
    .toBeVisible();
  release.resolve();
  const second = page.waitForEvent("download");
  await (await download()).click();
  await second;
  expect(downloads).toEqual(["second.bin"]);
});

test("a file over 8 MiB is not downloaded", async ({ page }) => {
  const entries = [
    storedEntry(8, "patch", "first.diff", 32),
    storedEntry(
      9,
      "other",
      "huge.bin",
      9 * 1024 * 1024,
      1,
      "application/octet-stream",
    ),
  ];
  await mockArtifacts(page, entries);
  await page.goto(`/tasks/${id}`);
  await openFirstInPanel(page);
  const dialog = page.locator('[data-ui-region="tool-panel"]');
  await showFile(page, "huge.bin");
  await expect(dialog).toContainText("too large to download here");
  await expect(dialog.getByRole("button", { name: "Download" })).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: "Open the file page" }))
    .toBeVisible();
  await showFile(page, "first.diff");
  await expect(dialog.getByRole("heading", { name: "first.diff" }))
    .toBeVisible();
});

async function mockBytes(
  page: Page,
  entries: ReturnType<typeof storedEntry>[],
) {
  for (const entry of entries) {
    const version = entry.versions[0];
    const body = "0".repeat(version.sizeBytes);
    version.sha256 = createHash("sha256").update(body).digest("hex");
    await page.route(
      `**/v1/artifact-versions/${version.id}/content`,
      (route) =>
        route.fulfill({
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(body.length),
            "content-disposition": 'attachment; filename="file"',
            etag: `"${version.sha256}"`,
          },
          body,
        }),
    );
  }
}

async function mockFiles(
  page: Page,
  files: {
    name: string;
    mediaType: string;
    body: string | Buffer;
    artifactType?: string;
  }[],
) {
  const entries = files.map((file, index) => {
    const body = typeof file.body === "string"
      ? Buffer.from(file.body)
      : file.body;
    const entry = storedEntry(
      index + 1,
      file.artifactType ?? "other",
      file.name,
      body.length,
      1,
      file.mediaType,
    );
    entry.versions[0].sha256 = createHash("sha256").update(body).digest("hex");
    return { ...entry, body };
  });
  await mockArtifacts(page, entries);
  const ranges: string[] = [];
  for (const { versions: [version], body } of entries) {
    await page.route(
      `**/v1/artifact-versions/${version.id}/content`,
      (route) => {
        const range = route.request().headers()["range"];
        const asked = /^bytes=(\d+)-(\d+)$/.exec(range ?? "");
        if (range) ranges.push(range);
        const start = asked ? Number(asked[1]) : 0;
        const end = asked
          ? Math.min(Number(asked[2]), body.length - 1)
          : body.length - 1;
        const sent = body.subarray(start, end + 1);
        return route.fulfill({
          status: asked ? 206 : 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(sent.length),
            "content-disposition": 'attachment; filename="file"',
            etag: `"${version.sha256}"`,
            ...(asked
              ? { "content-range": `bytes ${start}-${end}/${body.length}` }
              : {}),
          },
          body: sent,
        });
      },
    );
  }
  return { entries, ranges };
}

async function showFile(page: Page, name: string) {
  const panel = page.locator('[data-ui-region="tool-panel"]');
  await panel.getByRole("button", { name: "Back to the file list" }).click();
  await panel.getByRole("button", { name, exact: true }).click();
}

async function openFirstInPanel(page: Page) {
  const artifacts = await openPanelTab(page, "Artifacts");
  await artifacts.locator("[data-artifact]").first()
    .getByRole("button", { name: "Open artifact", exact: true })
    .click();
}

async function openFirstFile(page: Page) {
  await page.goto(`/tasks/${id}`);
  await openFirstInPanel(page);
  return page.locator('[data-ui-region="tool-panel"]');
}

test("the viewer shows source with line numbers, wraps it and copies it", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (text: string) => {
          document.documentElement.dataset.copied = text;
          return Promise.resolve();
        },
      },
    });
  });
  await mockFiles(page, [{
    name: "main.py",
    mediaType: "application/octet-stream",
    body: "def main():\n    return 1\n",
  }]);
  const dialog = await openFirstFile(page);
  await expect(dialog.locator(".cm-content")).toContainText("def main():");
  await expect(dialog.locator(".cm-lineNumbers")).toBeVisible();
  await windowStill(page, "viewer-source");
  await expect(dialog.locator(".cm-lineWrapping")).toHaveCount(1);
  await dialog.getByRole("switch", { name: "Wrap" }).click();
  await expect(dialog.locator(".cm-lineWrapping")).toHaveCount(0);
  await (await fileActions(page)).getByRole("button", {
    name: "Copy",
    exact: true,
  }).click();
  await expect(dialog.getByRole("status").filter({ hasText: /^Copied$/ }))
    .toHaveCount(1);
  await expect(page.locator("html")).toHaveAttribute(
    "data-copied",
    "def main():\n    return 1\n",
  );
  expect(
    (await new AxeBuilder({ page }).include('[data-ui-region="tool-panel"]')
      .analyze()).violations,
  ).toEqual([]);
});

test("the viewer renders Markdown and formats JSON, each with its source", async ({ page }) => {
  await mockFiles(page, [
    {
      name: "notes.md",
      mediaType: "text/markdown",
      body: "# Findings\n\nAll *good*.",
    },
    {
      name: "data.json",
      mediaType: "application/json",
      body: '{"a":1,"b":[true]}',
    },
    { name: "broken.json", mediaType: "application/json", body: "{nope" },
  ]);
  const dialog = await openFirstFile(page);
  await expect(dialog.getByRole("heading", { name: "Findings" }))
    .toBeVisible();
  await windowStill(page, "viewer-markdown");
  await dialog.getByText("Source", { exact: true }).click();
  await expect(dialog.locator(".cm-content")).toContainText("# Findings");
  await showFile(page, "data.json");
  await expect(dialog.locator(".cm-line")).toHaveCount(6);
  await windowStill(page, "viewer-json");
  await dialog.getByText("Raw", { exact: true }).click();
  await expect(dialog.locator(".cm-line")).toHaveCount(1);
  await showFile(page, "broken.json");
  await expect(dialog.locator(".cm-content")).toContainText("{nope");
  await expect(dialog.getByText("Formatted", { exact: true })).toHaveCount(0);
});

test("the viewer shows SVG and HTML as text and never renders them", async ({ page }) => {
  await mockFiles(page, [
    {
      name: "drawing.svg",
      mediaType: "image/svg+xml",
      body:
        '<svg xmlns="http://www.w3.org/2000/svg" onload="window.ran=1"></svg>',
    },
    {
      name: "page.html",
      mediaType: "application/octet-stream",
      body: "<script>window.ran=1</script>",
    },
  ]);
  const dialog = await openFirstFile(page);
  const note = dialog.getByText("Shown as text so it cannot run code.");
  await expect(note).toBeVisible();
  await expect(dialog.locator(".cm-content")).toContainText("<svg");
  for (
    const name of test.info().project.name === "mobile"
      ? []
      : ["Copy", "Download"]
  ) {
    const lines = await dialog.getByRole("button", { name, exact: true })
      .evaluate((button) => {
        const text = document.createRange();
        text.selectNodeContents(button);
        return new Set([...text.getClientRects()].map((rect) => rect.top)).size;
      });
    expect(lines, name).toBe(1);
  }
  await windowStill(page, "viewer-active-as-text");
  await showFile(page, "page.html");
  await expect(dialog.locator(".cm-content")).toContainText("<script>");
  await expect(note).toBeVisible();
  await expect(dialog.locator("iframe, script, object, embed")).toHaveCount(0);
  expect(await page.evaluate(() => "ran" in window)).toBe(false);
});

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]);
  const frame = Buffer.alloc(body.length + 8);
  frame.writeUInt32BE(data.length, 0);
  body.copy(frame, 4);
  frame.writeUInt32BE(crc32(body), body.length + 4);
  return frame;
}

function blankPng(width: number, height: number): Buffer {
  const chunk = pngChunk;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(8, 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("the viewer fits an image, toggles its full size and names its dimensions", async ({ page }) => {
  await mockFiles(page, [{
    name: "wide.png",
    mediaType: "image/png",
    body: blankPng(3000, 1800),
  }]);
  const dialog = await openFirstFile(page);
  await expect(dialog).toContainText("3000 × 1800");
  await windowStill(page, "viewer-image");
  const shown = () =>
    dialog.locator("img").evaluate((image) =>
      image.getBoundingClientRect().width
    );
  expect(await shown()).toBeLessThan(1440);
  const zoom = dialog.getByRole("button", { name: "Actual size" });
  await expect(zoom).toHaveAttribute("aria-pressed", "false");
  await zoom.click();
  await expect(zoom).toHaveAttribute("aria-pressed", "true");
  await expect.poll(shown).toBe(3000);
});

test("the viewer says a huge picture is too large, not an unknown kind", async ({ page }) => {
  await mockArtifacts(page, [
    storedEntry(1, "other", "huge.png", 9 * 1024 * 1024, 1, "image/png"),
  ]);
  const dialog = await openFirstFile(page);
  await expect(dialog).toContainText("This file is too large to show here.");
  await expect(dialog).not.toContainText("this kind of file");
});

test("the viewer picks the view by name where the media type misleads", async ({ page }) => {
  await mockFiles(page, [
    { name: "main.ts", mediaType: "video/mp2t", body: "const one = 1;\n" },
    { name: "notes.md", mediaType: "text/plain", body: "# Findings\n" },
    {
      name: "big-numbers.json",
      mediaType: "application/json",
      body: '{"id":12345678901234567890,"ratio":1.0,"none":{}}',
    },
  ]);
  const dialog = await openFirstFile(page);
  await expect(dialog.locator(".cm-content")).toContainText("const one = 1;");
  await showFile(page, "notes.md");
  await expect(dialog.getByRole("heading", { name: "Findings" }))
    .toBeVisible();
  await showFile(page, "big-numbers.json");
  await expect(dialog.locator(".cm-line")).toHaveText([
    "{",
    '  "id": 12345678901234567890,',
    '  "ratio": 1.0,',
    '  "none": {}',
    "}",
  ]);
});

test("the viewer plays PDF and video from blob URLs and revokes them", async ({ page }) => {
  await page.addInitScript(() => {
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (url) => {
      document.documentElement.dataset.revoked = `${
        document.documentElement.dataset.revoked ?? ""
      } ${url}`;
      revoke(url);
    };
  });
  await mockFiles(page, [
    { name: "paper.pdf", mediaType: "application/pdf", body: "%PDF-1.4\n" },
    { name: "clip.webm", mediaType: "video/webm", body: "webm" },
  ]);
  const dialog = await openFirstFile(page);
  const frame = dialog.locator("iframe");
  await expect(frame).toHaveAttribute("src", /^blob:/);
  expect(await frame.getAttribute("sandbox")).toBeNull();
  const pdf = (await frame.getAttribute("src"))!;
  await showFile(page, "clip.webm");
  const video = dialog.locator("video");
  await expect(video).toHaveAttribute("src", /^blob:/);
  await expect(video).toHaveAttribute("controls", "");
  await expect(page.locator("html")).toHaveAttribute(
    "data-revoked",
    new RegExp(pdf),
  );
  const clip = (await video.getAttribute("src"))!;
  await dialog.getByRole("button", { name: "Back to the file list" }).click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-revoked",
    new RegExp(clip),
  );
});

test("the viewer reads only the first 1 MB of a longer text file", async ({ page }) => {
  const { ranges } = await mockFiles(page, [{
    name: "long.log",
    mediaType: "text/plain",
    body: `${"x".repeat(63)}\n`.repeat(16 * 1024) + "tail\n",
  }]);
  const dialog = await openFirstFile(page);
  await expect(dialog).toContainText(
    "Showing the first 1 MB. Download the file to see all of it.",
  );
  await expect(dialog.locator(".cm-content")).toContainText("x".repeat(63));
  await windowStill(page, "viewer-first-megabyte");
  expect(ranges).toContain("bytes=0-1048575");
});

const reviewPatch = [
  "diff --git a/src/retention/window.ts b/src/retention/window.ts",
  "index 1111111..2222222 100644",
  "--- a/src/retention/window.ts",
  "+++ b/src/retention/window.ts",
  "@@ -12,4 +12,5 @@ export function retentionWindow(days: number) {",
  "   const start = new Date();",
  "-  start.setDate(start.getDate() - days);",
  "+  const span = Math.max(days, 1);",
  "+  start.setUTCDate(start.getUTCDate() - span);",
  "   return start;",
  " }",
  "diff --git a/docs/old-name.md b/docs/retention.md",
  "similarity index 100%",
  "rename from docs/old-name.md",
  "rename to docs/retention.md",
  "diff --git a/public/diagram.png b/public/diagram.png",
  "index 3333333..4444444 100644",
  "Binary files a/public/diagram.png and b/public/diagram.png differ",
  "",
].join("\n");

async function openPatch(
  page: Page,
  body: string,
  name = "retention.patch",
) {
  await mockFiles(page, [{
    name,
    mediaType: "text/x-diff",
    body,
    artifactType: "patch",
  }]);
  return openFirstFile(page);
}

function patchFiles(dialog: Locator) {
  const list = dialog.getByRole("navigation", { name: "Changed files" });
  const select = dialog.getByRole("combobox", { name: "Changed files" });
  const choose = async (path: string) => {
    await expect(list).toBeHidden();
    const option = select.getByRole("option").filter({
      hasText: path.slice(path.lastIndexOf("/") + 1),
    });
    await select.selectOption(await option.getAttribute("value"));
  };
  return { list, select, choose };
}

test("the viewer reviews a patch file by file", async ({ page }) => {
  const dialog = await openPatch(page, reviewPatch);
  const file = dialog.getByRole("group", {
    name: "src/retention/window.ts",
  });
  await expect(file.getByRole("row").filter({ hasText: "const span" }))
    .toHaveText(/^13\+\s*Added\s*const span = Math\.max\(days, 1\);$/);
  await expect(file.getByRole("row").filter({ hasText: "setDate(" }))
    .toHaveText(
      /^13\u2212\s*Removed\s*start\.setDate\(start\.getDate\(\) - days\);$/,
    );
  await expect(file).toContainText("+2");
  await expect(file).toContainText("\u22121");
  const firstLineOffsets = await file.locator('[data-slot="diff-line"]')
    .evaluateAll((rows) =>
      rows.map((row) => {
        const sign = row.querySelector('[data-slot="diff-sign"]');
        const code = row.querySelector("code");
        const walker = document.createTreeWalker(code!, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode as Text;
          if (
            node.parentElement?.dataset.slot === "diff-indent"
          ) {
            continue;
          }
          const range = document.createRange();
          range.selectNodeContents(node);
          const first = range.getClientRects()[0];
          return Math.abs(first.top - sign!.getBoundingClientRect().top);
        }
        return 0;
      })
    );
  expect(firstLineOffsets.length).toBeGreaterThan(0);
  expect(Math.max(...firstLineOffsets)).toBeLessThan(4);
  const { select, choose } = patchFiles(dialog);
  await expect(select.getByRole("option").first()).toHaveText(
    /window\.ts.*src\/retention.*\+2 \u22121/,
  );
  await windowStill(page, "viewer-diff");
  const patchMeta = dialog.getByText(/^Patch · /);
  const patchToggle = dialog.getByText("Raw", { exact: true });
  const metaBox = (await patchMeta.boundingBox())!;
  const toggleBox = (await patchToggle.boundingBox())!;
  expect(
    Math.abs(
      metaBox.y + metaBox.height / 2 - toggleBox.y - toggleBox.height / 2,
    ),
  )
    .toBeLessThan(metaBox.height);
  const actionsTrigger = page.getByRole("button", { name: "File actions" });
  if ((await actionsTrigger.count()) > 0) {
    const nameBox =
      (await dialog.getByRole("heading", { name: "retention.patch" })
        .boundingBox())!;
    const triggerBox = (await actionsTrigger.boundingBox())!;
    expect(
      Math.abs(
        nameBox.y + nameBox.height / 2 - triggerBox.y - triggerBox.height / 2,
      ),
    )
      .toBeLessThan(triggerBox.height);
    expect(triggerBox.x).toBeGreaterThan(nameBox.x + nameBox.width);
    await actionsTrigger.click();
    const rows = page.getByRole("dialog", { name: "File actions" }).locator(
      "li",
    );
    const shown = await rows.evaluateAll((items) =>
      items.map((item) => ({
        height: Math.round(item.getBoundingClientRect().height),
        textTop: (() => {
          const range = document.createRange();
          range.selectNodeContents(item.firstElementChild!);
          return Math.round(
            range.getBoundingClientRect().top -
              item.getBoundingClientRect().top,
          );
        })(),
        text: item.textContent?.trim() ?? "",
        decoration:
          getComputedStyle(item.firstElementChild!).textDecorationLine,
      }))
    );
    expect(shown.map((row) => row.text)).toEqual([
      "Open full page",
      "Copy",
      "Download",
      "Copy link",
    ]);
    expect(new Set(shown.map((row) => row.height)).size).toBe(1);
    expect(new Set(shown.map((row) => row.textTop)).size).toBe(1);
    expect(new Set(shown.map((row) => row.decoration))).toEqual(
      new Set(["none"]),
    );
    await page.keyboard.press("Escape");
  }
  expect(
    (await new AxeBuilder({ page }).include('[data-ui-region="tool-panel"]')
      .analyze()).violations,
  ).toEqual([]);
  await choose("docs/retention.md");
  const status = dialog.getByRole("status").filter({ hasText: "Showing" });
  await expect(status).toContainText("docs/retention.md");
  const renamed = dialog.getByRole("group", { name: "docs/retention.md" });
  await expect(renamed).toContainText("Renamed from");
  await expect(renamed).toContainText("docs/old-name.md");
  await expect(renamed).toContainText("No lines changed.");
  await choose("public/diagram.png");
  const binary = dialog.getByRole("group", { name: "public/diagram.png" });
  await expect(binary).toContainText("Binary file");
  await expect(binary).toContainText(
    "This is a binary file, so there are no lines to show.",
  );
  await expect(binary.getByRole("table")).toHaveCount(0);
  await expect(binary).not.toContainText("+0");
  await windowStill(page, "viewer-diff-binary");
});

test("the viewer says what a mode change or an empty new file did", async ({ page }) => {
  const dialog = await openPatch(
    page,
    [
      "diff --git a/run.sh b/run.sh",
      "old mode 100644",
      "new mode 100755",
      "diff --git a/empty.txt b/empty.txt",
      "new file mode 100644",
      "index 0000000..e69de29",
      "",
    ].join("\n"),
  );
  const { choose } = patchFiles(dialog);
  await expect(dialog.getByRole("group", { name: "run.sh" })).toContainText(
    "Mode changed from 100644 to 100755.",
  );
  await choose("empty.txt");
  const empty = dialog.getByRole("group", { name: "empty.txt" });
  await expect(empty).toContainText("New file");
  await expect(empty).toContainText("This new file is empty.");
  await expect(empty).not.toContainText("No lines changed.");
});

test("the viewer reads a patch written without path prefixes", async ({ page }) => {
  const dialog = await openPatch(
    page,
    [
      "diff --git src/a.ts src/a.ts",
      "--- src/a.ts",
      "+++ src/a.ts",
      "@@ -1 +1 @@",
      "-before",
      "+after",
      "",
    ].join("\n"),
  );
  const file = dialog.getByRole("group", { name: "src/a.ts" });
  await expect(file).toContainText("after");
});

test("the viewer shows invisible direction characters as marks", async ({ page }) => {
  const dialog = await openPatch(
    page,
    [
      "diff --git a/src/\u202egpj.ts b/src/\u202egpj.ts",
      "--- a/src/\u202egpj.ts",
      "+++ b/src/\u202egpj.ts",
      "@@ -1 +1 @@",
      "-const a = 1;",
      "+const a = '\u202e1';",
      "",
    ].join("\n"),
  );
  const file = dialog.getByRole("group", { name: "src/<U+202E>gpj.ts" });
  await expect(file).toContainText("const a = 'U+202E1';");
  await expect(file.locator("[data-mark]")).toHaveText(["U+202E", "U+202E"]);
  await expect(file).not.toContainText("\u202e");
  await windowStill(page, "diff-marks");
});

test("the viewer opens the next patch at its first file, not where the last one was left", async ({ page }) => {
  const patchOf = (prefix: string) =>
    ["a", "b", "c"].map((name) =>
      [
        `diff --git a/src/${prefix}${name}.ts b/src/${prefix}${name}.ts`,
        `--- a/src/${prefix}${name}.ts`,
        `+++ b/src/${prefix}${name}.ts`,
        "@@ -1 +1 @@",
        "-old",
        "+new",
      ].join("\n")
    ).join("\n") + "\n";
  await mockFiles(page, [
    {
      name: "first.patch",
      mediaType: "text/x-diff",
      body: patchOf("one-"),
      artifactType: "patch",
    },
    {
      name: "second.patch",
      mediaType: "text/x-diff",
      body: patchOf("two-"),
      artifactType: "patch",
    },
  ]);
  const dialog = await openFirstFile(page);
  await patchFiles(dialog).choose("src/one-c.ts");
  await expect(dialog.getByRole("group", { name: "src/one-c.ts" }))
    .toBeVisible();
  await showFile(page, "second.patch");
  await expect(dialog.getByRole("group", { name: "src/two-a.ts" }))
    .toBeVisible();
  await expect(dialog.getByRole("group", { name: "src/two-c.ts" }))
    .toHaveCount(0);
});

test("the viewer opens a patch at its first file after it was closed", async ({ page }) => {
  const files = ["a", "b", "c"].map((name) =>
    [
      `diff --git a/src/${name}.ts b/src/${name}.ts`,
      `--- a/src/${name}.ts`,
      `+++ b/src/${name}.ts`,
      "@@ -1 +1 @@",
      "-old",
      "+new",
    ].join("\n")
  ).join("\n") + "\n";
  const dialog = await openPatch(page, files);
  await patchFiles(dialog).choose("src/c.ts");
  await expect(dialog.getByRole("group", { name: "src/c.ts" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  const panel = await openPanelTab(page, "Artifacts");
  const firstRow = panel.locator("[data-artifact]").first();
  await expect(
    firstRow.or(panel.getByRole("group", { name: "src/a.ts" })),
  ).toBeVisible();
  if (await firstRow.isVisible()) {
    await firstRow.getByRole("button", { name: "Open artifact", exact: true })
      .click();
  }
  const reopened = page.locator('[data-ui-region="tool-panel"]');
  await expect(reopened.getByRole("group", { name: "src/a.ts" }))
    .toBeVisible();
  await expect(reopened.getByRole("group", { name: "src/c.ts" }))
    .toHaveCount(0);
});

test("the viewer shows hidden characters in the raw view too", async ({ page }) => {
  const dialog = await openPatch(
    page,
    [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1 +1 @@",
      "-const a = 1;",
      "+const a = '\u202e1\u200b<U+202E>'; let fo\u200do;",
      "",
    ].join("\n"),
  );
  await dialog.getByText("Raw", { exact: true }).click();
  const marks = dialog.locator(".cm-content [data-mark]");
  await expect(marks).toHaveText(["U+202E", "U+200B", "U+200D"]);
  await expect(dialog.locator(".cm-content")).toContainText("<U+202E>");
  await expect(dialog.locator(".cm-content")).not.toContainText("\u202e");
  await windowStill(page, "diff-raw-mark");
});

test("the viewer shows hidden characters in rendered markdown and keeps joiners inside words", async ({ page }) => {
  await mockFiles(page, [{
    name: "notes.md",
    mediaType: "text/markdown",
    body:
      "# Notes\n\nA\u202eB and \u200d alone, but \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 stays whole.\n\n`code\u200b`\n\nlet fo\u200do\n\n![pic\u202e](rel\u200b.png)\n\n![web\u200b](https://example.com/a.png)\n",
  }]);
  const dialog = await openFirstFile(page);
  const marks = dialog.locator(".ui-markdown [data-mark]");
  await expect(marks).toHaveText([
    "U+202E",
    "U+200D",
    "U+200B",
    "U+200D",
    "U+202E",
    "U+200B",
    "U+200B",
  ]);
  await windowStill(page, "diff-markdown-mark");
});

test("the viewer keeps the chosen file and place when it goes to the raw view and back", async ({ page }) => {
  const long = Array.from({ length: 150 }, (_, line) => `+line ${line}`);
  const dialog = await openPatch(
    page,
    [
      "diff --git a/src/small.ts b/src/small.ts",
      "--- a/src/small.ts",
      "+++ b/src/small.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "diff --git a/src/long.ts b/src/long.ts",
      "--- /dev/null",
      "+++ b/src/long.ts",
      "@@ -0,0 +1,150 @@",
      ...long,
      "",
    ].join("\n"),
  );
  await patchFiles(dialog).choose("src/long.ts");
  const group = dialog.getByRole("group", { name: "src/long.ts" });
  await expect(group).toBeVisible();
  await group.evaluate((node) => {
    node.scrollTop = 300;
  });
  await expect.poll(() => group.evaluate((node) => node.scrollTop)).toBe(300);
  await dialog.getByText("Raw", { exact: true }).click();
  await expect(dialog.locator(".cm-content")).toContainText("diff --git");
  await dialog.getByText("Diff", { exact: true }).click();
  await expect(group).toBeVisible();
  await expect.poll(() => group.evaluate((node) => node.scrollTop)).toBe(300);
});

test("the viewer gives a patch back as raw text and copies all of it", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (text: string) => {
          document.documentElement.dataset.copied = text;
          return Promise.resolve();
        },
      },
    });
  });
  const dialog = await openPatch(page, reviewPatch);
  await expect(dialog.getByRole("group", { name: "src/retention/window.ts" }))
    .toBeVisible();
  await (await fileActions(page)).getByRole("button", {
    name: "Copy",
    exact: true,
  }).click();
  await expect.poll(() =>
    page.evaluate(() => document.documentElement.dataset.copied)
  ).toBe(reviewPatch);
  await dialog.getByText("Raw", { exact: true }).click();
  await expect(dialog.locator(".cm-content")).toContainText("diff --git");
  await expect(dialog.getByRole("switch", { name: "Wrap" })).toBeVisible();
  await dialog.getByText("Diff", { exact: true }).click();
  await expect(dialog.getByRole("group", { name: "src/retention/window.ts" }))
    .toBeVisible();
});

test("the viewer pages a long list of changed files", async ({ page }) => {
  const names = Array.from(
    { length: 130 },
    (_, index) => `src/file-${String(index).padStart(3, "0")}.ts`,
  );
  const dialog = await openPatch(
    page,
    names.map((name) =>
      [
        `diff --git a/${name} b/${name}`,
        `--- a/${name}`,
        `+++ b/${name}`,
        "@@ -1 +1 @@",
        "-a",
        "+b",
      ].join("\n")
    ).join("\n") + "\n",
  );
  const { select } = patchFiles(dialog);
  const more = dialog.getByRole("button", { name: "Show more files" });
  const entries = select.getByRole("option");
  await expect(entries).toHaveCount(100);
  await expect(
    dialog.getByText("Showing 100 of 130 files").locator("visible=true"),
  ).toHaveCount(1);
  await more.click();
  await expect(entries).toHaveCount(130);
  await expect(more).toHaveCount(0);
  await expect(select).toBeFocused();
});

test("outside the tool panel the changed files are listed beside the patch", async ({ page }) => {
  test.skip(test.info().project.name === "mobile", "a phone keeps the select");
  const panel = await openPatch(page, reviewPatch);
  await expect(panel.getByRole("group", { name: "src/retention/window.ts" }))
    .toBeVisible();
  await panel.evaluate((node) => node.removeAttribute("data-ui-region"));
  const list = page.getByRole("navigation", { name: "Changed files" });
  await expect(list).toHaveCSS("display", "block");
  await expect(page.locator('[data-slot="diff-file-select"]')).toHaveCSS(
    "display",
    "none",
  );
  await expect(list.getByRole("button")).toHaveCount(3);
  await list.getByRole("button", { name: /docs\/retention\.md/ })
    .dispatchEvent("click");
  await expect(list.getByRole("button", { name: /docs\/retention\.md/ }))
    .toHaveAttribute("aria-current", "true");
});

test("the Changes card marks hidden characters in a file path", async ({ page }) => {
  await mockSession(page, {
    runStatus: "completed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    steps: [stepOf("implement", "completed")],
  });
  const patchId = "00000000-0000-4000-8000-0000000007c0";
  const text = [
    "diff --git a/src/\u202egpj.ts b/src/\u202egpj.ts",
    "--- a/src/\u202egpj.ts",
    "+++ b/src/\u202egpj.ts",
    "@@ -1 +1 @@",
    "-a",
    "+b",
    "",
  ].join("\n");
  const version = {
    ...artifactVersion(0, "text/x-diff"),
    id: "00000000-0000-4000-8000-0000000007c1",
    artifactId: patchId,
    sizeBytes: new TextEncoder().encode(text).byteLength,
    sha256: createHash("sha256").update(text).digest("hex"),
  };
  await page.route(
    "**/v1/artifacts?*",
    (route) =>
      new URL(route.request().url()).searchParams.get("artifactType") ===
          "patch"
        ? route.fulfill({
          json: {
            items: [{
              ...artifact,
              id: patchId,
              artifactType: "patch",
              name: "changes.diff",
              currentVersionId: version.id,
            }],
            nextCursor: null,
          },
        })
        : route.fallback(),
  );
  await page.route(
    `**/v1/artifacts/${patchId}/versions*`,
    (route) => route.fulfill({ json: { items: [version], nextCursor: null } }),
  );
  await page.route(
    "**/v1/artifact-versions/*/content*",
    (route) =>
      route.fulfill({
        status: 200,
        body: text,
        headers: {
          "content-type": "text/x-diff",
          etag: `"${version.sha256}"`,
        },
      }),
  );
  await page.goto(`/tasks/${id}`);
  const card = await openPanelTab(page, "Changes");
  await expect(card).toContainText("src/<U+202E>gpj.ts");
  await expect(card).not.toContainText("\u202e");
  await expect(card).toContainText("1 file changed · 1 line added, 1 removed");
});

test("the viewer shows the first 1 MB of a longer patch as a diff", async ({ page }) => {
  const added = `+${"x".repeat(62)}\n`.repeat(18 * 1024);
  const dialog = await openPatch(
    page,
    `--- a/big.txt\n+++ b/big.txt\n@@ -0,0 +1,${18 * 1024} @@\n${added}`,
    "large.diff",
  );
  await expect(dialog).toContainText(
    "Showing the first 1 MB. Download the file to see all of it.",
  );
  const file = dialog.getByRole("group", { name: "big.txt" });
  const rows = file.locator("tbody tr");
  await expect(rows).toHaveCount(2000);
  await expect(file).toContainText("Too large to count");
  await expect(file).not.toContainText("+0");
  await file.getByRole("button", { name: "Show more lines" }).click();
  await expect(rows).toHaveCount(4000);
});

test("showing the last lines of a long file keeps keyboard focus on it", async ({ page }) => {
  const added = `+${"y".repeat(20)}\n`.repeat(2500);
  const dialog = await openPatch(
    page,
    `--- a/long.txt\n+++ b/long.txt\n@@ -0,0 +1,2500 @@\n${added}`,
  );
  const file = dialog.getByRole("group", { name: "long.txt" });
  await expect(file.locator("tbody tr")).toHaveCount(2000);
  await file.getByRole("button", { name: "Show more lines" }).click();
  await expect(file.locator("tbody tr")).toHaveCount(2501);
  await expect(file.getByRole("button", { name: "Show more lines" }))
    .toHaveCount(0);
  await expect(file).toBeFocused();
});

test("the viewer reviews a patch right to left in the ar-XB locale", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "languages", {
      configurable: true,
      value: ["ar-XB"],
    });
  });
  await mockUserPreferences(page, {
    effectiveLocale: "ar-XB",
    direction: "rtl",
  });
  await mockFiles(page, [{
    name: "retention.patch",
    mediaType: "text/x-diff",
    body: reviewPatch,
    artifactType: "patch",
  }]);
  await page.goto(`/tasks/${id}`);
  const buttons = page.locator('[data-ui-region="tool-buttons"]');
  if (await buttons.getAttribute("role") === "group") {
    await buttons.getByRole("button", { name: /Artifacts/ }).click();
  } else {
    await buttons.click();
  }
  const dialog = page.locator('[data-ui-region="tool-panel"]');
  await dialog.getByRole("tab", { name: /Artifacts/ }).click();
  await dialog.locator("[data-artifact]").first()
    .getByRole("button", { name: /Open artifact/ }).click();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  const { choose } = patchFiles(dialog);
  await choose("docs/retention.md");
  const renamed = dialog.getByRole("group", { name: "docs/retention.md" });
  await expect(renamed).toContainText("\u2066docs/old-name.md\u2069");
  await expect(renamed.locator('[data-slot="diff-path"]')).toHaveAttribute(
    "dir",
    "ltr",
  );
  await windowStill(page, "viewer-diff-rtl");
  expect(
    (await new AxeBuilder({ page }).include('[data-ui-region="tool-panel"]')
      .analyze()).violations,
  ).toEqual([]);
});

test("a file that did not load can be tried again", async ({ page }) => {
  const { entries } = await mockFiles(page, [{
    name: "notes.txt",
    mediaType: "text/plain",
    body: "back again",
  }]);
  const state = { failing: true };
  await page.route(
    `**/v1/artifact-versions/${entries[0].versions[0].id}/content`,
    (route) =>
      state.failing
        ? route.fulfill({
          status: 404,
          contentType: "application/problem+json",
          body: JSON.stringify(problem(404, "NOT_FOUND")),
        })
        : route.fallback(),
  );
  const dialog = await openFirstFile(page);
  await expect(dialog).toContainText("This file didn't load.");
  state.failing = false;
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(dialog.locator(".cm-content")).toContainText("back again");
});

test("bytes that arrive after paging to another file are ignored", async ({ page }) => {
  const { entries } = await mockFiles(page, [
    { name: "first.txt", mediaType: "text/plain", body: "first bytes" },
    { name: "second.txt", mediaType: "text/plain", body: "second bytes" },
  ]);
  const release = Promise.withResolvers<void>();
  await page.route(
    `**/v1/artifact-versions/${entries[0].versions[0].id}/content`,
    async (route) => {
      await release.promise;
      await route.fallback();
    },
  );
  const isFirst = (request: { url(): string }) =>
    request.url().includes(entries[0].versions[0].id) &&
    request.url().endsWith("/content");
  const settled = Promise.race([
    page.waitForEvent("requestfinished", isFirst),
    page.waitForEvent("requestfailed", isFirst),
  ]);
  const dialog = await openFirstFile(page);
  await expect(dialog).toContainText("Loading file");
  await showFile(page, "second.txt");
  await expect(dialog.locator(".cm-content")).toContainText("second bytes");
  release.resolve();
  await settled;
  await page.evaluate(() =>
    new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(done))
    )
  );
  await expect(dialog.locator(".cm-content")).toContainText("second bytes");
  await expect(dialog).not.toContainText("first bytes");
});

async function holdVersions(
  page: Page,
  entry: ReturnType<typeof storedEntry>,
) {
  const state = { failing: true };
  await page.route(
    `**/v1/artifacts/${entry.artifact.id}/versions*`,
    (route) =>
      state.failing
        ? route.fulfill({
          status: 404,
          contentType: "application/problem+json",
          body: JSON.stringify(problem(404, "NOT_FOUND")),
        })
        : route.fulfill({
          json: { items: entry.versions, nextCursor: null },
        }),
  );
  return state;
}

const UNREAD = "Couldn't load this file's details.";

function attachedFiles(section: Locator, phone: boolean) {
  const list = section.getByRole(phone ? "list" : "table", {
    name: "Attached files",
  });
  const row = (name: string) =>
    list.getByRole(phone ? "listitem" : "row").filter({ hasText: name });
  return {
    list,
    row,
    async expectRead(name: string, size: string, revision: number) {
      if (phone) {
        await expect(row(name)).toContainText(`${size} · Version ${revision}`);
        return;
      }
      const cells = row(name).getByRole("cell");
      await expect(cells.nth(1)).toHaveText(size);
      await expect(cells.nth(2)).toHaveText(String(revision));
    },
  };
}

test("a run task lists attached files with its outputs in the Artifacts panel (#2074)", async ({ page }) => {
  const patch = storedEntry(1, "patch", "Implement patch", 640);
  const large = storedEntry(
    2,
    "attachment",
    "interviews.pdf",
    12 * 1024 ** 2,
    3,
  );
  await mockArtifacts(page, [patch, large]);
  await page.goto(`/tasks/${id}`);
  await expect(page.getByLabel("Task artifacts", { exact: true }))
    .toHaveCount(0);
  const panel = await openPanelTab(page, "Artifacts");
  const rows = panel.locator("[data-artifact]");
  await expect(rows.filter({ hasText: "Implement patch" })).toContainText(
    "Version 1",
  );
  await expect(rows.filter({ hasText: "interviews.pdf" })).toContainText(
    "Version 3",
  );
  await expect(panel.getByText("Unknown")).toHaveCount(0);
});

test("a run output whose details can't load says so and tries again (#446)", async ({ page }) => {
  const patch = storedEntry(5, "patch", "Implement patch", 640);
  await mockArtifacts(page, [patch]);
  const unread = await holdVersions(page, patch);
  await page.goto(`/tasks/${id}`);
  const panel = await openPanelTab(page, "Artifacts");
  const card = panel.locator("[data-artifact]");
  await expect(card).toContainText(UNREAD, { timeout: 20_000 });
  await expect(card.getByText("Unknown")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Download" })).toBeDisabled();
  unread.failing = false;
  await card.getByRole("button", { name: "Try again" }).click();
  await expect(card).toContainText("Version 1");
  await expect(card).not.toContainText(UNREAD);
  await expect(card.getByRole("button", { name: "Download" })).toBeEnabled();
});

test(
  "a task with no run lists attached files and labels every other kind (#446)",
  async ({ page }, testInfo) => {
    const plan = storedEntry(6, "plan", "Rollout plan", 900);
    const attached = storedEntry(7, "attachment", "notes.txt", 40);
    await mockArtifacts(page, [plan, attached]);
    await page.route(
      `**/v1/tasks/${id}`,
      (route) => route.fulfill({ json: { ...task, currentRunId: null } }),
    );
    await page.goto(`/tasks/${id}`);
    const section = page.getByLabel("Task artifacts", { exact: true });
    await attachedFiles(section, testInfo.project.name === "mobile")
      .expectRead("notes.txt", "40 B", 1);
    await expect(section.getByText("Plan · Version 1")).toBeVisible();
    await expect(section.getByText(/attachment|plan ·/)).toHaveCount(0);
    await section.scrollIntoViewIfNeeded();
    await still(page, "task-attached-files-no-run");
  },
);

test("a task with no run still says so when attached files can't be read (#446)", async ({ page }) => {
  await mockArtifacts(page, []);
  await page.route(
    "**/v1/artifacts?*",
    (route) =>
      new URL(route.request().url()).searchParams.get("artifactType") ===
          "attachment"
        ? route.fulfill({
          status: 500,
          contentType: "application/problem+json",
          json: { type: "about:blank", title: "boom", status: 500 },
        })
        : route.fallback(),
  );
  await page.route(
    `**/v1/tasks/${id}`,
    (route) => route.fulfill({ json: { ...task, currentRunId: null } }),
  );
  await page.goto(`/tasks/${id}`);
  await expect(
    page.getByLabel("Task artifacts", { exact: true }).getByRole("button", {
      name: "Try again",
    }),
  ).toBeVisible({ timeout: 20_000 });
});

for (const locale of ["en", "en-XA", "ar-XB"]) {
  test(`session detail supports dark reduced-motion ${locale} at 320px`, async ({ page }) => {
    await page.addInitScript((value) => {
      localStorage.setItem("bakery.theme.v1", "dark");
      Object.defineProperty(navigator, "languages", {
        configurable: true,
        value: [value],
      });
    }, locale);
    // The server's answer wins over the browser, so it asks for the same.
    await mockUserPreferences(page, {
      theme: "dark",
      effectiveLocale: locale,
      direction: locale === "ar-XB" ? "rtl" : "ltr",
    });
    await page.setViewportSize({ width: 320, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockArtifact(page, { mediaType: "application/json" });
    await firstRender(
      () => page.goto(`/tasks/${id}`),
      (timeout) =>
        expect(page.locator("html")).toHaveAttribute("data-theme", "dark", {
          timeout,
        }),
    );
    await expect(page.locator("html")).toHaveAttribute(
      "dir",
      locale === "ar-XB" ? "rtl" : "ltr",
    );
    await showRunSteps(page);
    await expect(page.locator('[data-ui-component="runTimeline"]'))
      .toBeVisible();
    expect(
      await page.evaluate(() =>
        document.documentElement.scrollWidth <=
          document.documentElement.clientWidth
      ),
    ).toBe(true);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
}

test("the Artifacts tab shows an older version of a file and downloads that version", async ({ page }) => {
  await mockAuthenticatedSession(page);
  await page.goto("/__fixtures__/work/conversation/complete");
  await openTool(page, "Changes");
  await page.getByRole("tab", { name: "Artifacts" }).click();
  const list = page.getByRole("list", { name: "Files from this task" });
  await expect(list.getByRole("listitem").first()).toContainText(
    "rollout-notes.md",
  );
  await expect(list.getByRole("listitem").first()).toContainText("Version 2");
  await list.getByRole("button", { name: "rollout-notes.md" }).click();
  const viewer = page.locator('[data-ui-region="tool-artifacts-viewer"]');
  await expect(viewer.getByRole("heading", { name: "Checks" })).toBeVisible();
  await viewer.getByRole("combobox", { name: "Version" }).selectOption({
    label: "v1 of 2",
  });
  await expect(viewer.getByRole("button", { name: "Show latest" }))
    .toBeVisible();
  await still(page, "task-artifacts-tool-older-version");
  await expect(viewer.getByRole("heading", { name: "Checks" })).toHaveCount(0);
  await expect(viewer).toContainText(
    "Ship the webhook change behind the checkout flag.",
  );
  const actions = await fileActions(page);
  await expect(actions.getByRole("link", { name: "Open full page" }))
    .toHaveAttribute("href", /\?version=00000000-0000-4000-8000-000000000c08$/);
  const download = page.waitForEvent("download");
  await actions.getByRole("button", { name: "Download", exact: true }).click();
  const saved = await (await download).path();
  const text = await readFile(saved, "utf8");
  expect(text).toBe(
    "# Rollout notes\n\nShip the webhook change behind the checkout flag.\n",
  );
  await viewer.getByRole("button", { name: "Show latest" }).click();
  await expect(viewer.getByRole("heading", { name: "Checks" })).toBeVisible();
});

test(
  "the artifact pane previews the current version as inert text with a safe link",
  async ({ page, isMobile }) => {
    const { contents } = await mockArtifact(page);
    await page.goto(`/tasks/${id}`);
    await openTool(page, "Artifacts");
    const list = page.getByRole("list", { name: "Files from this task" });
    await list.getByRole("button").first().click();
    const viewer = page.locator('[data-ui-region="tool-artifacts-viewer"]');
    await expect(viewer).toBeVisible();
    await expect(viewer.getByRole("combobox", { name: "Version" }))
      .toHaveValue(versionIds[1]);
    await expect(viewer).toContainText("Brief v2");
    await expect(viewer).toContainText("<script>alert(1)</script>");
    await expect(viewer.locator("script")).toHaveCount(0);
    const fullPage = new RegExp(`/tasks/${id}/artifacts/${artifactId}`);
    const fileActions = viewer.getByRole("button", { name: "File actions" });
    if (isMobile) {
      await fileActions.click();
      const menu = page.getByRole("dialog", { name: "File actions" });
      await expect(menu.getByRole("link", { name: "Open full page" }))
        .toHaveAttribute("href", fullPage);
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
    } else {
      const open = viewer.getByRole("link", { name: "Open full page" });
      await expect(open).toHaveAttribute("href", fullPage);
      const download = viewer.getByRole("button", { name: "Download" });
      expect((await open.boundingBox())!.height).toBe(
        (await download.boundingBox())!.height,
      );
    }
    await viewer.getByRole("combobox", { name: "Version" }).selectOption(
      versionIds[0],
    );
    await expect(viewer).toContainText("Brief v1");
    expect(contents).toContain(versionIds[0]);
    expect(
      (await new AxeBuilder({ page }).include(
        '[data-ui-region="tool-artifacts-viewer"]',
      ).analyze()).violations,
    ).toEqual([]);
    const saving = page.waitForEvent("download");
    if (isMobile) {
      await fileActions.click();
      await page.getByRole("dialog", { name: "File actions" })
        .getByRole("button", { name: "Download" }).click();
    } else {
      await viewer.getByRole("button", { name: "Download" }).click();
    }
    expect(await readFile(await (await saving).path(), "utf8")).toBe(
      briefText(0),
    );
  },
);

test("Changes follows the agent's edits while the run works and says so", async ({ page }) => {
  await mockSession(page, {
    runStatus: "running",
    steps: [stepOf("implement", "running")],
  });
  const liveId = "00000000-0000-4000-8000-0000000007a0";
  const checkpoint = (step: number, line: string) => {
    const text = [
      "diff --git a/README.md b/README.md",
      "--- a/README.md",
      "+++ b/README.md",
      "@@ -1,1 +1,2 @@",
      " # Notes",
      `+${line}`,
      "",
    ].join("\n");
    return {
      text,
      version: {
        ...artifactVersion(0, "text/x-diff"),
        id: `00000000-0000-4000-8000-0000000007b${step}`,
        artifactId: liveId,
        revision: step,
        sizeBytes: new TextEncoder().encode(text).byteLength,
        sha256: createHash("sha256").update(text).digest("hex"),
        metadata: { source: "claude-harness", checkpoint: step },
      },
    };
  };
  let latest = checkpoint(1, "Run pnpm notes to list notes.");
  await page.route(
    "**/v1/artifacts?*",
    (route) =>
      new URL(route.request().url()).searchParams.get("artifactType") ===
          "patch"
        ? route.fulfill({
          json: {
            items: [{
              ...artifact,
              id: liveId,
              artifactType: "patch",
              name: "live-changes.diff",
              currentVersionId: latest.version.id,
            }],
            nextCursor: null,
          },
        })
        : route.fallback(),
  );
  await page.route(
    `**/v1/artifacts/${liveId}/versions*`,
    (route) =>
      route.fulfill({ json: { items: [latest.version], nextCursor: null } }),
  );
  await page.route(
    "**/v1/artifact-versions/*/content*",
    (route) =>
      latest.version.revision === 3
        ? route.fulfill({ status: 503, body: "" })
        : route.fulfill({
          status: 200,
          body: latest.text,
          headers: {
            "content-type": "text/x-diff",
            etag: `"${latest.version.sha256}"`,
          },
        }),
  );
  await page.goto(`/tasks/${id}`);
  await openTool(page, "Changes");
  const changes = page.getByRole("tabpanel", { name: "Changes" });
  await expect(changes).toContainText("Run pnpm notes to list notes.");
  await expect(page.locator('[data-ui-region="tool-changes-live"]'))
    .toHaveText("Updates as the agent edits");
  await still(page, "task-changes-live-first", changes);
  latest = checkpoint(2, "Run pnpm notes --all to list every note.");
  await expect(changes).toContainText(
    "Run pnpm notes --all to list every note.",
    { timeout: 20_000 },
  );
  await still(page, "task-changes-live-second", changes);
  latest = checkpoint(3, "This edit fails to load.");
  await page.waitForResponse((response) =>
    response.url().includes("/content") && response.status() === 503
  );
  await expect(changes).toContainText(
    "Run pnpm notes --all to list every note.",
  );
  await expect(changes.getByText("Can't read the changes")).toHaveCount(0);
});

const PREVIEW_REPOSITORY_ID = REPOSITORY_ID;
const PREVIEW_ID = "00000000-0000-4000-8000-0000000007c0";
const PREVIEW_START_ID = "00000000-0000-4000-8000-0000000007c1";
const PREVIEW_ORIGIN = "https://preview.example.test";

function previewStart(over: Record<string, unknown> = {}) {
  return {
    id: PREVIEW_START_ID,
    taskId: id,
    runId,
    status: "starting",
    kind: "web",
    step: null,
    device: null,
    failureCode: null,
    failureDetail: null,
    logTail: "",
    command: "pnpm dev",
    port: null,
    previewId: null,
    revision: "1",
    machineId: "00000000-0000-4000-8000-0000000007c2",
    machineName: "build-box",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    version: 1,
    ...over,
  };
}

const readyStart = () =>
  previewStart({
    status: "ready",
    port: 5173,
    previewId: PREVIEW_ID,
    logTail: "ready in 312 ms",
  });

async function openPreviewTab(
  page: Page,
  options: {
    command?: "default" | "none" | "unreadable" | "unseen" | "custom";
    start?: () => Record<string, unknown> | null;
    onStart?: (status: number) => Record<string, unknown> | null;
    startRefusal?: { status: number; code: string; reason: string };
    accessStatus?: number;
    accessReason?: string;
    role?: "admin" | "member";
    stopStatus?: number;
  } = {},
) {
  const phone = (page.viewportSize()?.width ?? 1280) <= 743;
  await page.setViewportSize(
    phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
  );
  await repositoryFixture(page, {
    previewCommand: options.command,
    role: options.role,
  });
  await mockSession(page, { runStatus: "completed", steps: [] });
  await page.route(
    `**/v1/tasks/${id}`,
    (route) =>
      route.fulfill({
        json: {
          ...task,
          repositoryId: PREVIEW_REPOSITORY_ID,
          currentRunId: runId,
        },
      }),
  );
  const seen = {
    starts: 0,
    stops: 0,
    accesses: 0,
    startKeys: [] as string[],
    accessStatus: options.accessStatus ?? 201,
    stopStatus: options.stopStatus ?? 200,
  };
  let current = options.start?.() ?? null;
  await page.route(
    `**/v1/tasks/${id}/preview`,
    (route) =>
      current === null
        ? route.fulfill(problem(404, "RESOURCE_NOT_FOUND"))
        : route.fulfill({ json: current }),
  );
  await page.route(`**/v1/tasks/${id}/preview/start`, (route) => {
    seen.starts += 1;
    seen.startKeys.push(route.request().headers()["idempotency-key"] ?? "");
    if (options.startRefusal) {
      return route.fulfill({
        status: options.startRefusal.status,
        contentType: "application/problem+json",
        json: {
          ...controlProblem(options.startRefusal.status),
          code: options.startRefusal.code,
          reason: options.startRefusal.reason,
        },
      });
    }
    current = options.onStart?.(seen.starts) ?? previewStart();
    return route.fulfill({ status: 202, json: current });
  });
  await page.route(`**/v1/tasks/${id}/preview/stop`, (route) => {
    seen.stops += 1;
    if (seen.stopStatus !== 200) {
      return route.fulfill(problem(seen.stopStatus, "STATE_CONFLICT"));
    }
    current = previewStart({ status: "stopped" });
    return route.fulfill({ json: current });
  });
  await page.route(`**/v1/previews/${PREVIEW_ID}/access`, (route) => {
    seen.accesses += 1;
    if (seen.accessStatus !== 201) {
      const refusal = problem(seen.accessStatus, "STATE_CONFLICT");
      return route.fulfill(
        options.accessReason === undefined ? refusal : {
          ...refusal,
          body: JSON.stringify({
            ...JSON.parse(refusal.body),
            reason: options.accessReason,
          }),
        },
      );
    }
    return route.fulfill({
      status: 201,
      json: {
        grantId: "00000000-0000-4000-8000-0000000007c3",
        grant: "g".repeat(43),
        exchangeUrl: `${PREVIEW_ORIGIN}/exchange`,
        previewUrl: `${PREVIEW_ORIGIN}/`,
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
        sessionSeconds: 3600,
      },
    });
  });
  await page.context().route(`${PREVIEW_ORIGIN}/**`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><title>App</title><h1>Checkout page</h1>",
    }));
  await quietTaskReads(page);
  await page.goto(`/tasks/${id}`);
  await openTool(page, "Preview");
  return {
    seen,
    panel: page.getByRole("tabpanel", { name: "Preview" }),
    setCurrent: (value: Record<string, unknown> | null) => {
      current = value;
    },
  };
}

test("clearing a custom command in the Preview tab resets it and says so there", async ({ page }) => {
  const { seen, panel } = await openPreviewTab(page, { command: "custom" });
  await panel.getByRole("button", { name: "Change the command" }).click();
  await page.getByRole("textbox", { name: "Command" }).fill("");
  await expect(page.getByText("Empty uses the default: pnpm dev."))
    .toBeVisible();
  await page.getByRole("button", { name: "Save and start" }).click();
  await expect(panel.getByTestId("preview-command-reset-notice")).toContainText(
    "Preview command reset to the default, pnpm dev.",
  );
  expect(seen.starts).toBe(1);
  await page.mouse.move(700, 700);
  await windowStill(page, "task-preview-command-reset-toast");
});

test("Preview offers the command in force and starts it, then follows the start to ready", async ({ page }) => {
  const { seen, panel, setCurrent } = await openPreviewTab(page, {
    onStart: () =>
      previewStart({
        logTail:
          "> app@0.0.0 dev\n> vite\n\n  VITE v6.0.0  ready in 312 ms\n\n  Local: http://localhost:5173/",
      }),
  });
  await expect(panel).toContainText("No dev server is running for this task");
  await expect(panel).toContainText("pnpm dev");
  await windowStill(page, "task-preview-idle");
  await panel.getByRole("button", { name: "Change the command" }).click();
  await expect(page.getByRole("textbox", { name: "Command" })).toBeVisible();
  await expect(page.getByText("Empty uses the default: pnpm dev."))
    .toHaveCount(0);
  await expect(page.getByText("every task in acme/api-service"))
    .toBeVisible();
  await windowStill(page, "task-preview-change-command");
  await page.getByRole("button", { name: "Cancel" }).click();
  await panel.getByRole("button", { name: "Start dev server" }).click();
  await expect(panel).toContainText("Starting pnpm dev on build-box");
  expect(seen.starts).toBe(1);
  await windowStill(page, "task-preview-starting");
  setCurrent(readyStart());
  await expect(panel.getByRole("button", { name: "Stop" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(panel).toContainText("pnpm dev on build-box · port 5173");
  await expect(panel).toContainText("localhost:5173");
  const frame = page.frameLocator(
    'iframe[title="Preview of Authoritative task"]',
  );
  await expect(frame.getByRole("heading", { name: "Checkout page" }))
    .toBeVisible();
  expect(seen.accesses).toBeGreaterThan(0);
  const phone = (page.viewportSize()?.width ?? 1280) <= 743;
  if (phone) {
    await expect(panel.getByRole("radio", { name: "Laptop" })).toHaveCount(0);
  } else {
    const stage = page.locator('[data-ui-component="previewFrame"]');
    await panel.getByRole("radio", { name: "Laptop" }).check();
    await expect(stage).toHaveAttribute("data-device", "");
    await expect(panel.getByRole("button", { name: "Open in a new tab" }))
      .toBeInViewport();
    await expect(panel.getByRole("button", { name: "Stop" })).toBeInViewport();
    const panelBox = await panel.boundingBox();
    const stageBox = await stage.boundingBox();
    expect(stageBox!.x + stageBox!.width).toBeLessThanOrEqual(
      panelBox!.x + panelBox!.width,
    );
    await windowStill(page, "task-preview-ready-laptop");
    await panel.getByRole("radio", { name: "Phone" }).check();
    await windowStill(page, "task-preview-ready-phone");
    await panel.getByRole("radio", { name: "Fit" }).check();
  }
  await windowStill(page, "task-preview-ready");
  await panel.getByRole("button", { name: "Stop" }).click();
  await expect(panel).toContainText("No dev server is running for this task");
  expect(seen.stops).toBe(1);
});

test("Preview says why a start failed and offers the next step", async ({ page }) => {
  const { panel } = await openPreviewTab(page, {
    start: () =>
      previewStart({
        status: "failed",
        failureCode: "port_not_found",
        logTail: "VITE v6 ready\nlistening",
      }),
  });
  await expect(panel).toContainText("Bakery can't find the port pnpm dev uses");
  await windowStill(page, "task-preview-port-not-found");
  await expect(panel.getByRole("button", { name: "Set the port" }))
    .toBeVisible();
  await panel.getByRole("button", { name: "Set the port" }).click();
  await expect(page.getByRole("spinbutton", { name: "Port" })).toBeFocused();
  await windowStill(page, "task-preview-set-port");
  await page.getByRole("button", { name: "Cancel" }).click();
  await panel.getByRole("button", { name: "Show the log" }).click();
  await expect(panel).toContainText("listening");
});

test("Preview names an exited command and an offline machine", async ({ page }) => {
  const exited = await openPreviewTab(page, {
    start: () =>
      previewStart({
        status: "failed",
        failureCode: "command_exited",
        failureDetail: "The command exited with code 1.",
        logTail: "error: cannot find module 'vite'",
      }),
  });
  await expect(exited.panel).toContainText("The dev server stopped");
  await expect(exited.panel).toContainText(
    "stopped on build-box with exit code 1.",
  );
  await expect(exited.panel).toContainText(
    "Find the cause in the last lines, fix it, then start it again.",
  );
  await expect(exited.panel).toContainText("cannot find module 'vite'");
  await windowStill(page, "task-preview-exited");
});

test("Preview says the machine is offline and Start again asks once more", async ({ page }) => {
  const { panel, seen } = await openPreviewTab(page, {
    start: () =>
      previewStart({ status: "failed", failureCode: "machine_offline" }),
    onStart: () =>
      previewStart({ status: "failed", failureCode: "machine_offline" }),
  });
  await expect(panel).toContainText(
    "build-box is offline, so the preview can't start.",
  );
  await expect(panel).toContainText(
    "When it's back online, start the preview again.",
  );
  await expect(panel.getByRole("button")).toHaveCount(1);
  await windowStill(page, "task-preview-offline");
  await panel.getByRole("button", { name: "Start again" }).click();
  await expect.poll(() => seen.starts).toBe(1);
  await expect(panel).toContainText(
    "build-box is offline, so the preview can't start.",
  );
  await expect(panel).toContainText(
    "Bakery checked again, and it's still offline. When it's back online, start the preview again.",
  );
  await expect(panel.locator('[data-ui-region="tool-preview-start-failure"]'))
    .toHaveCount(0);
  await windowStill(page, "task-preview-offline-after-start-again");
});

test("Preview reads a failed start with no command without an empty name", async ({ page }) => {
  const { panel } = await openPreviewTab(page, {
    start: () =>
      previewStart({
        status: "failed",
        failureCode: "job_failed",
        command: "",
      }),
  });
  await expect(panel).toContainText(
    "Something went wrong while starting the dev server on build-box.",
  );
  await windowStill(page, "task-preview-failed-no-command");
});

test("Preview with a repository Bakery has not read yet claims neither a missing script nor a failed read", async ({ page }) => {
  const { panel } = await openPreviewTab(page, { command: "unseen" });
  await expect(panel).toContainText(
    "Bakery hasn't read this repository's package.json yet, so it doesn't know what to run.",
  );
  await expect(panel).not.toContainText("has no dev script");
  await expect(panel).not.toContainText("could not read");
  await windowStill(page, "task-preview-not-read-yet");
  await panel.getByRole("button", { name: "Set the command" }).click();
  await expect(page.getByRole("textbox", { name: "Command" })).toBeVisible();
});

test("the command form keeps Port under a disclosure of that name and says when to set it", async ({ page }) => {
  const { panel } = await openPreviewTab(page, { command: "none" });
  await panel.getByRole("button", { name: "Set the command" }).click();
  const help =
    "Bakery finds the port from what the dev server prints and the ports it opens. Set one only if Bakery can't find it. Bakery also passes it to the command as PORT.";
  await expect(page.getByText("Advanced", { exact: true })).toHaveCount(0);
  await expect(page.getByText(help)).toBeHidden();
  await windowStill(page, "task-preview-command-form-port-closed");
  await page.getByRole("button", { name: "Port", exact: true }).click();
  await expect(page.getByText(help)).toBeVisible();
  await windowStill(page, "task-preview-command-form-port-open");
});

test("Preview with no command asks an administrator to set one and opens the form", async ({ page }) => {
  const { panel } = await openPreviewTab(page, { command: "none" });
  await expect(panel).toContainText("package.json has no dev script");
  await windowStill(page, "task-preview-no-command");
  await panel.getByRole("button", { name: "Set the command" }).click();
  await expect(page.getByRole("textbox", { name: "Command" })).toBeVisible();
  await windowStill(page, "task-preview-command-form");
});

test("Preview reads a refused start from the server's reason", async ({ page }) => {
  const { panel, seen } = await openPreviewTab(page, {
    startRefusal: {
      status: 409,
      code: "STATE_CONFLICT",
      reason: "preview_machine_offline",
    },
  });
  await panel.getByRole("button", { name: "Start dev server" }).click();
  await expect(panel).toContainText(
    "The machine that ran this task is offline, so the preview can't start.",
  );
  await windowStill(page, "task-preview-refused");
  await panel.getByRole("button", { name: "Start dev server" }).click();
  expect(seen.starts).toBe(2);
  expect(new Set(seen.startKeys).size).toBeGreaterThanOrEqual(1);
});

const previewFrameOf = (page: Page) =>
  page.frameLocator('iframe[title="Preview of Authoritative task"]');

test("Open in a new tab posts the grant in a form body to the preview's own origin", async ({ page }) => {
  const { panel, seen } = await openPreviewTab(page, { start: readyStart });
  await expect(
    previewFrameOf(page).getByRole("heading", { name: "Checkout page" }),
  ).toBeVisible();
  const posted = page.context().waitForEvent(
    "request",
    (request) => request.url().startsWith(`${PREVIEW_ORIGIN}/exchange`),
  );
  await panel.getByRole("button", { name: "Open in a new tab" }).click();
  const request = await posted;
  expect(request.method()).toBe("POST");
  expect(request.url()).toBe(`${PREVIEW_ORIGIN}/exchange`);
  expect(request.postData()).toBe(`grant=${"g".repeat(43)}`);
  expect(seen.accesses).toBeGreaterThan(1);
});

test("Preview says once when the new tab could not be opened and a second try can", async ({ page }) => {
  const { panel, seen } = await openPreviewTab(page, { start: readyStart });
  await expect(
    previewFrameOf(page).getByRole("heading", { name: "Checkout page" }),
  ).toBeVisible();
  seen.accessStatus = 409;
  await panel.getByRole("button", { name: "Open in a new tab" }).click();
  await expect(panel.getByRole("alert")).toHaveCount(1);
  await expect(panel.getByRole("alert")).toContainText(
    "Bakery couldn't open the preview.",
  );
  await windowStill(page, "task-preview-open-tab-failed");
  seen.accessStatus = 201;
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(
    previewFrameOf(page).getByRole("heading", { name: "Checkout page" }),
  ).toBeVisible();
});

test("Preview says so when the frame could not be opened and loads it on Try again", async ({ page }) => {
  const { panel, seen } = await openPreviewTab(page, {
    start: readyStart,
    accessStatus: 409,
  });
  await expect(panel.getByRole("alert")).toContainText(
    "Bakery couldn't open the preview.",
  );
  const failedAccesses = seen.accesses;
  seen.accessStatus = 201;
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(
    previewFrameOf(page).getByRole("heading", { name: "Checkout page" }),
  ).toBeVisible();
  expect(seen.accesses).toBeGreaterThan(failedAccesses);
});

for (const role of ["admin", "member"] as const) {
  test(`Preview tells a ${role} the deployment has no preview address, with nothing to retry`, async ({ page }) => {
    const { panel, seen } = await openPreviewTab(page, {
      start: readyStart,
      accessStatus: 409,
      accessReason: "preview_origin_not_configured",
      role,
    });
    const expected = role === "admin"
      ? "Previews need a preview address on this Bakery server. Whoever runs the server sets BAKERY_ARTIFACT_PREVIEW_ORIGIN and restarts it."
      : "Previews aren't turned on for this Bakery yet. Ask an administrator to turn them on.";
    await expect(panel.getByRole("alert")).toHaveText(expected);
    await expect(panel.getByRole("button", { name: "Try again" })).toHaveCount(
      0,
    );
    await expect(panel.getByRole("button", { name: "Open in a new tab" }))
      .toHaveCount(0);
    await expect(panel.getByRole("alert")).toHaveCount(1);
    await expect(panel.getByRole("button", { name: "Reload the preview" }))
      .toHaveCount(0);
    await expect(panel.getByLabel("Preview width")).toHaveCount(0);
    await expect(panel.getByText("localhost:5173")).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "Stop" })).toBeVisible();
    expect(seen.accesses).toBeGreaterThan(0);
    await windowStill(page, `task-preview-no-origin-${role}`);
  });
}

test("a stop that fails says so, keeps the preview running and can be tried again", async ({ page }) => {
  const { panel, seen } = await openPreviewTab(page, {
    start: readyStart,
    stopStatus: 409,
  });
  await panel.getByRole("button", { name: "Stop" }).click();
  await expect(panel.getByRole("alert")).toHaveCount(1);
  await expect(panel.getByRole("alert")).toContainText(
    "Bakery couldn't stop the preview. Press Stop to try again.",
  );
  await expect(panel).toContainText("localhost:5173");
  await expect(panel.getByRole("button", { name: "Stop" })).toBeEnabled();
  expect(seen.stops).toBe(1);
  await windowStill(page, "task-preview-stop-failed");
  seen.stopStatus = 200;
  await panel.getByRole("button", { name: "Stop" }).click();
  await expect(panel).toContainText("No dev server is running for this task");
  await expect(panel.getByRole("alert")).toHaveCount(0);
  expect(seen.stops).toBe(2);
});

test("a stop that fails while the preview is starting says so and can be tried again", async ({ page }) => {
  const { panel, seen } = await openPreviewTab(page, { stopStatus: 409 });
  await panel.getByRole("button", { name: "Start dev server" }).click();
  await expect(panel).toContainText("Starting pnpm dev on build-box");
  await panel.getByRole("button", { name: "Stop" }).click();
  await expect(panel.getByRole("alert")).toHaveCount(1);
  await expect(panel.getByRole("alert")).toContainText(
    "Bakery couldn't stop the preview. Press Stop to try again.",
  );
  await expect(panel).toContainText("Starting pnpm dev on build-box");
  await expect(panel.getByRole("button", { name: "Stop" })).toBeEnabled();
  expect(seen.stops).toBe(1);
  await windowStill(page, "task-preview-starting-stop-failed");
  seen.stopStatus = 200;
  await panel.getByRole("button", { name: "Stop" }).click();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  expect(seen.stops).toBe(2);
});

const SIDE_CHAT_ID = "00000000-0000-4000-8000-0000000007d0";
const sideUuid = (n: number) =>
  `00000000-0000-4000-8000-${(0x7e0 + n).toString(16).padStart(12, "0")}`;

type AgentChoice = {
  agentId: string;
  name: string;
  state: string;
  model: string | null;
  answersChat: boolean;
};

const answeringAgent = (
  suffix: string,
  name: string,
  state = "ready",
  answersChat = true,
): AgentChoice => ({
  agentId: `00000000-0000-4000-8000-0000000004${suffix}`,
  name,
  state,
  model: state === "ready" ? "gpt-6.2-sol" : null,
  answersChat,
});
const DRAFTING = answeringAgent("01", "Drafting agent");
const EDITING = answeringAgent("02", "Editing agent");
const OLD_DRAFTER = answeringAgent("03", "Old drafter", "turned_off");
const CODEX = answeringAgent("04", "Codex agent", "ready", false);

function sideChatWorld() {
  let sequence = 0;
  let counter = 0;
  const messages: Record<string, unknown>[] = [];
  const turns: Record<string, unknown>[] = [];
  const seen = {
    posts: [] as Record<string, unknown>[],
    cancels: 0,
    retries: 0,
    mainPosts: 0,
    mainBodies: [] as string[],
    puts: [] as {
      ifMatch: string | undefined;
      body: Record<string, unknown>;
    }[],
  };
  const stamp = () =>
    new Date(Date.UTC(2026, 0, 1, 0, 2, counter)).toISOString();
  const world = {
    seen,
    messages,
    turns,
    failPostsWith: null as number | null,
    failCancelWith: null as number | null,
    hold: null as Promise<void> | null,
    release: () => {},
    failOpen: false,
    agents: [DRAFTING, EDITING, OLD_DRAFTER] as AgentChoice[],
    putMode: "ok" as "ok" | "hold" | "error" | "clash",
    releasePut: (() => {}) as () => void,
    defaults: {
      writer: null,
      reviewer: null,
      answering: null,
      answerer: DRAFTING as AgentChoice | null,
      version: 1,
    },
    ask(body: string, clientMessageId: string) {
      sequence += 1;
      counter += 1;
      const messageId = sideUuid(counter * 2);
      messages.push({
        id: messageId,
        conversationId: SIDE_CHAT_ID,
        authorId: "00000000-0000-4000-8000-000000000001",
        agentSessionId: null,
        messageType: "user",
        body,
        clientMessageId,
        replyToId: null,
        createdAt: stamp(),
        updatedAt: stamp(),
        version: 1,
        sequence: String(sequence),
        intent: "agent_request",
        commentContext: null,
        reasoning: null,
        reasoningDurationMs: null,
      });
      const turn = {
        id: sideUuid(counter * 2 + 1),
        conversationId: SIDE_CHAT_ID,
        triggerMessageId: messageId,
        agentSessionId: null,
        status: "queued",
        contextThroughSequence: null,
        finishedAt: null,
        failure: null,
        createdAt: stamp(),
        updatedAt: stamp(),
        version: 1,
        agentWaitReason: null,
        agentWaitAgentKey: null,
        agentWaitMachines: [],
      };
      turns.push(turn);
      return { messageId, turn };
    },
    answer(text: string) {
      const turn = turns.at(-1)!;
      sequence += 1;
      counter += 1;
      messages.push({
        id: sideUuid(counter * 2 + 100),
        conversationId: SIDE_CHAT_ID,
        authorId: null,
        agentSessionId: null,
        messageType: "assistant",
        body: text,
        clientMessageId: `answer-${counter}`,
        replyToId: null,
        createdAt: stamp(),
        updatedAt: stamp(),
        version: 1,
        sequence: String(sequence),
        intent: "agent_output",
        commentContext: null,
        reasoning: null,
        reasoningDurationMs: null,
      });
      turn.status = "completed";
      turn.finishedAt = stamp();
      turn.version = (turn.version as number) + 1;
    },
    fallback(text: string) {
      sequence += 1;
      counter += 1;
      messages.push({
        id: sideUuid(counter * 2 + 200),
        conversationId: SIDE_CHAT_ID,
        authorId: null,
        agentSessionId: null,
        messageType: "system",
        body: text,
        clientMessageId: `fallback-${counter}`,
        replyToId: null,
        createdAt: stamp(),
        updatedAt: stamp(),
        version: 1,
        sequence: String(sequence),
        intent: "agent_output",
        commentContext: null,
        reasoning: null,
        reasoningDurationMs: null,
      });
    },
    fail(detail: string) {
      const turn = turns.at(-1)!;
      turn.status = "failed";
      turn.finishedAt = stamp();
      turn.version = (turn.version as number) + 1;
      turn.failure = {
        type: "about:blank",
        title: "Agent failed",
        status: 502,
        code: "SIDE_CHAT_ANSWER_MISSING",
        detail,
        requestId: "00000000-0000-4000-8000-000000000110",
        traceId: "00000000-0000-4000-8000-000000000111",
        retryable: true,
      };
    },
    failWithoutAnsweringAgent() {
      const turn = turns.at(-1)!;
      turn.status = "failed";
      turn.finishedAt = stamp();
      turn.version = (turn.version as number) + 1;
      turn.failure = {
        type: "about:blank",
        title: "Conversation agent is not configured",
        status: 409,
        code: "coordinator_unconfigured",
        detail: "No enabled coordinator agent version is available.",
        requestId: "00000000-0000-4000-8000-000000000112",
        traceId: "00000000-0000-4000-8000-000000000113",
        retryable: false,
      };
    },
  };
  return world;
}

async function openChatTab(
  page: Page,
  options: {
    mainSendStatus?: number;
    mainDraft?: string;
    holdOpen?: boolean;
    role?: "admin" | "member";
    answerer?: AgentChoice | null;
    agents?: AgentChoice[];
  } = {},
) {
  const phone = (page.viewportSize()?.width ?? 1280) <= 743;
  await page.setViewportSize(
    phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
  );
  await mockSession(page, { runStatus: "completed", steps: [] });
  await page.route(
    `**/v1/tasks/${id}`,
    (route) => route.fulfill({ json: { ...task, currentRunId: runId } }),
  );
  await quietTaskReads(page);
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}/effective-access`,
    (route) =>
      route.fulfill({
        json: {
          organizationId: MOCK_ORGANIZATION_ID,
          role: options.role ?? "admin",
          capabilities: [],
        },
      }),
  );
  const world = sideChatWorld();
  if (options.answerer !== undefined) {
    world.defaults.answerer = options.answerer;
  }
  if (options.agents !== undefined) world.agents = options.agents;
  await page.route(
    "**/v1/agent-defaults/options*",
    (route) =>
      route.fulfill({ json: { items: world.agents, nextCursor: null } }),
  );
  await page.route("**/v1/agent-defaults", async (route) => {
    if (route.request().method() !== "PUT") {
      return route.fulfill({ json: world.defaults });
    }
    const body = route.request().postDataJSON() as Record<string, unknown>;
    world.seen.puts.push({
      ifMatch: route.request().headers()["if-match"],
      body,
    });
    if (world.putMode === "error") {
      return route.fulfill({
        status: 500,
        contentType: "application/problem+json",
        json: {
          type: "about:blank",
          title: "Internal error",
          status: 500,
          code: "INTERNAL_ERROR",
          detail: "The server could not save the change.",
          requestId: "00000000-0000-4000-8000-000000000110",
          traceId: "00000000-0000-4000-8000-000000000111",
          retryable: false,
        },
      });
    }
    if (world.putMode === "clash") {
      world.defaults = {
        ...world.defaults,
        answering: DRAFTING,
        answerer: DRAFTING,
        version: world.defaults.version + 1,
      };
      return route.fulfill({
        status: 412,
        contentType: "application/problem+json",
        json: {
          type: "about:blank",
          title: "VERSION_CONFLICT",
          status: 412,
          code: "VERSION_CONFLICT",
          detail: "The server refused the request.",
          requestId: "00000000-0000-4000-8000-000000000110",
          traceId: "00000000-0000-4000-8000-000000000111",
          retryable: false,
        },
      });
    }
    if (world.putMode === "hold") {
      await new Promise<void>((resolve) => {
        world.releasePut = resolve;
      });
    }
    const chosen = world.agents.find((agent) =>
      agent.agentId === body.answeringAgentId
    ) ?? null;
    world.defaults = {
      ...world.defaults,
      answering: chosen,
      answerer: chosen ?? world.defaults.answerer,
      version: world.defaults.version + 1,
    };
    return route.fulfill({ json: world.defaults });
  });
  if (options.holdOpen) {
    world.hold = new Promise<void>((resolve) => {
      world.release = resolve;
    });
  }
  await page.route("**/v1/conversations", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    if (world.hold) await world.hold;
    if (world.failOpen) {
      return route.fulfill({
        status: 503,
        contentType: "application/problem+json",
        json: {
          ...controlProblem(409),
          status: 503,
          title: "Unavailable",
          code: "SERVICE_UNAVAILABLE",
        },
      });
    }
    return route.fulfill({
      status: 201,
      json: {
        id: SIDE_CHAT_ID,
        applicationId: null,
        repositoryId: null,
        title: "Authoritative task",
        createdBy: "00000000-0000-4000-8000-000000000001",
        archivedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        version: 1,
      },
    });
  });
  await page.route(`**/v1/conversations/${SIDE_CHAT_ID}/messages*`, (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      world.seen.posts.push(body);
      if (world.failPostsWith !== null) {
        return route.fulfill({
          status: world.failPostsWith,
          contentType: "application/problem+json",
          json: {
            ...controlProblem(409),
            status: world.failPostsWith,
            title: "Unavailable",
            code: "SERVICE_UNAVAILABLE",
          },
        });
      }
      const { messageId } = world.ask(
        String(body.body),
        String(body.clientMessageId),
      );
      return route.fulfill({
        status: 201,
        json: world.messages.find((message) => message.id === messageId),
      });
    }
    return route.fulfill({
      json: { items: [...world.messages].reverse(), nextCursor: null },
    });
  });
  await page.route(
    `**/v1/conversations/${SIDE_CHAT_ID}/turns*`,
    (route) =>
      route.fulfill({
        json: { items: [...world.turns].reverse(), nextCursor: null },
      }),
  );
  await page.route("**/v1/conversation-turns/*/cancel", (route) => {
    world.seen.cancels += 1;
    if (world.failCancelWith !== null) {
      return route.fulfill({
        status: world.failCancelWith,
        contentType: "application/problem+json",
        json: {
          ...controlProblem(409),
          status: world.failCancelWith,
          title: "Unavailable",
          code: "SERVICE_UNAVAILABLE",
        },
      });
    }
    const turn = world.turns.at(-1)!;
    turn.status = "canceled";
    turn.version = (turn.version as number) + 1;
    return route.fulfill({ json: turn });
  });
  await page.route("**/v1/conversation-turns/*/retry", (route) => {
    world.seen.retries += 1;
    const turn = world.turns.at(-1)!;
    turn.status = "queued";
    turn.failure = null;
    turn.version = (turn.version as number) + 1;
    return route.fulfill({ json: turn });
  });
  await page.route(
    `**/v1/conversations/00000000-0000-4000-8000-000000000006/messages*`,
    (route) => {
      if (route.request().method() !== "POST") {
        return route.fulfill({ json: { items: [], nextCursor: null } });
      }
      world.seen.mainPosts += 1;
      world.seen.mainBodies.push(
        String((route.request().postDataJSON() as { body: string }).body),
      );
      if (options.mainSendStatus === 403) {
        return route.fulfill({
          status: 403,
          contentType: "application/problem+json",
          json: controlProblem(403),
        });
      }
      const sent = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({
        status: 201,
        json: {
          id: sideUuid(900),
          conversationId: "00000000-0000-4000-8000-000000000006",
          authorId: "00000000-0000-4000-8000-000000000001",
          agentSessionId: null,
          messageType: "user",
          body: sent.body,
          clientMessageId: sent.clientMessageId,
          replyToId: null,
          createdAt: "2026-01-01T00:03:00.000Z",
          updatedAt: "2026-01-01T00:03:00.000Z",
          version: 1,
          sequence: "1",
          intent: sent.intent,
          commentContext: null,
          reasoning: null,
          reasoningDurationMs: null,
        },
      });
    },
  );
  await page.goto(`/tasks/${id}`);
  if (options.mainDraft !== undefined) {
    await page.getByRole("textbox", { name: "Message this task", exact: true })
      .fill(options.mainDraft);
  }
  await openTool(page, "Chat");
  await page.mouse.move(5, 5);
  const panel = page.getByRole("tabpanel", { name: "Chat" });
  return {
    world,
    panel,
    phone,
    field: panel.getByRole("textbox", {
      name: "Ask the agent about this task",
    }),
    mainField: page.getByRole("textbox", {
      name: "Message this task",
      exact: true,
    }),
  };
}

test("the side chat answers a question and moves it into the task message", async ({ page }) => {
  const { world, panel, phone, field, mainField } = await openChatTab(page, {
    mainDraft: "First, a note.",
  });
  await expect(panel).toContainText("Ask the agent on the side");
  await expect(panel.getByRole("button", { name: "What is left to do?" }))
    .toBeVisible();
  await windowStill(page, "task-chat-empty");
  await field.fill("Which tests cover this?");
  await panel.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(panel.getByText("Reading the task")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Stop" })).toBeVisible();
  await windowStill(page, "task-chat-pending");
  expect(world.seen.posts).toHaveLength(1);
  expect(world.seen.posts[0]).toMatchObject({
    body: "Which tests cover this?",
    intent: "agent_request",
  });
  world.answer("The unit tests in tests/unit cover the parser.");
  await expect(panel).toContainText(
    "The unit tests in tests/unit cover the parser.",
    { timeout: 20_000 },
  );
  await expect(panel.getByRole("button", { name: "Ask", exact: true }))
    .toBeDisabled();
  await windowStill(page, "task-chat-ready");
  await panel.getByRole("button", { name: "Send to task" }).click();
  if (!phone) {
    await expect(panel.getByText("Added to your message")).toBeVisible();
  }
  await expect(mainField).toHaveValue(
    "First, a note.\n\nFrom my side chat:\n> Q: Which tests cover this?\n> A: The unit tests in tests/unit cover the parser.\n\n",
  );
  await expect(mainField).toBeFocused();
  expect(world.seen.mainPosts).toBe(0);
  await windowStill(page, "task-chat-sent-to-task");
  if (!phone) {
    await expect(panel.getByText("Added to your message")).toHaveCount(0, {
      timeout: 6000,
    });
  }
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => world.seen.mainPosts).toBe(1);
  expect(world.seen.mainBodies[0]).toBe(
    "First, a note.\n\nFrom my side chat:\n> Q: Which tests cover this?\n> A: The unit tests in tests/unit cover the parser.",
  );
  expect(world.seen.posts).toHaveLength(1);
});

test("the side chat stops an answer and asks again", async ({ page }) => {
  const { world, panel, field } = await openChatTab(page);
  await field.fill("What changed?");
  await field.press("Enter");
  await expect(panel.getByRole("button", { name: "Stop" })).toBeEnabled({
    timeout: 10_000,
  });
  await panel.getByRole("button", { name: "Stop" }).click();
  await expect(panel.getByText("Stopped.")).toBeVisible();
  expect(world.seen.cancels).toBe(1);
  await windowStill(page, "task-chat-stopped");
  await panel.getByRole("button", { name: "Ask again", exact: true }).click();
  await expect.poll(() => world.seen.posts.length).toBe(2);
  expect(world.seen.posts[1]).toMatchObject({ body: "What changed?" });
});

test("the side chat shows it is loading before it opens", async ({ page }) => {
  const { world, panel, field } = await openChatTab(page, { holdOpen: true });
  await expect(panel.getByRole("status", { name: "Loading the chat" }))
    .toBeVisible();
  await windowStill(page, "task-chat-loading");
  world.release();
  await expect(field).toBeEnabled();
});

test("the side chat says when Stop did not go through", async ({ page }) => {
  const { world, panel, field } = await openChatTab(page);
  world.failCancelWith = 503;
  await field.fill("What changed?");
  await field.press("Enter");
  await expect(panel.getByRole("button", { name: "Stop" })).toBeEnabled({
    timeout: 10_000,
  });
  await panel.getByRole("button", { name: "Stop" }).click();
  await expect(panel.getByRole("alert")).toContainText("didn't go through");
  expect(world.seen.cancels).toBe(1);
  await expect(panel.getByText("Stopped.")).toHaveCount(0);
});

test("the side chat keeps a question that did not send and sends it again", async ({ page }) => {
  const { world, panel, field } = await openChatTab(page);
  world.failPostsWith = 503;
  await field.fill("What is left to do?");
  await field.press("Enter");
  await expect(panel.getByText("Not sent.")).toBeVisible();
  await expect(panel.getByText("What is left to do?")).toBeVisible();
  await windowStill(page, "task-chat-not-sent");
  world.failPostsWith = null;
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect(panel.getByText("Reading the task")).toBeVisible();
  expect(world.seen.posts).toHaveLength(2);
});

test("the side chat says an answer failed and retries it", async ({ page }) => {
  const { world, panel, field } = await openChatTab(page);
  await field.fill("Why did the build fail?");
  await field.press("Enter");
  await expect(panel.getByText("Reading the task")).toBeVisible();
  world.fail("The agent session ended before it answered.");
  await expect(panel.getByText("The agent can't answer right now"))
    .toBeVisible({ timeout: 20_000 });
  await expect(panel).toContainText(
    "The agent session ended before it answered.",
  );
  await windowStill(page, "task-chat-answer-failed");
  await panel.getByRole("button", { name: "Ask again", exact: true }).click();
  await expect.poll(() => world.seen.retries).toBe(1);
});

test.describe("with a touch screen", () => {
  test.use({ hasTouch: true });

  test("the Change control in the hint is a full touch target", async ({ page }) => {
    const { panel } = await openChatTab(page, { role: "admin" });
    const change = panel.locator('[data-slot="chat-footnote"]').getByRole(
      "button",
      { name: "Change" },
    );
    await expect(change).toBeVisible();
    const box = await change.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  });
});

test("the side chat names the agent that answers and lets an administrator change it", async ({ page }) => {
  const { world, panel } = await openChatTab(page, { role: "admin" });
  const footnote = panel.locator('[data-slot="chat-footnote"]');
  await expect(footnote).toContainText(
    "Only you see this chat. Drafting agent answers, using gpt-6.2-sol.",
  );
  await windowStill(page, "task-chat-answerer-hint-admin");
  await footnote.getByRole("button", { name: "Change" }).click();
  const choice = page.getByRole("combobox", { name: "Answering model" });
  await expect(
    choice.getByRole("option", { name: "Editing agent · gpt-6.2-sol" }),
  )
    .toBeAttached();
  await expect(choice.getByRole("option", { name: "Old drafter (turned off)" }))
    .toBeDisabled();
  await choice.selectOption(EDITING.agentId);
  await windowStill(page, "task-chat-answerer-picker");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => world.seen.puts.length).toBe(1);
  expect(world.seen.puts[0]).toEqual({
    ifMatch: '"v1"',
    body: {
      writerAgentId: null,
      reviewerAgentId: null,
      answeringAgentId: EDITING.agentId,
    },
  });
  await expect(footnote).toContainText(
    "Editing agent answers, using gpt-6.2-sol.",
  );
});

test(
  "the answering agent opens in a popover on a desktop and a bottom sheet on a phone",
  async ({ page }, testInfo) => {
    const { panel } = await openChatTab(page, { role: "admin" });
    await panel.locator('[data-slot="chat-footnote"]').getByRole("button", {
      name: "Change",
    }).click();
    const picker = page.locator('[data-ui-region="answering-agent-picker"]');
    await expect(picker).toBeVisible();
    await expect(picker.getByRole("combobox", { name: "Answering model" }))
      .toBeVisible();
    if (testInfo.project.name !== "mobile") {
      await expect(picker).toHaveAttribute("data-slot", "popover-content");
      return;
    }
    await expect(picker).toHaveAttribute("data-slot", "sheet-content");
    await expect(picker).toHaveAttribute("data-side", "bottom");
    await expect(page.getByRole("dialog", { name: "Answering model" }))
      .toBeVisible();
  },
);

test("a side chat whose chosen agent cannot answer is answered by the next one with one line saying so", async ({ page }) => {
  const { world, panel, field } = await openChatTab(page, {
    role: "admin",
    answerer: DRAFTING,
    agents: [DRAFTING, EDITING, OLD_DRAFTER, CODEX],
  });
  await field.fill("What is left?");
  await field.press("Enter");
  await expect(panel.getByText("Reading the task")).toBeVisible();
  world.fallback("Codex agent can't answer here, so Drafting agent answered.");
  world.answer("Only the docs are left.");
  await expect(panel).toContainText("Only the docs are left.", {
    timeout: 20_000,
  });
  const line = panel.locator(
    '[data-ui-region="tool-chat-answerer-fallback"]',
  );
  await expect(line).toHaveCount(1);
  await expect(line).toHaveText(
    "Codex agent can't answer here, so Drafting agent answered.",
  );
  await expect(panel.getByText("Change below")).toHaveCount(0);
  await expect(panel.getByText("The agent can't answer right now"))
    .toHaveCount(0);
  await windowStill(page, "task-chat-answerer-fallback");
});

test("a side chat whose answerer cannot answer says so and does not offer it", async ({ page }) => {
  const { panel } = await openChatTab(page, {
    role: "admin",
    answerer: CODEX,
    agents: [DRAFTING, EDITING, OLD_DRAFTER, CODEX],
  });
  const footnote = panel.locator('[data-slot="chat-footnote"]');
  await expect(footnote).toContainText(
    "Only you see this chat. Codex agent can't answer here.",
  );
  await expect(footnote).not.toContainText("Change below");
  await expect(footnote).not.toContainText("Codex agent answers");
  await expect(footnote).not.toContainText("claude_code harness");
  await windowStill(page, "task-chat-answerer-cannot-answer");
  await footnote.getByRole("button", { name: "Change" }).click();
  const choice = page.getByRole("combobox", { name: "Answering model" });
  await expect(
    choice.getByRole("option", { name: "Drafting agent · gpt-6.2-sol" }),
  ).toBeAttached();
  await expect(choice.getByRole("option", { name: /Codex agent/ }))
    .toHaveCount(0);
});

test("the side chat shows a member who answers and no way to change it", async ({ page }) => {
  const { panel } = await openChatTab(page, { role: "member" });
  const footnote = panel.locator('[data-slot="chat-footnote"]');
  await expect(footnote).toContainText(
    "Drafting agent answers, using gpt-6.2-sol.",
  );
  await expect(footnote.getByRole("button", { name: "Change" })).toHaveCount(0);
  await windowStill(page, "task-chat-answerer-hint-member");
});

test("an administrator chooses the answering agent in the card and the question is asked again", async ({ page }) => {
  const { world, panel, field } = await openChatTab(page, {
    role: "admin",
    answerer: null,
  });
  await field.fill("Why did the build fail?");
  await field.press("Enter");
  await expect(panel.getByText("Reading the task")).toBeVisible();
  world.failWithoutAnsweringAgent();
  await expect(panel.getByText("No model answers questions here yet"))
    .toBeVisible({ timeout: 20_000 });
  await expect(panel).toContainText(
    "Choose the model that answers chat questions. It reads the task and doesn't change code.",
  );
  await expect(panel.getByRole("button", { name: "Ask again", exact: true }))
    .toHaveCount(0);
  await expect(panel.getByRole("link", { name: "More in Default models" }))
    .toHaveAttribute("href", "/settings/organization/default-agents");
  const choice = panel.getByRole("combobox", { name: "Answering model" });
  await expect(panel.getByRole("button", { name: "Save and ask again" }))
    .toBeEnabled();
  await expect(choice).toHaveValue(DRAFTING.agentId);
  await expect(choice.getByRole("option", { name: "Not chosen" }))
    .toHaveCount(0);
  await windowStill(page, "task-chat-no-answerer-admin");
  await choice.selectOption(EDITING.agentId);
  await panel.getByRole("button", { name: "Save and ask again" }).click();
  await expect.poll(() => world.seen.puts.length).toBe(1);
  expect(world.seen.puts[0]?.body).toEqual({
    writerAgentId: null,
    reviewerAgentId: null,
    answeringAgentId: EDITING.agentId,
  });
  await expect.poll(() => world.seen.retries).toBe(1);
  world.answer(
    "The build failed because the lint step found an unused import.",
  );
  await expect(panel.getByText("found an unused import")).toBeVisible({
    timeout: 20_000,
  });
  await expect(panel.getByText("No model answers questions here yet"))
    .toHaveCount(0);
  await windowStill(page, "task-chat-answered-after-choosing");
});

test("the card shows saving, a failed save and a change made by someone else", async ({ page }) => {
  const { world, panel, field } = await openChatTab(page, {
    role: "admin",
    answerer: null,
  });
  await field.fill("Why did the build fail?");
  await field.press("Enter");
  await expect(panel.getByText("Reading the task")).toBeVisible();
  world.failWithoutAnsweringAgent();
  const save = panel.getByRole("button", { name: "Save and ask again" });
  await expect(save).toBeVisible({ timeout: 20_000 });
  world.putMode = "error";
  await save.click();
  await expect(panel.getByText("That didn't save. Try again.")).toBeVisible();
  await windowStill(page, "task-chat-answerer-save-error");
  world.putMode = "clash";
  await save.click();
  await expect(panel).toContainText(
    "Default models were changed by someone else.",
  );
  await expect(panel.getByRole("combobox", { name: "Answering model" }))
    .toHaveValue(DRAFTING.agentId);
  await windowStill(page, "task-chat-answerer-version-clash");
  world.putMode = "hold";
  await save.click();
  await expect(panel.getByRole("combobox", { name: "Answering model" }))
    .toBeDisabled();
  await expect(save).toHaveAttribute("aria-busy", "true");
  await windowStill(page, "task-chat-answerer-saving");
  world.putMode = "ok";
  world.releasePut();
  await expect.poll(() => world.seen.retries).toBe(1);
});

test("the card says when none of the agents can answer", async ({ page }) => {
  const { world, panel, field } = await openChatTab(page, {
    role: "admin",
    answerer: null,
    agents: [OLD_DRAFTER],
  });
  await field.fill("Why did the build fail?");
  await field.press("Enter");
  await expect(panel.getByText("Reading the task")).toBeVisible();
  world.failWithoutAnsweringAgent();
  await expect(panel).toContainText(
    "None of your models can answer now. Each is turned off or has no way to pay for it.",
    { timeout: 20_000 },
  );
  await expect(panel.getByRole("combobox", { name: "Answering model" }))
    .toHaveCount(0);
  await expect(panel).not.toContainText("Choose the model that answers");
  await expect(panel.getByRole("link", { name: "More in Default models" }))
    .toBeVisible();
  await windowStill(page, "task-chat-no-answerer-none-usable");
});

test("the side chat tells a member no agent answers and to ask an administrator", async ({ page }) => {
  const { world, panel, field } = await openChatTab(page, {
    role: "member",
    answerer: null,
  });
  await field.fill("Why did the build fail?");
  await field.press("Enter");
  await expect(panel.getByText("Reading the task")).toBeVisible();
  world.failWithoutAnsweringAgent();
  await expect(panel.getByText("No model answers questions here yet"))
    .toBeVisible({ timeout: 20_000 });
  await expect(panel).toContainText(
    "Ask an organization administrator to choose one in Settings, Default models.",
  );
  await expect(panel.getByRole("button", { name: "Ask again", exact: true }))
    .toHaveCount(0);
  await expect(panel.getByRole("combobox")).toHaveCount(0);
  await windowStill(page, "task-chat-no-answerer-member");
});

test("a side chat that cannot open says so and keeps its box off", async ({ page }) => {
  const phone = (page.viewportSize()?.width ?? 1280) <= 743;
  await page.setViewportSize(
    phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
  );
  await mockSession(page, { runStatus: "completed", steps: [] });
  await page.route(
    `**/v1/tasks/${id}`,
    (route) => route.fulfill({ json: { ...task, currentRunId: runId } }),
  );
  await quietTaskReads(page);
  await page.route(
    "**/v1/conversations",
    (route) =>
      route.request().method() === "POST"
        ? route.fulfill({
          status: 503,
          contentType: "application/problem+json",
          json: {
            ...controlProblem(409),
            status: 503,
            title: "Unavailable",
            code: "SERVICE_UNAVAILABLE",
          },
        })
        : route.fallback(),
  );
  await page.goto(`/tasks/${id}`);
  await openTool(page, "Chat");
  const panel = page.getByRole("tabpanel", { name: "Chat" });
  await expect(panel.getByText("Can't load this chat")).toBeVisible({
    timeout: 20_000,
  });
  await expect(panel.getByText("Load the chat to ask a question."))
    .toBeVisible();
  await expect(
    panel.getByRole("textbox", { name: "Ask the agent about this task" }),
  )
    .toBeDisabled();
  await windowStill(page, "task-chat-load-failed");
});

test("Send to task is off while the task's own message box refuses messages", async ({ page }) => {
  const { world, panel, field, mainField } = await openChatTab(page, {
    mainSendStatus: 403,
  });
  await field.fill("What is left?");
  await field.press("Enter");
  await expect(panel.getByText("Reading the task")).toBeVisible();
  world.answer("Only the docs.");
  await expect(panel).toContainText("Only the docs.", { timeout: 20_000 });
  await panel.getByRole("button", { name: "Send to task" }).click();
  await page.keyboard.press("Escape");
  await mainField.press("Control+Enter");
  await expect(
    page.getByText(
      "You are not allowed to send messages in this conversation.",
    ),
  ).toBeVisible();
  await openTool(page, "Chat");
  const send = panel.getByRole("button", { name: "Send to task" });
  await expect(send).toHaveAttribute("aria-disabled", "true");
  await expect(panel.getByText("You can't send messages to this task."))
    .toBeVisible();
  await windowStill(page, "task-chat-send-disabled");
});

const SIMULATOR_MACHINE_ID = "00000000-0000-4000-8000-0000000007d0";
const SIMULATOR_PREVIEW_ID = "00000000-0000-4000-8000-0000000007d2";
const SIMULATOR_OTHER_TASK_ID = "00000000-0000-4000-8000-0000000007d3";
const SIMULATOR_DEVICE = "Pixel 9 · Android 16";

function phoneScreenPng(width: number, height: number): Buffer {
  const rows = Buffer.alloc((width * 3 + 1) * height, 255);
  for (let y = 0; y < height; y += 1) rows[y * (width * 3 + 1)] = 0;
  const paint = (
    left: number,
    top: number,
    wide: number,
    tall: number,
    color: readonly [number, number, number],
  ) => {
    for (let y = top; y < Math.min(top + tall, height); y += 1) {
      for (let x = left; x < Math.min(left + wide, width); x += 1) {
        const at = y * (width * 3 + 1) + 1 + x * 3;
        rows[at] = color[0];
        rows[at + 1] = color[1];
        rows[at + 2] = color[2];
      }
    }
  };
  paint(0, 0, width, 24, [255, 255, 255]);
  paint(16, 40, 120, 18, [30, 41, 59]);
  paint(16, 68, 90, 8, [148, 163, 184]);
  paint(16, 96, width - 32, 46, [220, 252, 231]);
  for (let row = 0; row < 5; row += 1) {
    paint(16, 160 + row * 52, width - 32, 44, [241, 245, 249]);
    paint(28, 172 + row * 52, 110, 8, [51, 65, 85]);
    paint(28, 188 + row * 52, 70, 6, [148, 163, 184]);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(8, 8);
  header.writeUInt8(2, 9);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function simulatorStart(over: Record<string, unknown> = {}) {
  return previewStart({
    kind: "simulator",
    step: "boot",
    device: SIMULATOR_DEVICE,
    command: "android-emulator",
    machineId: SIMULATOR_MACHINE_ID,
    machineName: "dev-laptop",
    ...over,
  });
}

function simulatorOverview(over: Record<string, unknown> = {}) {
  return {
    availability: "ready",
    setupReason: null,
    machineId: SIMULATOR_MACHINE_ID,
    machineName: "dev-laptop",
    busyTaskId: null,
    start: null,
    ...over,
  };
}

const simulatorReady = () =>
  simulatorOverview({
    start: simulatorStart({
      status: "ready",
      step: null,
      previewId: SIMULATOR_PREVIEW_ID,
    }),
  });

async function openSimulatorTab(
  page: Page,
  options: {
    overview?: () => Record<string, unknown>;
    onStart?: (count: number) => Record<string, unknown>;
    startRefusal?: { status: number; code: string; reason: string };
    holdStop?: Promise<void>;
    loadFails?: boolean;
    screenStatus?: number;
    screenOkFrames?: number;
    screenAnswers?: () => boolean;
    holdScreen?: Promise<void>;
    inputStatus?: number;
  } = {},
) {
  const phone = (page.viewportSize()?.width ?? 1280) <= 743;
  await page.setViewportSize(
    phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
  );
  await mockSession(page, { runStatus: "completed", steps: [] });
  await page.route(
    `**/v1/tasks/${id}`,
    (route) => route.fulfill({ json: { ...task, currentRunId: runId } }),
  );
  const seen = {
    starts: 0,
    stops: 0,
    accesses: 0,
    screens: [] as string[],
    inputs: [] as Record<string, unknown>[],
    startKeys: [] as string[],
  };
  let current = options.overview?.() ?? simulatorOverview();
  await page.route(
    `**/v1/tasks/${id}/simulator`,
    (route) =>
      options.loadFails
        ? route.fulfill({
          status: 503,
          contentType: "application/problem+json",
          json: {
            ...controlProblem(409),
            status: 503,
            title: "Unavailable",
            code: "SERVICE_UNAVAILABLE",
          },
        })
        : route.fulfill({ json: current }),
  );
  await page.route(`**/v1/tasks/${id}/simulator/start`, (route) => {
    seen.starts += 1;
    seen.startKeys.push(route.request().headers()["idempotency-key"] ?? "");
    if (options.startRefusal) {
      return route.fulfill({
        status: options.startRefusal.status,
        contentType: "application/problem+json",
        json: {
          ...controlProblem(options.startRefusal.status),
          code: options.startRefusal.code,
          reason: options.startRefusal.reason,
        },
      });
    }
    current = options.onStart?.(seen.starts) ??
      simulatorOverview({ start: simulatorStart() });
    return route.fulfill({ status: 202, json: current });
  });
  await page.route(`**/v1/tasks/${id}/simulator/stop`, async (route) => {
    seen.stops += 1;
    await options.holdStop;
    current = simulatorOverview({
      start: simulatorStart({ status: "stopped", step: null }),
    });
    return route.fulfill({ json: current });
  });
  await page.route(`**/v1/tasks/${id}/simulator/input`, (route) => {
    seen.inputs.push(route.request().postDataJSON());
    return options.inputStatus
      ? route.fulfill({
        status: options.inputStatus,
        contentType: "application/problem+json",
        json: {
          ...controlProblem(options.inputStatus),
          code: "STATE_CONFLICT",
          reason: "simulator_input_failed",
        },
      })
      : route.fulfill({ json: { accepted: true } });
  });
  await page.route(`**/v1/previews/${SIMULATOR_PREVIEW_ID}/access`, (route) => {
    seen.accesses += 1;
    return route.fulfill({
      status: 201,
      json: {
        grantId: `00000000-0000-4000-8000-0000000008${
          String(seen.accesses).padStart(2, "0")
        }`,
        grant: "g".repeat(43),
        exchangeUrl: `${PREVIEW_ORIGIN}/exchange`,
        previewUrl: `${PREVIEW_ORIGIN}/`,
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
        sessionSeconds: 3600,
      },
    });
  });
  const screen = phoneScreenPng(270, 585);
  await page.context().route(`${PREVIEW_ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/screen.png") {
      seen.screens.push(url.search);
      await options.holdScreen;
      const answers = options.screenAnswers?.() ?? true;
      const refused = !answers ||
        (options.screenStatus !== undefined &&
          seen.screens.length > (options.screenOkFrames ?? 0));
      return refused
        ? route.fulfill({ status: options.screenStatus ?? 503, body: "" })
        : route.fulfill({
          status: 200,
          contentType: "image/png",
          body: screen,
        });
    }
    return route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><title>Emulator</title>",
    });
  });
  await quietTaskReads(page);
  await page.goto(`/tasks/${id}`);
  await openTool(page, "Simulator");
  return {
    seen,
    panel: page.getByRole("tabpanel", { name: "Simulator" }),
    setCurrent: (value: Record<string, unknown>) => {
      current = value;
    },
  };
}

test("Simulator starts the emulator, follows each step to a live screen and stops", async ({ page, isMobile }) => {
  const { seen, panel, setCurrent } = await openSimulatorTab(page);
  await expect(panel).toContainText("No simulator is running for this task");
  await expect(panel).toContainText("An iPhone simulator needs a Mac.");
  await windowStill(page, "task-simulator-empty");
  await panel.getByRole("button", { name: "Start the Android emulator" })
    .click();
  expect(seen.starts).toBe(1);
  expect(seen.startKeys[0]).not.toBe("");
  await expect(panel).toContainText(
    `Starting the ${SIMULATOR_DEVICE} emulator`,
  );
  await expect(panel.locator('[data-step="boot"]')).toHaveAttribute(
    "data-step-state",
    "running",
  );
  await expect(panel.locator('[data-step="install"]')).toHaveAttribute(
    "data-step-state",
    "pending",
  );
  await windowStill(page, "task-simulator-starting-boot");
  setCurrent(simulatorOverview({ start: simulatorStart({ step: "install" }) }));
  await expect(panel.locator('[data-step="boot"]')).toHaveAttribute(
    "data-step-state",
    "done",
    { timeout: 20_000 },
  );
  await expect(panel).toContainText("No app from this task yet");
  await expect(panel.locator('[data-step="open"]')).toHaveAttribute(
    "data-step-state",
    "skipped",
  );
  await windowStill(page, "task-simulator-starting-install");
  setCurrent(simulatorReady());
  await expect(panel.getByRole("status").filter({ hasText: "Live" }))
    .toBeVisible({ timeout: 20_000 });
  await expect(panel).toContainText(SIMULATOR_DEVICE);
  const screenshot = panel.getByRole("img", {
    name: `Screen of the ${SIMULATOR_DEVICE} emulator`,
  });
  await expect(screenshot).toBeVisible();
  expect(
    await screenshot.evaluate((image) =>
      image instanceof HTMLImageElement ? image.naturalWidth : -1
    ),
  ).toBe(270);
  expect(seen.accesses).toBeGreaterThan(0);
  expect(seen.screens.length).toBeGreaterThan(0);
  await expect(panel.getByRole("button", { name: "Rotate" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Refresh screenshot" }))
    .toHaveCount(0);
  if (!isMobile) {
    await expect(panel).toContainText(
      "Click the screen to tap it, then type to send keys.",
    );
  }
  await windowStill(page, "task-simulator-ready");
  await expect.poll(() => new Set(seen.screens).size).toBeGreaterThan(2);
  expect(seen.screens.at(-1)).toContain("frame=");
  await panel.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(panel).toContainText("Emulator stopped");
  await expect(panel).toContainText("Start it again to try the app.");
  expect(seen.stops).toBe(1);
  await windowStill(page, "task-simulator-stopped");
});

test("Simulator dims the screenshot and says Stopping while the stop is in flight", async ({ page }) => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { panel } = await openSimulatorTab(page, {
    overview: simulatorReady,
    holdStop: hold,
  });
  await expect(panel.getByRole("status").filter({ hasText: "Live" }))
    .toBeVisible();
  await panel.getByRole("button", { name: "Stop", exact: true }).click();
  const stopping = panel.getByRole("button", { name: "Stopping" });
  await expect(stopping).toBeDisabled();
  await expect(panel).toContainText("Stopping the emulator.");
  await expect(panel.locator('[data-ui-component="deviceScreen"]'))
    .toHaveAttribute("data-state", "dimmed");
  await windowStill(page, "task-simulator-stopping");
  release();
  await expect(panel).toContainText("Emulator stopped");
});

test("Simulator names why the emulator did not start and starts again", async ({ page }) => {
  const { seen, panel } = await openSimulatorTab(page, {
    overview: () =>
      simulatorOverview({
        start: simulatorStart({
          status: "failed",
          step: null,
          failureCode: "emulator_missing",
          logTail: "emulator: command not found",
        }),
      }),
  });
  await expect(panel).toContainText("The emulator didn't start");
  await expect(panel).toContainText(
    "dev-laptop doesn't have the Android emulator installed.",
  );
  await expect(panel).toContainText("emulator: command not found");
  await windowStill(page, "task-simulator-failed");
  await panel.getByRole("button", { name: "How to install" }).click();
  await expect(panel).toContainText(
    "The Android SDK emulator and adb on the PATH",
  );
  await windowStill(page, "task-simulator-failed-howto");
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect(panel).toContainText(
    `Starting the ${SIMULATOR_DEVICE} emulator`,
  );
  expect(seen.starts).toBe(1);
});

test("Simulator says a boot that timed out has no install help", async ({ page }) => {
  const { panel } = await openSimulatorTab(page, {
    overview: () =>
      simulatorOverview({
        start: simulatorStart({
          status: "failed",
          step: null,
          failureCode: "boot_timeout",
        }),
      }),
  });
  await expect(panel).toContainText(
    "The emulator didn't finish starting in time.",
  );
  await expect(panel.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "How to install" }))
    .toHaveCount(0);
});

const SETUP_REASONS = [
  ["kvm_missing", "KVM isn't turned on."],
  ["emulator_missing", "The Android emulator isn't installed."],
  ["adb_missing", "adb isn't installed."],
  ["avd_missing", "No virtual device is set up."],
  ["unreported", "The machine hasn't said what it can run yet."],
] as const;

for (const [reason, line] of SETUP_REASONS) {
  test(`Simulator says what a machine is missing: ${reason}`, async ({ page }) => {
    const { panel } = await openSimulatorTab(page, {
      overview: () =>
        simulatorOverview({ availability: "needs_setup", setupReason: reason }),
    });
    await expect(panel).toContainText(
      "dev-laptop can't run the Android emulator yet",
    );
    await expect(panel).toContainText(line);
    await expect(panel.getByRole("button", { name: "Try again" }))
      .toHaveCount(0);
    await expect(
      panel.getByRole("button", { name: "Start the Android emulator" }),
    )
      .toHaveCount(0);
    if (reason === "kvm_missing") {
      await windowStill(page, "task-simulator-needs-setup");
      await panel.getByRole("button", { name: "How to set it up" }).click();
      await expect(panel).toContainText("KVM turned on");
      await expect(panel).toContainText("One virtual device");
      await windowStill(page, "task-simulator-needs-setup-howto");
    }
  });
}

test("Simulator blocks Start while another task holds the emulator and links to it when it can", async ({ page }) => {
  const { panel } = await openSimulatorTab(page, {
    overview: () =>
      simulatorOverview({
        availability: "other_task",
        busyTaskId: SIMULATOR_OTHER_TASK_ID,
      }),
  });
  await expect(panel).toContainText(
    "Another task is using the emulator on dev-laptop. You can start yours when it stops.",
  );
  await expect(
    panel.getByRole("button", { name: "Start the Android emulator" }),
  )
    .toBeDisabled();
  await expect(panel.getByRole("link", { name: "Open that task" }))
    .toHaveAttribute("href", `/tasks/${SIMULATOR_OTHER_TASK_ID}`);
  await windowStill(page, "task-simulator-other-task");
});

test("Simulator names the other task's machine but offers no link when that task is out of reach", async ({ page }) => {
  const { panel } = await openSimulatorTab(page, {
    overview: () => simulatorOverview({ availability: "other_task" }),
  });
  await expect(panel).toContainText(
    "Another task is using the emulator on dev-laptop.",
  );
  await expect(panel.getByRole("link", { name: "Open that task" }))
    .toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "Start the Android emulator" }),
  )
    .toBeDisabled();
  await windowStill(page, "task-simulator-other-task-hidden");
});

test("Simulator says an offline machine is offline and blocks Start", async ({ page }) => {
  const { panel } = await openSimulatorTab(page, {
    overview: () => simulatorOverview({ availability: "offline" }),
  });
  await expect(panel).toContainText("dev-laptop is offline.");
  await expect(
    panel.getByRole("button", { name: "Start the Android emulator" }),
  )
    .toBeDisabled();
  await windowStill(page, "task-simulator-offline");
});

const UNAVAILABLE = [
  ["no_repository", "This task has no repository, so there is no app to run."],
  [
    "no_run",
    "This task hasn't run yet. Start the emulator after its first run.",
  ],
  ["archived", "This task is archived, so the emulator can't start."],
] as const;

for (const [availability, line] of UNAVAILABLE) {
  test(`Simulator gives the one reason and no Start when ${availability}`, async ({ page }) => {
    const { panel } = await openSimulatorTab(page, {
      overview: () =>
        simulatorOverview({ availability, machineId: null, machineName: null }),
    });
    await expect(panel).toContainText("No simulator is running for this task");
    await expect(panel).toContainText(line);
    await expect(
      panel.getByRole("button", { name: "Start the Android emulator" }),
    )
      .toHaveCount(0);
    if (availability === "no_run") {
      await windowStill(page, "task-simulator-no-run");
    }
  });
}

test("Simulator follows a refused start to the state the server now reports", async ({ page }) => {
  const { panel, setCurrent } = await openSimulatorTab(page, {
    startRefusal: {
      status: 409,
      code: "STATE_CONFLICT",
      reason: "simulator_other_task",
    },
  });
  const start = panel.getByRole("button", {
    name: "Start the Android emulator",
  });
  await expect(start).toBeEnabled();
  const pressed = start.click();
  setCurrent(
    simulatorOverview({
      availability: "other_task",
      busyTaskId: SIMULATOR_OTHER_TASK_ID,
    }),
  );
  await pressed;
  await expect(panel).toContainText("Another task is using the emulator", {
    timeout: 20_000,
  });
});

test("Simulator offers a retry when the overview cannot load", async ({ page }) => {
  const { panel } = await openSimulatorTab(page, { loadFails: true });
  await expect(panel).toContainText("Can't load the simulator");
  await expect(panel.getByRole("button", { name: "Try again" })).toBeVisible();
  await windowStill(page, "task-simulator-load-failed");
});

test("Simulator shows the empty phone with input off until the first frame arrives", async ({ page }) => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { panel } = await openSimulatorTab(page, {
    overview: simulatorReady,
    holdScreen: hold,
  });
  await expect(panel.getByRole("status")).toContainText(
    "Connecting to the screen",
  );
  await expect(panel.locator('[data-ui-component="deviceScreen"]'))
    .toHaveAttribute("data-state", "loading");
  await expect(panel.getByRole("button", { name: "Back" })).toBeDisabled();
  await page.mouse.move(1, 1);
  await windowStill(page, "task-simulator-connecting");
  release();
  await expect(panel.getByRole("status").filter({ hasText: "Live" }))
    .toBeVisible({ timeout: 20_000 });
  await expect(panel.getByRole("button", { name: "Back" })).toBeEnabled();
});

test("Simulator says the screen stopped updating, turns input off and asks for a new grant on Try again", async ({ page }) => {
  const { seen, panel } = await openSimulatorTab(page, {
    overview: simulatorReady,
    screenStatus: 401,
    screenOkFrames: 2,
  });
  await expect(panel).toContainText(
    "The screen stopped updating. Bakery keeps trying.",
    { timeout: 15_000 },
  );
  await expect(panel).toContainText("Not answering");
  await expect(panel.getByRole("button", { name: "Back" })).toBeDisabled();
  await expect(panel.locator('[data-ui-component="deviceScreen"]'))
    .toHaveAttribute("data-state", "dimmed");
  const lastFrame = panel.getByRole("img", {
    name: `Screen of the ${SIMULATOR_DEVICE} emulator`,
  });
  await expect(lastFrame).toBeVisible();
  expect(
    await lastFrame.evaluate((image) =>
      image instanceof HTMLImageElement ? image.naturalWidth : -1
    ),
  ).toBe(270);
  await page.mouse.move(1, 1);
  await windowStill(page, "task-simulator-not-answering");
  const accessesBefore = seen.accesses;
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => seen.accesses).toBeGreaterThan(accessesBefore);
  expect(seen.inputs).toEqual([]);
});

async function liveSimulator(
  page: Page,
  options: {
    holdStop?: Promise<void>;
    inputStatus?: number;
    screenAnswers?: () => boolean;
  } = {},
) {
  const opened = await openSimulatorTab(page, {
    overview: simulatorReady,
    ...options,
  });
  await expect(opened.panel.getByRole("status").filter({ hasText: "Live" }))
    .toBeVisible({ timeout: 20_000 });
  return opened;
}

test("Simulator sends a tap, the device keys, typed text and pasted text to the emulator", async ({ page, context, isMobile }) => {
  test.skip(isMobile, "keys and paste need a keyboard");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { seen, panel } = await liveSimulator(page);
  const screen = panel.locator('[data-ui-component="deviceScreen"]');
  const glass = panel.locator('[data-ui-component="deviceScreenGlass"]');
  await glass.click({ position: { x: 90, y: 180 } });
  await expect.poll(() => seen.inputs.length).toBe(1);
  const tap = seen.inputs[0] as { kind: string; x: number; y: number };
  expect(tap.kind).toBe("tap");
  expect(tap.x).toBeGreaterThan(0);
  expect(tap.x).toBeLessThan(1);
  expect(tap.y).toBeGreaterThan(0);
  expect(tap.y).toBeLessThan(1);
  await expect(panel.locator('[data-ui-component="deviceScreenTap"]'))
    .toBeVisible();
  await expect(screen).toBeFocused();
  await expect(panel).toContainText(
    "Typing goes to the device. Press Esc to stop.",
  );
  await windowStill(page, "task-simulator-focused");
  await page.keyboard.type("hello world");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => seen.inputs.length).toBe(5);
  expect(seen.inputs.slice(1)).toEqual([
    { kind: "text", text: "hello world" },
    { kind: "key", key: "enter" },
    { kind: "key", key: "backspace" },
    { kind: "key", key: "down" },
  ]);
  await page.evaluate(() => navigator.clipboard.writeText("pasted é text"));
  await page.keyboard.press("ControlOrMeta+V");
  await expect.poll(() => seen.inputs.length).toBe(6);
  expect(seen.inputs[5]).toEqual({ kind: "text", text: "pasted  text" });
  await page.keyboard.press("Escape");
  await expect(screen).not.toBeFocused();
  await expect(panel).toContainText(
    "Click the screen to tap it, then type to send keys.",
  );
  await page.keyboard.type("x");
  expect(seen.inputs.length).toBe(6);
  await panel.getByRole("button", { name: "Back" }).click();
  await panel.getByRole("button", { name: "Home" }).click();
  await panel.getByRole("button", { name: "Recent apps" }).click();
  await expect.poll(() => seen.inputs.length).toBe(9);
  expect(seen.inputs.slice(6)).toEqual([
    { kind: "key", key: "back" },
    { kind: "key", key: "home" },
    { kind: "key", key: "overview" },
  ]);
});

test("Simulator ignores a click on the bezel and says when an input did not reach the device", async ({ page }) => {
  const { seen, panel } = await liveSimulator(page, { inputStatus: 409 });
  const bezel = await panel.locator('[data-ui-component="deviceScreenBezel"]')
    .boundingBox();
  if (bezel === null) throw new Error("the device bezel has no box");
  await page.mouse.click(bezel.x + 2, bezel.y + 2);
  expect(seen.inputs).toEqual([]);
  await panel.getByRole("button", { name: "Back" }).click();
  await expect(panel).toContainText(
    "Bakery could not send that to the device. Try again.",
  );
  await windowStill(page, "task-simulator-input-failed");
});

test("Simulator drops the failed input notice once Stop is pressed", async ({ page }) => {
  let release!: () => void;
  const holdStop = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { panel } = await liveSimulator(page, { holdStop, inputStatus: 409 });
  const notice = panel.getByText("Bakery could not send that to the device");
  await panel.getByRole("button", { name: "Back" }).click();
  await expect(notice).toBeVisible();
  await panel.getByRole("button", { name: "Stop" }).click();
  await expect(panel.getByRole("status").filter({ hasText: "Stopping" }))
    .toBeVisible();
  await expect(notice).toHaveCount(0);
  release();
});

test("Simulator keeps the phone the same size when a notice replaces the hint", async ({ page }) => {
  let answering = true;
  const { panel } = await liveSimulator(page, {
    inputStatus: 409,
    screenAnswers: () => answering,
  });
  const phone = panel.locator('[data-ui-component="deviceScreenBezel"]');
  const sizeOfPhone = async () => {
    const box = await phone.boundingBox();
    if (box === null) throw new Error("the device bezel has no box");
    return { width: Math.round(box.width), height: Math.round(box.height) };
  };
  const live = await sizeOfPhone();
  await panel.getByRole("button", { name: "Back" }).click();
  await expect(panel).toContainText("Bakery could not send that to the device");
  expect(await sizeOfPhone()).toEqual(live);
  answering = false;
  await expect(panel).toContainText("The screen stopped updating", {
    timeout: 15_000,
  });
  expect(await sizeOfPhone()).toEqual(live);
});

test("an empty task list's description clears AA contrast on the page background (#1846)", async ({ page }) => {
  await page.route(
    "**/v1/tasks?*",
    (route) => fulfillTasks(route, []),
  );
  await page.goto("/tasks");
  const description = page.locator('[data-slot="empty-description"]').first();
  await expect(description).toBeVisible();
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    expect(
      (await new AxeBuilder({ page })
        .include('[data-slot="empty-description"]')
        .withRules(["color-contrast"])
        .analyze()).violations,
    ).toEqual([]);
  }
});

test.describe("Simulator on a touch screen", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("Simulator types to the device through a field behind the Keyboard button", async ({ page }) => {
    const { seen, panel } = await liveSimulator(page);
    await expect(panel).not.toContainText("Click the screen to tap it");
    await expect(panel.getByRole("textbox", { name: "Type to the device" }))
      .toHaveCount(0);
    await panel.getByRole("button", { name: "Keyboard" }).click();
    const field = panel.getByRole("textbox", { name: "Type to the device" });
    await field.fill("ab");
    await field.press("Backspace");
    await field.press("Enter");
    await expect.poll(() => seen.inputs.length).toBeGreaterThan(2);
    expect(seen.inputs).toEqual([
      { kind: "text", text: "ab" },
      { kind: "key", key: "backspace" },
      { kind: "key", key: "enter" },
    ]);
    await windowStill(page, "task-simulator-keyboard");
  });
});
