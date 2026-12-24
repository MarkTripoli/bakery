import { expect, type Locator, type Page, test } from "@playwright/test";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";
import { presetRead } from "./helpers/preset-read.ts";

const principalId = "00000000-0000-4000-8000-000000000001";
const applicationId = "00000000-0000-4000-8000-000000000004";
const repositoryId = "00000000-0000-4000-8000-000000000005";
const profileId = "00000000-0000-4000-8000-000000000006";
const taskId = "00000000-0000-4000-8000-000000000012";
const runId = "00000000-0000-4000-8000-000000000020";
const versionId = "00000000-0000-4000-8000-000000000022";

const repository = {
  id: repositoryId,
  applicationId,
  slug: "web",
  integrationConnectionId: "00000000-0000-4000-8000-000000000007",
  providerRepoId: "1",
  owner: "example",
  name: "web",
  defaultBranch: "main",
  activeProfileId: profileId,
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: 1,
};

const preset = presetRead({
  id: "fixed-coding",
  revision: 1,
  digest: "a".repeat(64),
  nameKey: "workflowPresets.fixedCoding.name",
  steps: [{ id: "brief", uses: "task.brief" }, {
    id: "implement",
    uses: "harness.implement",
  }],
  defaultBudgetLimitUsd: "5.00",
  acceptsTarget: false,
  availability: { status: "ready", reasons: [], minimumBudgetLimitUsd: null },
});

const task = {
  id: taskId,
  applicationId,
  repositoryId,
  conversationId: "00000000-0000-4000-8000-000000000008",
  parentTaskId: null,
  title: "Add repository onboarding",
  description: "Choose a repository and check the worker toolchain.",
  taskType: "feature",
  status: "draft",
  priority: 50,
  createdBy: principalId,
  currentRunId: null,
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: 1,
  repositoryProfileId: profileId,
  repositoryProfileRevision: 1,
  repositoryProfileDigest: "b".repeat(64),
  observationId: null,
  observationDigest: null,
  baseSha: null,
};

const run = {
  id: runId,
  taskId,
  workflowVersionId: versionId,
  repositoryProfileId: profileId,
  repositoryProfileRevision: 1,
  repositoryProfileDigest: "b".repeat(64),
  observationId: null,
  observationDigest: null,
  baseSha: null,
  workspaceBaseSha: null,
  requestedBy: principalId,
  inngestRunId: null,
  environment: "live",
  status: "queued",
  budgetLimitUsd: "5.00",
  startedAt: null,
  finishedAt: null,
  createdAt: "2026-01-01T00:00:01.000Z",
  updatedAt: "2026-01-01T00:00:01.000Z",
  version: 1,
  budgetSummary: {
    installation: null,
    run: {
      scope: "run",
      runId,
      periodStart: null,
      periodEnd: null,
      limitUsd: "5",
      reservedUsd: "0",
      settledUsd: "0",
      availableUsd: "5",
      unknownCount: 0,
    },
  },
};

const unavailable = (reason: string, retryAfterSeconds?: number) => ({
  type: "about:blank",
  title: "DEPENDENCY_UNAVAILABLE",
  status: 503,
  code: "DEPENDENCY_UNAVAILABLE",
  detail: "A dependency is unavailable.",
  requestId: "00000000-0000-4000-8000-000000000110",
  traceId: "00000000-0000-4000-8000-000000000111",
  retryable: true,
  reason,
  ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
});

type Sent = { key: string | undefined; body: unknown };
type Seen = { tasks: Sent[]; runs: Sent[] };

async function mockRunStart(
  page: Page,
  refusals: readonly ReturnType<typeof unavailable>[],
): Promise<Seen> {
  const seen: Seen = { tasks: [], runs: [] };
  let started = false;
  await page.route(
    "**/v1/spend-settings",
    (route) => route.fulfill({ json: { enforceLimits: true, version: 1 } }),
  );
  await page.route(
    "**/v1/repositories?*",
    (route) =>
      route.fulfill({ json: { items: [repository], nextCursor: null } }),
  );
  await page.route(
    "**/v1/workflow-presets*",
    (route) => route.fulfill({ json: { items: [preset], nextCursor: null } }),
  );
  await page.route(
    "**/v1/tasks?*",
    (route) =>
      route.fulfill({
        json: { items: seen.tasks.length > 0 ? [task] : [], nextCursor: null },
      }),
  );
  await page.route("**/v1/tasks", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    seen.tasks.push({
      key: route.request().headers()["idempotency-key"],
      body: route.request().postDataJSON(),
    });
    return route.fulfill({ status: 201, json: task });
  });
  await page.route(`**/v1/tasks/${taskId}/runs`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    seen.runs.push({
      key: route.request().headers()["idempotency-key"],
      body: route.request().postDataJSON(),
    });
    const refusal = refusals[seen.runs.length - 1];
    if (refusal !== undefined) {
      return route.fulfill({
        status: 503,
        contentType: "application/problem+json",
        json: refusal,
      });
    }
    started = true;
    return route.fulfill({ status: 201, json: run });
  });
  await page.route(`**/v1/tasks/${taskId}`, (route) =>
    route.fulfill({
      json: started ? { ...task, status: "queued", currentRunId: runId } : task,
    }));
  await page.route(
    `**/v1/runs/${runId}`,
    (route) => route.fulfill({ json: run }),
  );
  await page.route(
    `**/v1/runs/${runId}/steps*`,
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.route(`**/v1/runs/${runId}/controls`, (route) =>
    route.fulfill({
      json: {
        runId,
        actions: ["pause", "resume", "cancel", "interrupt"].map((action) => ({
          action,
          canRequest: action === "cancel",
          reason: action === "cancel" ? "allowed" : "no_active_attempt",
        })),
      },
    }));
  await page.route(
    "**/v1/artifacts?*",
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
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
  return seen;
}

const form = (page: Page) => page.getByRole("form", { name: "New task" });

async function startTask(page: Page) {
  await page.goto("/tasks/new");
  await page.getByRole("combobox", { name: /^Repository/ }).selectOption(
    repositoryId,
  );
  await page.getByRole("textbox", { name: "What should the agent do?" })
    .fill(`${task.title}\n\n${task.description}`);
  await page.getByRole("button", { name: "Start task", exact: true }).click();
}

function unobscured(element: Element): boolean {
  const box = element.getBoundingClientRect();
  const inset = 4;
  const middleX = box.left + box.width / 2;
  const middleY = box.top + box.height / 2;
  const edges: readonly (readonly [number, number])[] = [
    [middleX, middleY],
    [middleX, box.top + inset],
    [middleX, box.bottom - inset],
    [box.left + inset, middleY],
    [box.right - inset, middleY],
  ];
  return edges.every(([x, y]) => {
    const hit = document.elementFromPoint(x, y);
    return hit !== null && element.contains(hit);
  });
}

async function expectReasonBesideRetry(
  notice: Locator,
  retry: Locator,
  mobile: boolean,
) {
  await expect(notice).toBeInViewport({ ratio: 1 });
  await expect(retry).toBeInViewport({ ratio: 1 });
  if (!mobile) return;
  await expect.poll(() => notice.evaluate(unobscured)).toBe(true);
  await expect.poll(() => retry.evaluate(unobscured)).toBe(true);
}

test.beforeEach(async ({ page }) => {
  await mockAuthenticatedSession(page);
});

test(
  "a run start refused with 503 says the task is saved, names the machine it needs, and Retry starts only the run",
  async ({ page }, testInfo) => {
    const seen = await mockRunStart(page, [
      unavailable("repository_check_machine_offline"),
    ]);
    await startTask(page);

    const reason = form(page).locator('[data-ui-region="run-not-started"]');
    await expect(reason).toHaveText(
      "Your task is saved, but the run didn't start. Checking the repository needs a machine with Git online, and none is. Start Bakery on a machine, then retry. Open Machines",
    );
    await expect(form(page)).toHaveAttribute("data-state", "notStarted");
    await expect(reason.getByRole("link", { name: "Open Machines" }))
      .toHaveAttribute("href", "/machines");
    await expect(
      form(page).getByText("The server did not confirm the submission"),
    ).toHaveCount(0);
    const retry = form(page).getByRole("button", {
      name: "Retry run start",
      exact: true,
    });
    await expect(retry).toHaveCount(1);
    await expect(retry).toBeVisible();
    const notice = form(page).locator('[data-ui-component="inlineNotice"]', {
      has: page.locator('[data-ui-region="run-not-started"]'),
    });
    await expectReasonBesideRetry(
      notice,
      retry,
      testInfo.project.name === "mobile",
    );
    await expect(form(page).getByRole("button", { name: "Retry submission" }))
      .toHaveCount(0);
    await expect(form(page).getByRole("button", { name: "Open task" }))
      .toBeVisible();
    expect(seen.tasks).toHaveLength(1);
    expect(seen.runs).toHaveLength(1);

    await retry.click();
    await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
    await expect(page.getByRole("status", { name: "Run updates" })).toHaveText(
      "Current run: Queued",
    );
    expect(seen.tasks).toHaveLength(1);
    expect(seen.runs).toHaveLength(2);
    expect(seen.runs[1]).toEqual(seen.runs[0]);
  },
);

test("a run start refused with an unnamed 503 still says the task is saved and retries only the run", async ({ page }) => {
  const seen = await mockRunStart(page, [unavailable("not_a_listed_reason")]);
  await startTask(page);
  await expect(form(page).locator('[data-ui-region="run-not-started"]'))
    .toHaveText(
      "Your task is saved, but the run didn't start. A service Bakery needs is unavailable right now. Retry in a moment.",
    );
  await form(page).getByRole("button", { name: "Retry run start" }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks).toHaveLength(1);
  expect(seen.runs).toHaveLength(2);
});

test(
  "a refused repository check stops the spinner on the task page and says what to do",
  async ({ page }, testInfo) => {
    const seen = await mockRunStart(page, [
      unavailable("repository_check_in_progress", 1),
      unavailable("repository_check_no_machine"),
    ]);
    await page.goto(`/tasks/${taskId}`);
    await expect(page.getByText("Start a run", { exact: true })).toBeVisible();
    await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
      label: "Fixed coding",
    });
    const startRun = page.getByRole("button", {
      name: "Start agent",
      exact: true,
    });
    await expect(startRun).toBeEnabled();
    await startRun.click();

    const checking = page.getByRole("button", {
      name: "Checking the repository…",
    });
    await expect(checking).toBeVisible();
    const region = page.locator('[data-ui-region="start-run"]');
    const reason = region.locator('[data-ui-region="run-not-started"]');
    await expect(reason).toHaveText(
      "The run didn't start. Checking the repository needs a linked machine, and there is none. Add a machine, then retry. Open Machines",
    );
    await expect(checking).toHaveCount(0);
    await expect(region.locator(".animate-spin")).toHaveCount(0);
    await expect(reason.getByRole("link", { name: "Open Machines" }))
      .toHaveAttribute("href", "/machines");
    const retry = region.getByRole("button", {
      name: "Retry run",
      exact: true,
    });
    await expect(retry).toHaveCount(1);
    await expect(retry).toBeVisible();
    const mobile = testInfo.project.name === "mobile";
    const notice = region.locator('[data-slot="start-run-notice"]');
    await expectReasonBesideRetry(notice, retry, mobile);
    if (mobile) {
      const footer = region.locator('[data-slot="start-run-actions"]');
      await expect.poll(async () => {
        const shown = await notice.boundingBox();
        const sticky = await footer.boundingBox();
        return shown !== null && sticky !== null &&
          shown.y + shown.height <= sticky.y;
      }).toBe(true);
    }
    expect(seen.runs).toHaveLength(2);

    await retry.click();
    await expect(page.getByRole("status", { name: "Run updates" })).toHaveText(
      "Current run: Queued",
    );
    expect(seen.runs).toHaveLength(3);
    expect(seen.runs[2]).toEqual(seen.runs[0]);
    expect(seen.tasks).toHaveLength(0);
  },
);
