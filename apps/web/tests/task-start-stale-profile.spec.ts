import { expect, type Page, type Route, test } from "@playwright/test";
import { registerPageHealth } from "./helpers/page-health.ts";
import {
  MOCK_ORGANIZATION_ID,
  MOCK_PRINCIPAL_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { presetRead } from "./helpers/preset-read.ts";

registerPageHealth(test);

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const stamp = (second: number) =>
  `2026-01-01T00:00:${String(second).padStart(2, "0")}.000Z`;
const RUN = { taskId: uuid(12), runId: uuid(20) };
const REPOSITORY_ID = uuid(5);
const STALE_PROFILE_ID = uuid(7);
const CURRENT_PROFILE_ID = uuid(70);
const STARTED_RUN_ID = uuid(99);
const START_KEY =
  `bakery.taskStartRun.intent:${MOCK_ORGANIZATION_ID}:${MOCK_PRINCIPAL_ID}:${RUN.taskId}`;
const NOT_ADMITTED =
  "The server did not admit the run. Check the setup below, then start the run again.";

const runOf = (over: Record<string, unknown> = {}) => ({
  id: RUN.runId,
  taskId: RUN.taskId,
  workflowVersionId: uuid(22),
  repositoryProfileId: STALE_PROFILE_ID,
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
  repositoryId: REPOSITORY_ID,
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
  repositoryProfileId: STALE_PROFILE_ID,
  repositoryProfileRevision: 1,
  repositoryProfileDigest: "c".repeat(64),
  observationId: null,
  observationDigest: null,
  baseSha: "a".repeat(40),
};

const repository = {
  id: REPOSITORY_ID,
  applicationId: uuid(4),
  slug: "payments",
  integrationConnectionId: uuid(8),
  providerRepoId: "payments",
  owner: "northwind",
  name: "payments",
  defaultBranch: "main",
  activeProfileId: CURRENT_PROFILE_ID,
  archivedAt: null,
  createdAt: stamp(0),
  updatedAt: stamp(0),
  version: 2,
};

const stepOf = (n: number, stepKey: string, status: string) => ({
  id: uuid(n),
  runId: RUN.runId,
  stepKey,
  iteration: 1,
  seatMemory: null,
  status,
  input: {},
  output: null,
  error: status === "failed" ? { code: "STEP_FAILED" } : null,
  startedAt: stamp(2),
  finishedAt: stamp(20),
  createdAt: stamp(2),
  updatedAt: stamp(3),
  version: 1,
  handoffManifest: null,
  childRun: null,
});

const pageOf = <T>(items: T[]) => ({ items, nextCursor: null });

const staleProfileRefusal = () => ({
  status: 409,
  contentType: "application/problem+json",
  body: JSON.stringify({
    type: "https://bakery.example/problems/state-conflict",
    title: "State conflict",
    detail: "The repository profile is not current.",
    status: 409,
    code: "STATE_CONFLICT",
    reason: "repository_profile_mismatch",
    retryable: false,
    requestId: crypto.randomUUID(),
    traceId: crypto.randomUUID(),
  }),
});

type Start = Readonly<{ key: string; body: Record<string, unknown> }>;

type Seen = { starts: Start[]; repositoryReads: number };

async function open(page: Page): Promise<Seen> {
  const seen: Seen = { starts: [], repositoryReads: 0 };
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
      "**/v1/sessions?*",
      `**/v1/runs/${RUN.runId}/checks*`,
      `**/v1/runs/${RUN.runId}/reviews*`,
      `**/v1/runs/${RUN.runId}/delivery-decisions*`,
      `**/v1/runs/${RUN.runId}/route-continuations`,
      `**/v1/runs/${RUN.runId}/activity*`,
    ]
  ) await page.route(pattern, empty);
  await page.route("**/v1/output-streams?*", (route) =>
    route.fulfill({
      json: { items: [], nextCursor: null, encodedBytes: 0 },
    }));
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
    `**/v1/runs/${RUN.runId}/requests/mine*`,
    (route) => route.fulfill({ json: { requests: [] } }),
  );
  await page.route(`**/v1/tasks/${RUN.taskId}/runs*`, (route) => {
    const request = route.request();
    if (request.method() !== "POST") {
      return route.fulfill({ json: pageOf([runOf()]) });
    }
    const body = request.postDataJSON() as Record<string, unknown>;
    seen.starts.push({
      key: request.headers()["idempotency-key"] ?? "",
      body,
    });
    if (body.repositoryProfileId === STALE_PROFILE_ID) {
      return route.fulfill(staleProfileRefusal());
    }
    return route.fulfill({
      status: 201,
      json: runOf({
        id: STARTED_RUN_ID,
        repositoryProfileId: CURRENT_PROFILE_ID,
        status: "running",
        finishedAt: null,
      }),
    });
  });
  await page.route(
    `**/v1/tasks/${RUN.taskId}`,
    (route) => route.fulfill({ json: task }),
  );
  await page.route(
    "**/v1/runs?*",
    (route) => route.fulfill({ json: pageOf([runOf()]) }),
  );
  await page.route(
    `**/v1/runs/${RUN.runId}`,
    (route) => route.fulfill({ json: runOf() }),
  );
  await page.route(`**/v1/runs/${RUN.runId}/steps*`, (route) =>
    route.fulfill({
      json: pageOf([
        stepOf(21, "team@1.writer", "completed"),
        stepOf(22, "team@2.builder", "failed"),
      ]),
    }));
  await page.route(
    "**/v1/runs/*/controls",
    (route) => route.fulfill({ json: { runId: RUN.runId, actions: [] } }),
  );
  await page.route("**/v1/runs/*/steps/*/given*", (route) =>
    route.fulfill({
      json: {
        stepKey: new URL(route.request().url()).pathname.split("/").at(-2),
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
  await page.route(
    "**/v1/repositories?*",
    (route) => route.fulfill({ json: pageOf([repository]) }),
  );
  await page.route(
    (url) => url.pathname === `/v1/repositories/${REPOSITORY_ID}`,
    (route) => {
      seen.repositoryReads += 1;
      return route.fulfill({ json: repository });
    },
  );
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
  await page.goto(`/tasks/${RUN.taskId}`);
  return seen;
}

test("a start refused for a stale profile starts again on the repository's current profile", async ({ page }) => {
  const seen = await open(page);
  await page.getByRole("button", { name: "Start a new run" }).click();
  await expect(page.getByRole("combobox", { name: /^Workflow/ })).toHaveValue(
    "fixed-coding",
  );
  const readsBeforeStart = seen.repositoryReads;
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect.poll(() => seen.starts.length).toBe(2);
  const [refused, resent] = seen.starts;
  expect(refused?.body).toMatchObject({
    presetId: "fixed-coding",
    executionMode: "repository",
    repositoryProfileId: STALE_PROFILE_ID,
  });
  expect(resent?.body).toEqual({
    ...refused?.body,
    repositoryProfileId: CURRENT_PROFILE_ID,
  });
  expect(resent?.key).toMatch(/:run$/);
  expect(resent?.key).not.toBe(refused?.key);
  expect(seen.repositoryReads).toBeGreaterThan(readsBeforeStart);
  await expect.poll(() =>
    page.evaluate((key) => sessionStorage.getItem(key), START_KEY)
  ).toBeNull();
  await expect(page.getByText(NOT_ADMITTED)).toHaveCount(0);
  expect(seen.starts).toHaveLength(2);
});
