import { expect, type Locator, type Page, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import {
  mockAuthenticatedSession,
  mockUserPreferences,
} from "./helpers/mock-session.ts";
import { revealShellNavigation } from "./helpers/shell-navigation.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { firstRender } from "./helpers/first-render.ts";
import { still, windowStill } from "./helpers/stills.ts";
import { quietTaskReads } from "./helpers/quiet-task-reads.ts";
import {
  cancelRun,
  chooseRunAction,
  openRunActions,
  runAction,
  runActionsTrigger,
} from "./helpers/run-actions.ts";
import { NOT_PROBED, problem } from "./helpers/artifact-page-fixture.ts";

registerPageHealth(test);

async function openSearch(page: Page) {
  const trigger = page.getByRole("button", { name: /^Search(: .*)?$/ });
  if (await trigger.getAttribute("aria-expanded") !== "true") {
    await trigger.click();
  }
}

async function searchField(page: Page) {
  // 743px and below is a phone (the shell's own rule).
  if ((page.viewportSize()?.width ?? 1280) > 743) {
    return page.getByRole("searchbox", { name: "Search tasks" });
  }
  await openSearch(page);
  return page.getByLabel("Search titles and descriptions");
}

const repositoryButton = (page: Page) =>
  page.getByRole("button", { name: /^Repository: / });

async function mockRepositories(
  page: Page,
  names: string[],
  pageSize = names.length,
) {
  await page.route("**/v1/repositories?*", (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    const offset = cursor === null ? 0 : Number(cursor);
    return route.fulfill({
      json: {
        items: names.slice(offset, offset + pageSize).map((name, index) => {
          const position = offset + index;
          return {
            id: position === 0
              ? task.repositoryId
              : `00000000-0000-4000-8000-${String(position).padStart(12, "0")}`,
            applicationId: task.applicationId,
            slug: name,
            integrationConnectionId: "00000000-0000-4000-8000-000000000007",
            providerRepoId: String(position + 1),
            owner: "example",
            name,
            defaultBranch: "main",
            activeProfileId: null,
            archivedAt: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            version: 1,
          };
        }),
        nextCursor: offset + pageSize < names.length
          ? String(offset + pageSize)
          : null,
      },
    });
  });
}

async function chooseRepository(page: Page, name: string) {
  await repositoryButton(page).click();
  await page.getByRole("dialog", { name: "Repository", exact: true })
    .getByRole("button", { name, exact: true }).click();
}

/** Close an open filter popover the way a person would before using the queue. */
async function dismissFilters(page: Page) {
  if (
    await page.locator('[data-ui-component="popover"][data-state="open"]')
      .count()
  ) {
    await page.keyboard.press("Escape");
  }
}

async function statusField(page: Page) {
  const status = page.getByRole("combobox", {
    name: "Task status",
    exact: true,
  });
  if (!(await status.isVisible())) await openSearch(page);
  return status;
}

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

test("task filters reset cursors, preserve focus, and navigate real routes", async ({ page }) => {
  const requests: URL[] = [];
  await page.route("**/v1/tasks?*", (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    expect(route.request().headers()["bakery-organization-id"]).toBe(
      "00000000-0000-4000-8000-000000000003",
    );
    return route.fulfill({
      json: {
        items: [{
          ...task,
          title: url.searchParams.has("cursor") ? "Second page" : task.title,
        }],
        nextCursor: url.searchParams.has("cursor") ? null : "opaque-next",
      },
    });
  });
  await page.route(
    `**/v1/tasks/${id}`,
    (route) => route.fulfill({ json: task }),
  );
  await page.route(
    "**/v1/artifacts?*",
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await mockRepositories(page, ["web", "api"]);
  await page.goto("/tasks");
  await expect(page.getByRole("main").getByRole("link", { name: task.title }))
    .toBeVisible();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("link", { name: "Second page" })).toBeVisible();
  const search = await searchField(page);
  await search.pressSequentially("needle");
  await expect(search).toBeFocused();
  await expect.poll(() => requests.at(-1)?.searchParams.get("search")).toBe(
    "needle",
  );
  expect(requests.at(-1)?.searchParams.has("cursor")).toBe(false);
  await (await statusField(page)).selectOption("draft");
  await chooseRepository(page, "example/web");
  await expect.poll(() => requests.at(-1)?.searchParams.get("repositoryId"))
    .toBe(task.repositoryId);
  await expect(repositoryButton(page)).toHaveAccessibleName(
    "Repository: example/web",
  );
  expect(requests.at(-1)?.searchParams.get("status")).toBe("draft");
  await expect(page.getByRole("banner").getByRole("link", { name: "New task" }))
    .toHaveCount(0);
  await dismissFilters(page);
  await page.getByRole("main").getByRole("link", { name: task.title }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}$`));
  await expect(page.getByText(task.description)).toBeVisible();
  await expect(
    page.getByText(
      "This task has no run yet. Choose a workflow to start one.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Start run", exact: true }))
    .toBeVisible();
  await expect(page.getByText("No artifacts to show.")).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test("queue inspector asks the server for open questions so an open one past the first page still shows", async ({ page }) => {
  test.skip(
    page.viewportSize()!.width <= 900,
    "inspector rail is desktop only",
  );
  const base = {
    taskId: id,
    runId: null,
    conversationId: task.conversationId,
    responseSchema: null,
    answer: null,
    answeredBy: null,
    answeredAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    version: 1,
    kind: "question",
    turnId: null,
    generation: 1,
    options: [{ id: "yes", label: "Yes please" }],
    allowFreeText: false,
    audience: { type: "task_participants" },
    expiresAt: null,
  };
  const answered = Array.from({ length: 25 }, (_, index) => ({
    ...base,
    id: `00000000-0000-4000-8000-0000000007${String(index).padStart(2, "0")}`,
    prompt: `Old question ${index}`,
    status: "answered",
    answer: { optionId: "yes" },
  }));
  const open = {
    ...base,
    id: "00000000-0000-4000-8000-000000000799",
    prompt: "Newest unanswered question beyond page one",
    status: "open",
  };
  const statuses: (string | null)[] = [];
  await page.route("**/v1/tasks?*", (route) =>
    route.fulfill({
      json: {
        items: [{ ...task, status: "waiting_input" }],
        nextCursor: null,
      },
    }));
  await page.route("**/v1/questions?*", (route) => {
    const status = new URL(route.request().url()).searchParams.get("status");
    statuses.push(status);
    // Unfiltered, the 25 newest answered questions fill page one.
    return route.fulfill({
      json: {
        items: status === "open" ? [open] : answered,
        nextCursor: status === "open" ? null : "more",
      },
    });
  });
  await page.goto("/tasks");
  await expect(
    page.getByRole("complementary").getByRole("heading", { name: open.prompt }),
  ).toBeVisible();
  expect(statuses).toContain("open");
});

test("queue inspector answers the selected task's open question and the page has one search", async ({ page }) => {
  // Phones have no inspector rail; the question shows on the task page.
  test.skip(
    page.viewportSize()!.width <= 900,
    "inspector rail is desktop only",
  );
  const questionId = "00000000-0000-4000-8000-000000000601";
  const open = {
    id: questionId,
    taskId: id,
    runId: null,
    conversationId: task.conversationId,
    prompt: "Which repositories should we import?",
    responseSchema: null,
    status: "open",
    answer: null,
    answeredBy: null,
    answeredAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    version: 1,
    kind: "question",
    turnId: null,
    generation: 1,
    options: [
      { id: "bakery", label: "Bakery only" },
      { id: "choose", label: "Choose repositories" },
    ],
    allowFreeText: false,
    audience: { type: "task_participants" },
    expiresAt: null,
  };
  let answered = false;
  const answers: unknown[] = [];
  await page.route("**/v1/tasks?*", (route) =>
    route.fulfill({
      json: {
        items: [{ ...task, status: "waiting_input" }],
        nextCursor: null,
      },
    }));
  await page.route("**/v1/questions?*", (route) =>
    route.fulfill({
      json: {
        items: answered ? [] : [open],
        nextCursor: null,
      },
    }));
  await page.route("**/v1/questions/*/answer", (route) => {
    answers.push(route.request().postDataJSON());
    answered = true;
    return route.fulfill({
      json: { ...open, status: "answered", answer: { optionId: "bakery" } },
    });
  });
  await page.goto("/tasks");
  const inspector = page.getByRole("complementary");
  await expect(
    inspector.getByRole("heading", { name: open.prompt }),
  ).toBeVisible();
  await inspector.getByLabel("Bakery only").check({ force: true });
  await inspector.getByRole("button", { name: "Send answer" }).click();
  await expect.poll(() => answers).toEqual([{
    answer: { optionId: "bakery" },
  }]);
  await expect(inspector.getByRole("heading", { name: open.prompt }))
    .toHaveCount(0);
  // One search on the page: the field in the toolbar row, no second entry in
  // the top bar.
  await expect(page.getByRole("button", { name: "Search work" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("searchbox", { name: "Search tasks" }))
    .toBeVisible();
  await expect(page.getByPlaceholder("Search titles and descriptions"))
    .toBeVisible();
});

test("the panel opens on the first row shown, not the first task returned", async ({ page }) => {
  test.skip(
    page.viewportSize()!.width <= 900,
    "inspector rail is desktop only",
  );
  await stillQueue(page, [...stillTasks].reverse());
  const first = page.locator('[data-ui-component="taskQueue"] a').first();
  await expect(first).toHaveAttribute("aria-current", "true");
  await expect(
    page.locator('[data-ui-component="inspectorPanel"]').getByRole("heading", {
      level: 2,
    }),
  ).toHaveText((await first.locator(".ui-task-queue__title").textContent())!);
});

test("the Work header counts only the tasks still open", async ({ page }) => {
  test.skip(
    (page.viewportSize()?.width ?? 1280) <= 743,
    "a phone shows the total on the All work tab instead",
  );
  await stillQueue(
    page,
    [
      ["waiting_input", false],
      ["queued", false],
      ["draft", false],
      ["completed", false],
      ["failed", false],
      ["canceled", false],
      ["failed", true],
    ].map(([status, stopped], index) => ({
      ...stillTasks[index],
      status,
      stopped,
    })),
  );
  await expect(
    page.getByRole("main").getByRole("link", { name: stillTasks[6].title }),
  )
    .toBeVisible();
  await expect(page.getByText("3 open tasks", { exact: true })).toBeVisible();
});

test("the Work list says each thing once and has no empty tabs", async ({ page }) => {
  await stillQueue(page, stillTasks);
  await expect(
    page.getByRole("main").getByRole("link", { name: stillTasks[0].title }),
  )
    .toBeVisible();
  const queue = page.locator('[data-ui-component="taskQueue"]');
  await expect(queue).not.toContainText(stillTasks[0].id.slice(0, 8));
  await expect(queue.locator(".ui-status-dot").filter({ visible: true }))
    .toHaveCount(0);
  await expect(queue.getByRole("columnheader", { name: "Stage" }))
    .toHaveCount(0);
  if (page.viewportSize()!.width <= 900) return;
  const inspector = page.locator('[data-ui-component="inspectorPanel"]');
  await expect(inspector.getByRole("link", { name: "Open task" }))
    .toBeVisible();
  await expect(inspector.getByRole("tab")).toHaveCount(0);
  await expect(inspector).not.toContainText("No recorded activity yet.");
  await expect(inspector).not.toContainText("No artifacts to show.");
});

test("on a phone an applied search shows the icon and the term on one row, with Clear inside it", async ({ page }) => {
  test.skip(
    (page.viewportSize()?.width ?? 1280) > 743,
    "on a wider screen the field itself is in the toolbar",
  );
  await page.route(
    "**/v1/tasks?*",
    (route) => route.fulfill({ json: { items: stillTasks, nextCursor: null } }),
  );
  await page.route(
    "**/v1/artifacts?*",
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await mockRepositories(page, ["web", "api"]);
  await page.goto("/tasks");
  const searchButton = (name: string | RegExp) =>
    page.getByRole("button", { name, exact: typeof name === "string" });
  const clear = page.getByRole("button", { name: "Clear search", exact: true });
  await expect(searchButton("Search")).toBeVisible();
  await expect(clear).toHaveCount(0);
  const repository = repositoryButton(page);
  await page.setViewportSize({ width: 320, height: 800 });
  expect((await repository.boundingBox())!.width).toBeGreaterThan(100);
  const terms = [
    "repository",
    "a very long search term \u{1F9C1} indeed, and then some more words",
    "x".repeat(120),
  ];
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const term of terms) {
      await (await searchField(page)).fill(term);
      await dismissFilters(page);
      const trigger = searchButton(`Search: ${term}`);
      await expect(trigger).toBeVisible();
      // The button says which term it holds, to a screen reader as well as to the eye.
      await expect(trigger).toContainText(`Search: ${term}`);
      const drawn = trigger.locator('[data-ui-component="dataText"]');
      await expect(drawn).toHaveText(term);
      if (term === terms[0]) {
        expect(
          await drawn.evaluate((node) => node.scrollWidth <= node.clientWidth),
        ).toBe(true);
      }
      await expect(repository).toBeVisible();
      const icon = (await repository.boundingBox())!;
      if (width <= 360) {
        expect(icon.width).toBeLessThan(60);
        await expect(repository).toHaveAttribute(
          "title",
          "Repository: All repositories",
        );
      } else {
        expect(icon.width).toBeGreaterThan(100);
      }
      await expect(clear).toBeVisible();
      const [a, b] = [await trigger.boundingBox(), await clear.boundingBox()];
      expect(Math.abs((a!.y + a!.height / 2) - (b!.y + b!.height / 2)))
        .toBeLessThan(4);
      expect(b!.x + b!.width).toBeLessThanOrEqual(a!.x + a!.width + 1);
      const text = (await drawn.boundingBox())!;
      expect(text.x + text.width).toBeLessThanOrEqual(b!.x + 1);
      expect(b!.x + b!.width).toBeLessThanOrEqual(width);
      expect(Math.min(b!.width, b!.height)).toBeGreaterThanOrEqual(44);
      expect(
        await page.evaluate(() =>
          document.documentElement.scrollWidth <= globalThis.innerWidth
        ),
      ).toBe(true);
    }
  }
  await clear.click();
  await expect(searchButton("Search")).toBeFocused();
  await expect(clear).toHaveCount(0);
  expect((await repository.boundingBox())!.width).toBeGreaterThan(100);
  // What a person sees: the whole list is back and the field is empty again.
  await expect(
    page.getByRole("main").getByRole("link", { name: stillTasks[0].title }),
  )
    .toBeVisible();
  await expect(await searchField(page)).toHaveValue("");
});

// Evidence stills of the Work list (BAKERY_STILLS_DIR): the list with tasks,
// a search with a term, and the empty list; skipped in a normal run.
const stillTasks = [
  ["Add repository onboarding", "waiting_input", "a104b3c1", 2],
  ["Confirm error tracking provider", "waiting_input", "e041d7f2", 15],
  ["Refine activity filters", "active", "c038a9e4", 4],
  ["Preserve worker checkpoints", "active", "d102f5b6", 12],
  ["Improve empty state copy", "active", "b037c8a0", 19],
  ["Add notification preferences", "queued", "f027e1d3", 8],
  ["Add webhook intake", "queued", "a101b9c7", 32],
].map(([title, status, prefix, minutes]) => ({
  ...task,
  id: `${prefix}-0000-4000-8000-000000000700`,
  title,
  status,
  createdAt: new Date(Date.now() - Number(minutes) * 60_000).toISOString(),
  updatedAt: new Date(Date.now() - Number(minutes) * 60_000).toISOString(),
}));

async function stillQueue(page: Page, items: unknown[]) {
  await page.route("**/v1/tasks?*", (route) => {
    // The list answers a search the way the server does: by title or description.
    const term = new URL(route.request().url()).searchParams.get("search")
      ?.toLowerCase();
    const shown = term
      ? (items as { title: string; description: string }[]).filter((item) =>
        `${item.title} ${item.description}`.toLowerCase().includes(term)
      )
      : items;
    return route.fulfill({ json: { items: shown, nextCursor: null } });
  });
  await page.route(
    "**/v1/artifacts?*",
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.goto("/tasks");
}

test("the Work list files a stopped task under Stopped, ahead of the ones a person canceled (#429)", async ({ page }) => {
  await stillQueue(page, [
    {
      ...stillTasks[0],
      title: "Dropped by a person",
      status: "canceled",
      stopped: false,
    },
    {
      ...stillTasks[1],
      title: "Ended by its review",
      status: "canceled",
      stopped: true,
    },
    {
      ...stillTasks[2],
      title: "Nobody signed off",
      status: "failed",
      stopped: true,
    },
  ]);
  const queue = page.locator('[data-ui-component="taskQueue"]');
  await expect(queue).toContainText(
    /Stopped[\s\S]*Ended by its review[\s\S]*Nobody signed off[\s\S]*Canceled[\s\S]*Dropped by a person/,
  );
  await expect(queue).not.toContainText("Failed");
  await still(page, "work-list-stopped");
});

test("still: the Work list with tasks", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  await stillQueue(page, stillTasks);
  await expect(
    page.getByRole("main").getByRole("link", { name: stillTasks[0].title }),
  )
    .toBeVisible();
  await still(page, "work-list");
});

test("still: the Work list with a search term", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  await stillQueue(page, stillTasks);
  await expect(
    page.getByRole("main").getByRole("link", { name: stillTasks[0].title }),
  )
    .toBeVisible();
  const search = await searchField(page);
  await search.fill("repository");
  await dismissFilters(page);
  await still(page, "work-list-search");
});

test("the phone's Search panel stays 16px inside both screen edges", async ({ page }) => {
  test.skip(
    (page.viewportSize()?.width ?? 1280) > 743,
    "on a wider screen the field itself is in the toolbar",
  );
  await page.route(
    "**/v1/tasks?*",
    (route) => route.fulfill({ json: { items: stillTasks, nextCursor: null } }),
  );
  await page.route(
    "**/v1/artifacts?*",
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await mockRepositories(page, ["web", "api"]);
  await page.goto("/tasks");
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await openSearch(page);
    const panel = page.getByRole("dialog", { name: "Search" });
    await expect(panel).toBeVisible();
    const box = (await panel.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(16);
    expect(box.x + box.width).toBeLessThanOrEqual(width - 16);
    if (width === 390) await still(page, "work-search-panel");
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
  }
});

test("still: the phone with a search term applied", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  test.skip(
    (page.viewportSize()?.width ?? 1280) > 743,
    "the phone's Search button only",
  );
  await stillQueue(page, stillTasks);
  await expect(
    page.getByRole("main").getByRole("link", { name: stillTasks[0].title }),
  )
    .toBeVisible();
  const search = await searchField(page);
  await search.fill("repository");
  await dismissFilters(page);
  await expect(page.getByRole("button", { name: "Clear search", exact: true }))
    .toBeVisible();
  await still(page, "work-list-search-applied");
  // The narrowest phone keeps the same single row.
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(page.getByRole("button", { name: "Clear search", exact: true }))
    .toBeVisible();
  await still(page, "work-list-search-applied-narrow");
  await page.getByRole("button", { name: "Clear search", exact: true }).click();
  await expect(page.getByRole("button", { name: "Search", exact: true }))
    .toBeFocused();
  await still(page, "work-list-narrow");
});

test("still: the empty Work list", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  await stillQueue(page, []);
  await expect(page.getByText("No tasks yet", { exact: true })).toBeVisible();
  await still(page, "work-list-empty");
});

test("trailing slash task entry renders the canonical inbox", async ({ page }) => {
  await page.route(
    "**/v1/tasks?*",
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.goto("/tasks/");
  await expect(page.locator('[data-ui-component="taskInbox"]')).toBeVisible();
  await expect(page.getByRole("banner").getByRole("link", { name: "New task" }))
    .toHaveCount(0);
});

test("cursor controls reject stale continuation during a changed-filter fetch", async ({ page }) => {
  const requests: URL[] = [];
  let releaseFilter!: () => void;
  const filterGate = new Promise<void>((resolve) => {
    releaseFilter = resolve;
  });
  await page.route("**/v1/tasks?*", async (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    if (
      url.searchParams.get("search") === "needle" &&
      url.searchParams.has("cursor")
    ) {
      return route.fulfill({
        json: {
          items: [{ ...task, title: "Filtered second page" }],
          nextCursor: null,
        },
      });
    }
    if (url.searchParams.get("search") === "needle") {
      await filterGate;
      return route.fulfill({
        json: {
          items: [{ ...task, title: "Filtered task" }],
          nextCursor: "filtered-next",
        },
      });
    }
    return route.fulfill({
      json: { items: [task], nextCursor: "opaque-next" },
    });
  });
  await page.goto("/tasks");
  await expect(page.getByRole("main").getByRole("link", { name: task.title }))
    .toBeVisible();
  const next = page.locator(
    '[data-ui-component="cursorControls"] button',
  ).nth(1);
  await expect(next).toBeEnabled();
  await (await searchField(page)).fill("needle");
  await expect.poll(() =>
    requests.some((url) => url.searchParams.get("search") === "needle")
  ).toBe(true);
  await expect(next).toBeDisabled();
  const heldRequests = requests.filter((url) =>
    url.searchParams.get("search") === "needle"
  );
  expect(heldRequests.every((url) => !url.searchParams.has("cursor"))).toBe(
    true,
  );
  await next.evaluate((element) => (element as HTMLButtonElement).click());
  expect(
    requests.filter((url) =>
      url.searchParams.get("search") === "needle" &&
      url.searchParams.has("cursor")
    ),
  ).toHaveLength(0);
  releaseFilter();
  await expect(page.getByRole("link", { name: "Filtered task" })).toBeVisible();
  await expect(next).toBeEnabled();
  await dismissFilters(page);
  await next.click();
  await expect(
    page.getByRole("link", { name: "Filtered second page" }),
  ).toBeVisible();
  expect(
    requests.some((url) =>
      url.searchParams.get("search") === "needle" &&
      url.searchParams.get("cursor") === "filtered-next"
    ),
  ).toBe(true);
});

test("cursor controls stay disabled after a cached-page refetch fails", async ({ page, context }) => {
  await page.clock.install();
  const requests: URL[] = [];
  let rejectRefetch = false;
  let recovered = false;
  await page.route("**/v1/tasks?*", (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    if (rejectRefetch) {
      return route.fulfill({ status: 500, body: "unavailable" });
    }
    const cursor = url.searchParams.get("cursor");
    return route.fulfill({
      json: cursor === "opaque-next"
        ? {
          items: [{ ...task, title: "Second page" }],
          nextCursor: recovered ? "fresh-next" : "stale-next",
        }
        : cursor === "fresh-next"
        ? {
          items: [{ ...task, title: "Recovered third page" }],
          nextCursor: null,
        }
        : { items: [task], nextCursor: "opaque-next" },
    });
  });
  await page.goto("/tasks");
  await expect(page.getByRole("main").getByRole("link", { name: task.title }))
    .toBeVisible();
  const inbox = page.locator('[data-ui-component="taskInbox"]');
  const controls = page.locator('[data-ui-component="cursorControls"] button');
  const previous = controls.nth(0);
  const next = controls.nth(1);
  await next.click();
  await expect(page.getByRole("link", { name: "Second page" })).toBeVisible();
  await expect(previous).toBeEnabled();
  await expect(next).toBeEnabled();

  // Reconnect after the cached page becomes stale, without changing its key.
  await page.clock.fastForward(60_000);
  await context.setOffline(true);
  await expect(inbox).toHaveAttribute("data-state", "offline");
  rejectRefetch = true;
  await context.setOffline(false);
  await expect(inbox).toHaveAttribute("data-state", "error");
  expect(requests.at(-1)?.searchParams.get("cursor")).toBe("opaque-next");
  await expect(previous).toBeDisabled();
  await expect(next).toBeDisabled();
  const failedRequests = requests.map((url) => url.href);
  await controls.evaluateAll((buttons) => {
    for (const button of buttons) (button as HTMLButtonElement).click();
  });
  expect(requests.map((url) => url.href)).toEqual(failedRequests);

  rejectRefetch = false;
  recovered = true;
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByRole("link", { name: "Second page" })).toBeVisible();
  await expect(previous).toBeEnabled();
  await expect(next).toBeEnabled();
  await next.click();
  await expect(page.getByRole("link", { name: "Recovered third page" }))
    .toBeVisible();
  expect(
    requests.some((url) => url.searchParams.get("cursor") === "stale-next"),
  )
    .toBe(false);
  expect(requests.at(-1)?.searchParams.get("cursor")).toBe("fresh-next");
});

test("inbox distinguishes empty, forbidden, retryable error, and offline", async ({ page, context }) => {
  let state = "empty";
  await page.route(
    "**/v1/tasks?*",
    (route) =>
      state === "empty"
        ? route.fulfill({ json: { items: [], nextCursor: null } })
        : state === "error"
        ? route.fulfill({ status: 500, body: "unavailable" })
        : route.fulfill({
          status: 403,
          contentType: "application/problem+json",
          json: {
            type: "https://bakery.example/problems/forbidden",
            title: "Forbidden",
            status: 403,
            detail: "Not permitted",
            code: "FORBIDDEN",
            requestId: id,
            traceId: id,
            retryable: false,
          },
        }),
  );
  await page.goto("/tasks");
  const inbox = page.locator('[data-ui-component="taskInbox"]');
  await expect(inbox).toHaveAttribute("data-state", "empty");
  // Nothing is filtered: there are no tasks yet, and the way forward is offered.
  await expect(inbox).toContainText("No tasks yet");
  await expect(inbox).not.toContainText("No tasks match");
  await expect(inbox.getByRole("button", { name: "New task" })).toBeVisible();
  state = "forbidden";
  await page.reload();
  await expect(inbox).toHaveAttribute("data-state", "forbidden");
  await expect(inbox).toContainText("You don’t have access to Tasks");
  state = "error";
  await page.reload();
  await expect(inbox).toHaveAttribute("data-state", "error");
  state = "empty";
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(inbox).toHaveAttribute("data-state", "empty");
  await context.setOffline(true);
  await expect(inbox).toHaveAttribute("data-state", "offline");
  await context.setOffline(false);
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
      (route) => route.fulfill({ json: { items: [task], nextCursor: null } }),
    );
  });

  test("an aborted lookup on load is not an unhandled rejection", async ({ page }) => {
    const observed = await collectRejections(page);
    await page.goto("/tasks");
    await expect(
      page.getByRole("main").getByRole("link", { name: "Authoritative task" }),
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
    release();
    await page.waitForTimeout(300);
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
    await expect(page.locator('[data-ui-component="taskInbox"]'))
      .toHaveCount(0);
    failing = false;
    const taskRequest = page.waitForRequest((request) =>
      new URL(request.url()).pathname === "/v1/tasks"
    );
    await gate.getByRole("button", { name: "Try again", exact: true }).click();
    await taskRequest;
    await expect(
      page.getByRole("main").getByRole("link", { name: "Authoritative task" }),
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
    await expect(page.locator('[data-ui-component="taskInbox"]'))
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

test("inbox keeps results visible through reconnecting refresh", async ({ page, context }) => {
  let holdRefresh = false;
  let release!: () => void;
  const refresh = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/v1/tasks?*", async (route) => {
    if (holdRefresh) await refresh;
    await route.fulfill({
      json: {
        items: [{ ...task, title: "Reconnected task" }],
        nextCursor: null,
      },
    });
  });
  await page.goto("/tasks");
  const inbox = page.locator('[data-ui-component="taskInbox"]');
  await expect(
    page.getByRole("main").getByRole("link", { name: "Reconnected task" }),
  )
    .toBeVisible();
  holdRefresh = true;
  const search = await searchField(page);
  await context.setOffline(true);
  await expect(inbox).toHaveAttribute("data-state", "offline");
  await search.fill("reconnect");
  await context.setOffline(false);
  await expect(inbox).toHaveAttribute("data-state", "reconnecting");
  await expect(
    page.getByRole("main").getByRole("link", { name: "Reconnected task" }),
  )
    .toBeVisible();
  release();
  await expect(inbox).toHaveAttribute("data-state", "ready");
});

test("a search typed while reconnecting keeps the results and the reconnecting state", async ({ page, context }) => {
  let holdRefresh = false;
  let release!: () => void;
  const refresh = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/v1/tasks?*", async (route) => {
    if (holdRefresh) await refresh;
    await route.fulfill({
      json: {
        items: [{ ...task, title: "Reconnected task" }],
        nextCursor: null,
      },
    });
  });
  await page.goto("/tasks");
  const inbox = page.locator('[data-ui-component="taskInbox"]');
  await expect(
    page.getByRole("main").getByRole("link", { name: "Reconnected task" }),
  )
    .toBeVisible();
  holdRefresh = true;
  const search = await searchField(page);
  await context.setOffline(true);
  await expect(inbox).toHaveAttribute("data-state", "offline");
  await context.setOffline(false);
  await expect(inbox).toHaveAttribute("data-state", "reconnecting");
  const searched = page.waitForRequest((request) =>
    new URL(request.url()).searchParams.get("search") === "reconnect"
  );
  await search.fill("reconnect");
  await searched;
  await expect(inbox).toHaveAttribute("data-state", "reconnecting");
  await expect(
    page.getByRole("main").getByRole("link", { name: "Reconnected task" }),
  )
    .toBeVisible();
  release();
  await expect(inbox).toHaveAttribute("data-state", "ready");
});

test("invalid deep link never requests invented task identity", async ({ page }) => {
  let calls = 0;
  await page.route("**/v1/tasks/**", (route) => {
    calls++;
    return route.abort();
  });
  await page.goto("/tasks/not-a-uuid");
  await expect(page.getByText("This task is not available"))
    .toBeVisible();
  expect(calls).toBe(0);
});

test("late filter response cannot replace current results", async ({ page }) => {
  let release: () => void = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let slowStarted = false;
  await page.route("**/v1/tasks?*", async (route) => {
    const search = new URL(route.request().url()).searchParams.get("search");
    if (search === "slow") {
      slowStarted = true;
      await pending;
    }
    await route.fulfill({
      json: {
        items: [{
          ...task,
          title: search === "slow" ? "Stale result" : "Current result",
        }],
        nextCursor: null,
      },
    });
  });
  await page.goto("/tasks");
  await expect(
    page.getByRole("main").getByRole("link", { name: "Current result" }),
  )
    .toBeVisible();
  const search = await searchField(page);
  await search.fill("slow");
  await expect.poll(() => slowStarted).toBe(true);
  await expect(page.locator('[data-ui-component="taskInbox"]')).toHaveAttribute(
    "data-state",
    "loading",
  );
  await search.fill("fast");
  await expect(
    page.getByRole("main").getByRole("link", { name: "Current result" }),
  )
    .toBeVisible();
  release();
  await expect(page.getByRole("link", { name: "Stale result" })).toHaveCount(0);
  await expect(search).toHaveValue("fast");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

for (const locale of ["en-XA", "ar-XB"]) {
  test(`live inbox supports dark narrow ${locale} presentation`, async ({ page }) => {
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
    await page.route(
      "**/v1/tasks?*",
      (route) =>
        route.fulfill({
          json: { items: [{ ...task, currentRunId: null }], nextCursor: null },
        }),
    );
    await page.goto("/tasks");
    await expect(page.getByRole("main").getByRole("link", { name: task.title }))
      .toBeVisible();
    await expect(page.locator("html")).toHaveAttribute(
      "dir",
      locale === "ar-XB" ? "rtl" : "ltr",
    );
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(
      await page.evaluate(() =>
        document.documentElement.scrollWidth <=
          document.documentElement.clientWidth
      ),
    ).toBe(true);
  });
}

test("review: empty continuation retains previous navigation", async ({ page }) => {
  await page.route(
    "**/v1/tasks?*",
    (route) =>
      route.fulfill({
        json: new URL(route.request().url()).searchParams.has("cursor")
          ? { items: [], nextCursor: null }
          : { items: [task], nextCursor: "next" },
      }),
  );
  await page.goto("/tasks");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.locator('[data-ui-component="taskInbox"]')).toHaveAttribute(
    "data-state",
    "empty",
  );
  await expect(page.getByRole("button", { name: "Previous", exact: true }))
    .toBeVisible();
});

test("review: actual route targets and reload", async ({ page }, testInfo) => {
  await page.route(
    "**/v1/tasks?*",
    (route) =>
      route.fulfill({
        json: { items: [{ ...task, currentRunId: null }], nextCursor: null },
      }),
  );
  await page.route(
    `**/v1/tasks/${id}`,
    (route) => route.fulfill({ json: task }),
  );
  await page.route(
    "**/v1/artifacts?*",
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.goto("/tasks");
  await expect(page.getByRole("main").getByRole("link", { name: task.title }))
    .toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("task129-fix-inbox.png"),
    fullPage: true,
  });
  const targets = await page.locator(
    '[data-ui-component="taskInbox"] a, [data-ui-component="taskInbox"] input, [data-ui-component="taskInbox"] select',
  ).evaluateAll((nodes) =>
    nodes.map((node) => ({
      name: node.textContent || node.getAttribute("id"),
      width: node.getBoundingClientRect().width,
      height: node.getBoundingClientRect().height,
    }))
  );
  console.log("REVIEW_TARGETS", testInfo.project.name, JSON.stringify(targets));
  await page.getByRole("main").getByRole("link", { name: task.title }).click();
  await page.reload();
  await expect(page.getByText(task.description)).toBeVisible();
  await expect(page.locator('.bakery-application-rail a[href="/tasks"]'))
    .toHaveAttribute("aria-current", "page");
  await page.screenshot({
    path: testInfo.outputPath("task129-fix-detail.png"),
    fullPage: true,
  });
  for (const target of targets) {
    expect.soft(target.height, target.name || "target").toBeGreaterThanOrEqual(
      44,
    );
  }
});

const runStep = (page: Page, name: string) =>
  page.getByRole("list", { name: "Run steps" }).getByText(name, {
    exact: true,
  });

test("intercepted run view renders server current run and survives reload", async ({ page }) => {
  await page.route(
    "**/v1/tasks?*",
    (route) => route.fulfill({ json: { items: [task], nextCursor: null } }),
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
  await page.getByRole("main").getByRole("link", { name: task.title }).click();
  // The run id is not on the page until Details is opened, and then it is short.
  await page.getByText("Run details", { exact: true }).first().click();
  await expect(page.getByTestId("run-id-row")).toContainText(runId.slice(0, 8));
  await expect(runStep(page, "Publish")).toBeVisible();
  await page.reload();
  await page.getByText("Run details", { exact: true }).first().click();
  await expect(page.getByTestId("run-id-row")).toContainText(runId.slice(0, 8));
  await expect(runStep(page, "Publish")).toBeVisible();
});

test("queued run placement notices link to Machines and clear when placement is available", async ({ page }) => {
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
        ...(placementReason ? { placementReason } : {}),
      },
    }));
  await page.clock.install();
  await page.goto(`/tasks/${id}`);

  const accountNotice = page.getByText(
    "No machine has an account that can run this. Sign in on Machines > your machine > Accounts.",
  );
  await expect(accountNotice).toBeVisible();
  await expect(accountNotice.getByRole("link", { name: "Machines" }))
    .toHaveAttribute("href", "/machines");

  placementReason = "no_machine_online";
  await page.reload();
  const onlineNotice = page.getByText(
    "No machine is online. Start one or add one under Machines.",
  );
  await expect(onlineNotice).toBeVisible();
  await expect(onlineNotice.getByRole("link", { name: "Machines" }))
    .toHaveAttribute("href", "/machines");

  placementReason = undefined;
  await page.clock.fastForward(16_000);
  await expect(page.getByText(/No machine (has an account|is online)/))
    .toHaveCount(0);
});

test("intercepted duplicate sync event invalidates without duplicate step rows", async ({ page }) => {
  let syncCalls = 0;
  await page.route(
    "**/v1/tasks?*",
    (route) => route.fulfill({ json: { items: [task], nextCursor: null } }),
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
  await page.getByRole("main").getByRole("link", { name: task.title }).click();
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
    (route) => route.fulfill({ json: { items: [task], nextCursor: null } }),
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
  await page.getByRole("main").getByRole("link", { name: task.title }).click();
  await expect(
    page.getByRole("heading", {
      name: "This run could not be loaded.",
    }),
  ).toBeVisible();
  await expect(page.getByText(step.stepKey, { exact: true })).toHaveCount(0);
  expect(stepReads).toBe(0);
  expect(controlReads).toBe(0);
});

test("repository filter can select a repository beyond the first page", async ({ page }) => {
  const requests: URL[] = [];
  await page.route("**/v1/tasks?*", (route) => {
    requests.push(new URL(route.request().url()));
    return route.fulfill({ json: { items: [task], nextCursor: null } });
  });
  await mockRepositories(
    page,
    Array.from({ length: 101 }, (_, index) => `repo-${index}`),
    100,
  );
  await page.goto("/tasks");
  await chooseRepository(page, "example/repo-100");
  await expect(repositoryButton(page)).toHaveAccessibleName(
    "Repository: example/repo-100",
  );
  await expect.poll(() => requests.at(-1)?.searchParams.get("repositoryId"))
    .toBe("00000000-0000-4000-8000-000000000100");
});

test("the repository filter is hidden with fewer than two repositories", async ({ page }) => {
  await page.route(
    "**/v1/tasks?*",
    (route) => route.fulfill({ json: { items: [task], nextCursor: null } }),
  );
  await mockRepositories(page, ["web"]);
  const read = page.waitForResponse((response) =>
    response.url().includes("/v1/repositories?")
  );
  await page.goto("/tasks");
  await read;
  await expect(page.getByRole("main").getByRole("link", { name: task.title }))
    .toBeVisible();
  await expect(repositoryButton(page)).toHaveCount(0);
});

test("a long repository name stays on one line inside the filter bar", async ({ page }) => {
  await page.route(
    "**/v1/tasks?*",
    (route) => route.fulfill({ json: { items: [task], nextCursor: null } }),
  );
  const long = "onboarding-web-application-for-every-imported-repository";
  await mockRepositories(page, [long, "api"]);
  await page.goto("/tasks");
  await chooseRepository(page, `example/${long}`);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const button = repositoryButton(page);
    await expect(button).toHaveAttribute(
      "title",
      `Repository: example/${long}`,
    );
    const box = (await button.boundingBox())!;
    expect(box.height).toBeLessThan(60);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    const search = (await page.getByRole("button", {
      name: "Search",
      exact: true,
    }).boundingBox())!;
    expect(search.x - (box.x + box.width)).toBeLessThanOrEqual(16);
    expect(
      await page.evaluate(() =>
        document.documentElement.scrollWidth <= globalThis.innerWidth
      ),
    ).toBe(true);
    await (await searchField(page)).fill("repository");
    await dismissFilters(page);
    const term = page.getByRole("button", { name: /^Search(: .*)?$/ });
    await expect(term).toBeInViewport({ ratio: 1 });
    await page.getByRole("button", { name: "Clear search", exact: true })
      .click();
  }
});

test("empty continuation returns with unchanged filters", async ({ page }) => {
  const requests: URL[] = [];
  await page.route("**/v1/tasks?*", (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    return route.fulfill({
      json: url.searchParams.has("cursor")
        ? { items: [], nextCursor: null }
        : { items: [task], nextCursor: "next" },
    });
  });
  await mockRepositories(page, ["web", "api"]);
  await page.goto("/tasks");
  await (await searchField(page)).fill("needle");
  await (await statusField(page)).selectOption("draft");
  await dismissFilters(page);
  await chooseRepository(page, "example/web");
  const next = page.getByRole("button", { name: "Next", exact: true });
  await expect(next).toBeEnabled();
  await next.focus();
  await next.press("Enter");
  await expect(page.locator('[data-ui-component="taskInbox"]')).toHaveAttribute(
    "data-state",
    "empty",
  );
  const previous = page.getByRole("button", { name: "Previous", exact: true });
  await expect(previous).toBeEnabled();
  await previous.focus();
  await previous.press("Enter");
  await expect(page.getByRole("main").getByRole("link", { name: task.title }))
    .toBeVisible();
  await expect(previous).toBeVisible();
  // Returning to a fresh cached page need not issue another network request.
  await expect(previous).toBeDisabled();
  await expect(next).toBeEnabled();
  await expect(await searchField(page)).toHaveValue(
    "needle",
  );
  await expect(await statusField(page)).toHaveValue("draft");
  await dismissFilters(page);
  await expect(repositoryButton(page)).toHaveAccessibleName(
    "Repository: example/web",
  );
  const continuation = requests.find((url) => url.searchParams.has("cursor"))!;
  expect(continuation.searchParams.get("search")).toBe("needle");
  expect(continuation.searchParams.get("status")).toBe("draft");
  expect(continuation.searchParams.get("repositoryId")).toBe(task.repositoryId);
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
  const receipt = page.getByRole("status", { name: "Request sent" });
  await expect(receipt).toContainText("Request outcome unknown.");
  const observedReceipts = timeline(page).locator('[data-scope="control"]');
  await expect(observedReceipts).toHaveCount(1);
  await expect(observedReceipts.first()).toContainText("Request cancellation");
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
  await expect(receipt).toContainText("Request admitted.");
  await expect(receipt).toContainText("does not confirm what the machine did");
  await expect(observedReceipts).toHaveCount(2);
  // The list is newest first.
  await expect(observedReceipts.first()).toContainText("Request admitted.");
  await expect(observedReceipts.first()).toContainText(
    "does not confirm what the machine did",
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
  await expect(page.getByRole("status", { name: "Request sent" }))
    .toContainText("Request pending.");
  release();
  await expect(page.getByRole("status", { name: "Request sent" }))
    .toContainText("Request outcome unknown.");
  await chooseRunAction(page, "Check again");
  await expect(page.getByRole("status", { name: "Request sent" }))
    .toContainText("Request admitted.");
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
    const receipt = page.getByRole("status", {
      name: "Request sent",
    });
    await expect(receipt).toContainText(
      status === 403
        ? "not authorized"
        : status === 409
        ? "conflicted"
        : "rejected",
    );
    const observed = timeline(page).locator('[data-scope="control"]');
    await expect(observed).toHaveCount(1);
    await expect(observed).toContainText("Request interrupt");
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
  await resume.focus();
  await resume.press("Enter");
  await expect(page.getByRole("status", { name: "Request sent" }))
    .toContainText("Request admitted.");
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
    "data-tone",
    "danger",
  );
  for (const name of ["Pause run", "Resume run", "Interrupt the agent"]) {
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
  await expect(page.getByRole("status", { name: "Request sent" }))
    .toContainText("Request admitted.");
  expect(posts).toEqual([{ action: "cancel" }]);
  await expect(page.getByRole("status", { name: "Run updates" })).toHaveText(
    "Current run: Canceled",
  );
  await expect(runActionsTrigger(page)).toHaveCount(0);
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
  await expect(page.getByRole("status", { name: "Request sent" }))
    .toContainText("Request outcome unknown.");
  // While the task could not be refreshed nothing can be sent: no menu.
  await expect(runActionsTrigger(page)).toHaveCount(0);
  failedTask = false;
  // The refresh of the task failed: the warning notice about it has the retry.
  await page.locator('[data-ui-component="inlineNotice"]', {
    hasText: "This task could not be refreshed.",
  }).getByRole("button", { name: "Try again", exact: true }).click();
  await openRunActions(page);
  await expect(runAction(page, "Check again")).toBeEnabled();
  await runAction(page, "Check again").click();
  await expect(page.getByRole("status", { name: "Request sent" }))
    .toContainText("Request admitted.");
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
  const items = timeline(page).getByRole("listitem");
  // Newest first, and no "Run completed" row: the badge and the run line say it.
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
  const strip = page.locator('[data-ui-region="stage-strip"]');
  await expect(strip).toContainText("Plan · Stopped here");
  await expect(strip).not.toContainText("Current stage");
  await expect(strip.locator('[data-stage="plan"]')).toHaveAttribute(
    "data-tone",
    "muted",
  );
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
  expect((await startNew.boundingBox())!.y).toBeGreaterThan(
    (await notice.boundingBox())!.y,
  );
  await expect(page.getByText("No plan yet")).toHaveCount(0);
  await expect(page.getByText(/^Canceled .+\.$/)).toHaveCount(0);
  await expect(page.getByText("Canceled", { exact: true })).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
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
    await expect(startNew).toBeDisabled();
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
  await expect(
    page.locator('[data-ui-region="stage-strip"]'),
  ).toContainText("Implement · Stopped here");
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
  const [status, stage, words, tone] of [
    ["failed", "implement", "Implement · Failed here", "danger"],
    ["canceled", "implement", "Implement · Canceled here", "muted"],
    ["needs_human", "review", "Review · Stopped here", "muted"],
  ] as const
) {
  test(`a ${status} run's stage strip says how it ended where it ended (#429)`, async ({ page }) => {
    await mockSession(page, {
      runStatus: status,
      finishedAt: "2026-01-01T00:01:00.000Z",
      steps: [stepOf("brief", "completed")],
      stage,
    });
    await page.goto(`/tasks/${id}`);
    const strip = page.locator('[data-ui-region="stage-strip"]');
    await expect(strip).toContainText(words);
    await expect(strip).not.toContainText("Current stage");
    const ended = strip.locator(`[data-stage="${stage}"]`);
    await expect(ended).toHaveAttribute("data-tone", tone);
    const ink = await ended.evaluate((element, token) => {
      const probe = element.appendChild(document.createElement("span"));
      probe.style.color = `var(${token})`;
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }, tone === "danger" ? "--status-red" : "--ink-secondary");
    await expect(ended.locator(".ui-stage-strip__title")).toHaveCSS(
      "color",
      ink,
    );
    await expect(strip.getByText(words)).toHaveCSS("color", ink);
  });
}

test("a stopped task's failed run reads Stopped on the stage strip (#429)", async ({ page }) => {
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
  await expect(page.locator('[data-ui-region="stage-strip"]'))
    .toContainText("Plan · Stopped here");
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
  if (isMobile) await expect(page.getByText("No plan yet")).toBeVisible();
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
  await expect(
    page.getByRole("combobox", { name: "Step" }).locator("option"),
  ).toHaveText([
    "Repair review · phase 2 of 2 · review 2",
    "Repair review · phase 2 of 2 · review 3",
  ]);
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
  await still(page, "run-line-running-menu");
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
  // With one step there is no Step select, so the sentence names its step.
  await expect(page.getByText("Write task brief has no agent session."))
    .toBeVisible();
  await expect(page.getByText("This step has no agent session."))
    .toHaveCount(0);
  await still(page, "run-line-paused");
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
    // Raw output is one click away, never open on its own.
    for (
      const raw of await page.locator("details", { hasText: "Raw output" })
        .all()
    ) {
      await expect(raw).not.toHaveAttribute("open", "");
    }
    // The run notice replaces the mode hint inside the box on a wide screen; a
    // phone has no hint, so its notice keeps the line above the box.
    const composer = page.locator('[data-ui-region="composer"]');
    await expect(composer.getByText(/^A run is in progress\./)).toBeVisible();
    if (testInfo.project.name === "desktop") {
      await expect(composer.locator(".ui-message-composer__hint"))
        .toContainText(
          "A run is in progress.",
        );
      await expect(composer.locator(".ui-inline-notice")).toHaveCount(0);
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
      // A phone: the heading, the badge and Run actions share the first row,
      // the button at its end; the line of text goes under them.
      const trigger = (await runActionsTrigger(page).boundingBox())!;
      const heading = (await page.getByRole("heading", { name: "Current run" })
        .boundingBox())!;
      const started = (await page.getByText(/^Started /).boundingBox())!;
      const viewport = page.viewportSize()!.width;
      expect(Math.abs(
        (trigger.y + trigger.height / 2) - (heading.y + heading.height / 2),
      )).toBeLessThan(heading.height);
      expect(trigger.x + trigger.width).toBeGreaterThan(viewport - 40);
      expect(started.y).toBeGreaterThan(trigger.y + trigger.height - 2);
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
    const line = page.locator("#task-run-heading").locator("..").locator("+ *");
    await expect(line).toBeVisible();
    await expect(timeline(page)).toBeVisible();
    const above = (await line.boundingBox())!;
    const list = (await timeline(page).boundingBox())!;
    // Other gaps in the section are 24 to 40px: an empty part must not add its own.
    expect(list.y - (above.y + above.height)).toBeLessThanOrEqual(40);
  });
}

test("cancel losing to completion with ALREADY_TERMINAL renders the server winner", async ({ page }) => {
  let winner = "running";
  let posts = 0;
  await mockControlReads(page, () => winner);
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
  await expect(receipt).toContainText("Request cancellation");
  await expect(receipt).toContainText("conflicted with current server state");
  await expect(receipt).not.toHaveAttribute("data-state");
  await expect(timeline(page).getByText("Run canceled")).toHaveCount(0);
  await expect(runActionsTrigger(page)).toHaveCount(0);
  expect(posts).toBe(1);
});

test("offline and reconnecting are announced in the timeline banner, never as rows", async ({ page, context }) => {
  await mockSession(page, {
    runStatus: "running",
    steps: [stepOf("brief", "completed")],
  });
  await page.goto(`/tasks/${id}`);
  // The banner is a persistent status region beside the list, not a row of it.
  const banner = page.locator('[role="status"].ui-run-timeline__connectivity');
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

/**
 * The aside's facts sit under a closed Details control: open it and read the
 * short fingerprint (the first 12 characters, with Copy) and, when given, the size.
 */
async function expectAsideFacts(pane: Locator, sha256: string, size?: string) {
  // The control by its element, so a pseudo-locale label does not matter.
  await pane.locator("summary").click();
  const fingerprint = pane.getByTestId("artifact-fingerprint-row");
  await expect(fingerprint).toContainText(sha256.slice(0, 12));
  await expect(fingerprint).not.toContainText(sha256.slice(0, 13));
  if (size !== undefined) await expect(pane).toContainText(size);
}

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

test(
  "the artifact pane previews the current version as inert text with a safe link",
  async ({ page }) => {
    const { extracts } = await mockArtifact(page);
    await page.goto(`/tasks/${id}`);
    const pane = page.getByRole("complementary", {
      name: "Artifact",
      exact: true,
    });
    await expect(pane).toBeVisible();
    await expect(pane.getByRole("heading", { name: "Task brief" }))
      .toBeVisible();
    const versions = pane.getByRole("combobox", { name: "Artifact version" });
    await expect(versions).toHaveValue(versionIds[1]);
    const preview = pane.getByRole("region", { name: "Preview" });
    // The markdown is drawn as a document: the heading reads "Brief v2".
    await expect(preview).toContainText("Brief v2");
    // The extract is text, never markup.
    await expect(preview).toContainText("<script>alert(1)</script>");
    await expect(preview.locator("script")).toHaveCount(0);
    // The facts sit under a closed Details control, in short form.
    await expect(pane).toContainText("text/markdown");
    await expectAsideFacts(pane, briefDigest(1), `${briefSize(1)} B`);
    const open = pane.getByRole("link", { name: "Open", exact: true });
    await expect(open).toHaveAttribute(
      "href",
      `/tasks/${id}/artifacts/${artifactId}`,
    );
    const box = await open.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.width).toBeGreaterThanOrEqual(44);
    await versions.selectOption(versionIds[0]);
    await expect(preview).toContainText("Brief v1");
    await expect(pane.getByTestId("artifact-fingerprint-row")).toContainText(
      briefDigest(0).slice(0, 12),
    );
    expect(extracts).toContain(versionIds[0]);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await open.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(`${briefSize(0)} B`);
    const saving = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Download" }).first().click();
    expect(await readFile(await (await saving).path(), "utf8")).toBe(
      briefText(0),
    );
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  },
);

test("a truncated extract says so", async ({ page }) => {
  await mockArtifact(page, { hasMore: true });
  await page.goto(`/tasks/${id}`);
  const pane = page.getByRole("complementary", {
    name: "Artifact",
    exact: true,
  });
  await expect(pane.getByRole("status")).toContainText(
    "Preview truncated. Download the artifact to read all of it.",
  );
  await expect(pane.getByRole("region", { name: "Preview" }))
    .toBeVisible();
});

test("a brief the server refuses as not matching its record says so in the pane (#446)", async ({ page }) => {
  await mockArtifact(page);
  await page.route(
    /\/v1\/artifact-versions\/[^/]+\/(content|extract)(\?|$)/,
    (route) =>
      route.fulfill({
        status: 409,
        contentType: "application/problem+json",
        json: {
          type: "https://bakery.example/problems/artifact-content-mismatch",
          title: "ARTIFACT_CONTENT_MISMATCH",
          detail: "Stubbed ARTIFACT_CONTENT_MISMATCH.",
          status: 409,
          code: "ARTIFACT_CONTENT_MISMATCH",
          requestId: id,
          traceId: artifactId,
          retryable: false,
        },
      }),
  );
  await page.goto(`/tasks/${id}`);
  const pane = page.getByRole("complementary", {
    name: "Artifact",
    exact: true,
  });
  await expect(pane.getByText("This file does not match its record"))
    .toBeVisible();
  await expect(pane.getByRole("link", { name: "Open", exact: true }))
    .toBeVisible();
  await still(page, "task-artifact-pane-refused", pane);
});

test("an unsupported media type says no preview and never asks for the bytes", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (request) => {
    if (/\/(extract|content)(\?|$)/.test(request.url())) {
      asked.push(request.url());
    }
  });
  await mockArtifact(page, { mediaType: "application/zip" });
  await page.goto(`/tasks/${id}`);
  const pane = page.getByRole("complementary", {
    name: "Artifact",
    exact: true,
  });
  // The refusal is the preview's own content: no bytes are shown or asked for.
  await expect(pane.getByRole("region", { name: "Preview" })).toContainText(
    "No preview for this kind of file.",
  );
  await expect(pane.getByRole("link", { name: "Open", exact: true }))
    .toBeVisible();
  expect(asked).toEqual([]);
});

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

const briefStepId = stepOf("brief", "completed").id;
const implementStepId = stepOf("implement", "completed").id;

test("the aside prefers this run's patch over another run-owned artifact type", async ({ page }) => {
  const patchId = "00000000-0000-4000-8000-000000000040";
  const brief = {
    ...artifact,
    artifactType: "other",
    currentVersionId: versionIds[1],
  };
  const mockPatch = {
    id: patchId,
    taskId: id,
    artifactType: "patch",
    name: "Implement patch",
    currentVersionId: "00000000-0000-4000-8000-000000000041",
    createdAt: "2026-01-01T00:00:04.000Z",
    updatedAt: "2026-01-01T00:00:05.000Z",
    version: 1,
  };
  await mockArtifacts(page, [
    {
      artifact: brief,
      versions: [artifactVersion(1), artifactVersion(0)],
    },
    {
      artifact: mockPatch,
      versions: [{
        id: mockPatch.currentVersionId,
        artifactId: patchId,
        revision: 1,
        runStepId: implementStepId,
        authorId: "00000000-0000-4000-8000-000000000001",
        mediaType: "text/x-diff",
        sizeBytes: 32,
        sha256: digest("c"),
        subjectHeadSha: "a".repeat(40),
        subjectBaseSha: "b".repeat(40),
        metadata: {},
        createdAt: "2026-01-01T00:00:04.000Z",
        updatedAt: "2026-01-01T00:00:04.000Z",
        version: 1,
      }],
    },
  ]);
  await page.goto(`/tasks/${id}`);
  const pane = page.getByRole("complementary", {
    name: "Artifact",
    exact: true,
  });
  await expect(pane).toBeVisible();
  await expect(pane.getByRole("heading", { name: "Implement patch" }))
    .toBeVisible();
  await expectAsideFacts(pane, digest("c"));
  await expect(pane.getByRole("heading", { name: "Task brief" }))
    .toHaveCount(0);
});

test("the aside shows a run-owned non-patch artifact when the run has no patch", async ({ page }) => {
  // The progress-phase shape: the brief step published its markdown document,
  // the implement step has produced nothing yet.
  const document = {
    ...artifact,
    artifactType: "other",
    currentVersionId: versionIds[1],
  };
  await mockArtifacts(page, [
    {
      artifact: document,
      versions: [{
        id: versionIds[1],
        artifactId,
        revision: 1,
        runStepId: briefStepId,
        authorId: "00000000-0000-4000-8000-000000000001",
        mediaType: "text/markdown",
        sizeBytes: 96,
        sha256: digest("a"),
        subjectHeadSha: null,
        subjectBaseSha: null,
        metadata: {},
        createdAt: "2026-01-01T00:00:02.000Z",
        updatedAt: "2026-01-01T00:00:02.000Z",
        version: 1,
      }],
    },
  ]);
  await page.goto(`/tasks/${id}`);
  const pane = page.getByRole("complementary", {
    name: "Artifact",
    exact: true,
  });
  await expect(pane.getByRole("heading", { name: "Task brief" })).toBeVisible();
  await expectAsideFacts(pane, digest("a"));
});

test("an artifact published outside this run never becomes the aside card", async ({ page }) => {
  const foreign = {
    ...artifact,
    artifactType: "patch",
    name: "Prior run patch",
    currentVersionId: versionIds[0],
  };
  await mockArtifacts(page, [
    {
      artifact: foreign,
      versions: [{
        ...artifactVersion(0, "text/x-diff"),
        // A foreign run's version: no run step of this run published it.
        runStepId: "00000000-0000-4000-8000-00000000ffff",
      }],
    },
  ]);
  await page.goto(`/tasks/${id}`);
  await expect(
    page.getByLabel("Task artifacts").getByText("Prior run patch"),
  ).toBeVisible();
  const pane = page.getByRole("complementary", {
    name: "Artifact",
    exact: true,
  });
  await expect(pane).toHaveCount(0);
});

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

test("a task artifact opens in the viewer, pages by arrow key and gives focus back", async ({ page }) => {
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
  const opener = page.getByLabel("Task artifacts", { exact: true })
    .getByRole("link", { name: "Open artifact" }).first();
  await opener.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Changes", exact: true }))
    .toBeVisible();
  await expect(dialog.locator(".cm-content")).toContainText("0".repeat(32));
  const downloading = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download" }).first().click();
  expect((await downloading).suggestedFilename()).toMatch(/^codex-patch-/);
  await page.keyboard.press("ArrowRight");
  await expect(dialog.getByRole("heading", { name: "notes.bin" }))
    .toBeVisible();
  await expect(dialog).toContainText(
    "Bakery can't show this kind of file here.",
  );
  await page.keyboard.press("ArrowLeft");
  await expect(dialog.getByRole("heading", { name: "Changes", exact: true }))
    .toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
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
  await page.getByLabel("Task artifacts", { exact: true })
    .getByRole("link", { name: "Open artifact" }).first().click();
  const dialog = page.getByRole("dialog");
  const download = dialog.getByRole("button", { name: "Download" }).first();
  await download.click();
  await page.keyboard.press("ArrowRight");
  await expect(dialog.getByRole("heading", { name: "second.bin" }))
    .toBeVisible();
  release.resolve();
  const second = page.waitForEvent("download");
  await download.click();
  await second;
  expect(downloads).toEqual(["second.bin"]);
});

test("the pager keeps the arrow keys after its last file, and a file over 8 MiB is not downloaded", async ({ page }) => {
  test.skip(test.info().project.name === "mobile", "no pager on a phone");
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
  await page.getByLabel("Task artifacts", { exact: true })
    .getByRole("link", { name: "Open artifact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Next file" }).click();
  await expect(dialog).toContainText("too large to download here");
  await expect(dialog.getByRole("button", { name: "Download" })).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: "Open the file page" }))
    .toBeVisible();
  await page.keyboard.press("ArrowLeft");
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

async function openFirstFile(page: Page) {
  await page.goto(`/tasks/${id}`);
  await page.getByLabel("Task artifacts", { exact: true })
    .getByRole("link", { name: "Open artifact" }).first().click();
  return page.getByRole("dialog");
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
  await dialog.getByRole("button", { name: "Copy" }).click();
  await expect(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute(
    "data-copied",
    "def main():\n    return 1\n",
  );
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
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
  await dialog.getByRole("heading", { name: "notes.md" }).click();
  await page.keyboard.press("ArrowRight");
  await expect(dialog.locator(".cm-line")).toHaveCount(6);
  await windowStill(page, "viewer-json");
  await dialog.getByText("Raw", { exact: true }).click();
  await expect(dialog.locator(".cm-line")).toHaveCount(1);
  await dialog.getByRole("heading", { name: "data.json" }).click();
  await page.keyboard.press("ArrowRight");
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
  for (const name of ["Copy", "Download"]) {
    const lines = await dialog.getByRole("button", { name, exact: true })
      .evaluate((button) => {
        const text = document.createRange();
        text.selectNodeContents(button);
        return new Set([...text.getClientRects()].map((rect) => rect.top)).size;
      });
    expect(lines, name).toBe(1);
  }
  await windowStill(page, "viewer-active-as-text");
  await page.keyboard.press("ArrowRight");
  await expect(dialog.locator(".cm-content")).toContainText("<script>");
  await expect(note).toBeVisible();
  await expect(dialog.locator("iframe, script, object, embed")).toHaveCount(0);
  expect(await page.evaluate(() => "ran" in window)).toBe(false);
});

function blankPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const frame = Buffer.alloc(body.length + 8);
    frame.writeUInt32BE(data.length, 0);
    body.copy(frame, 4);
    frame.writeUInt32BE(crc32(body), body.length + 4);
    return frame;
  };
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
  await page.keyboard.press("ArrowRight");
  await expect(dialog.getByRole("heading", { name: "Findings" }))
    .toBeVisible();
  await page.keyboard.press("ArrowRight");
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
  await dialog.getByRole("heading", { name: "paper.pdf" }).click();
  await page.keyboard.press("ArrowRight");
  const video = dialog.locator("video");
  await expect(video).toHaveAttribute("src", /^blob:/);
  await expect(video).toHaveAttribute("controls", "");
  await expect(page.locator("html")).toHaveAttribute(
    "data-revoked",
    new RegExp(pdf),
  );
  const clip = (await video.getAttribute("src"))!;
  await page.keyboard.press("Escape");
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
  const phone = test.info().project.name === "mobile";
  const list = dialog.getByRole("navigation", { name: "Changed files" });
  const select = dialog.getByRole("combobox", { name: "Changed files" });
  const choose = async (path: string) => {
    if (phone) {
      await expect(list).toBeHidden();
      const option = select.getByRole("option").filter({
        hasText: path.slice(path.lastIndexOf("/") + 1),
      });
      await select.selectOption(await option.getAttribute("value"));
    } else {
      await expect(select).toBeHidden();
      await list.getByRole("button").filter({ hasText: path }).click();
    }
  };
  return { phone, list, select, choose };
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
  const { phone, select, choose } = patchFiles(dialog);
  if (phone) {
    await expect(select.getByRole("option").first()).toHaveText(
      /window\.ts.*src\/retention.*\+2 \u22121/,
    );
  }
  await windowStill(page, "viewer-diff");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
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
  await expect(binary).toContainText("There are no lines to show.");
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
  await expect(empty).toContainText("File mode 100644.");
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
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.press("ArrowRight");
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
  await page.getByLabel("Task artifacts", { exact: true })
    .getByRole("link", { name: "Open artifact" }).first().click();
  const reopened = page.getByRole("dialog");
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
  await dialog.getByRole("button", { name: "Copy" }).click();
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
    { length: 230 },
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
  const { phone, list, select } = patchFiles(dialog);
  const more = dialog.getByRole("button", { name: "Show more files" });
  const entries = phone
    ? select.getByRole("option")
    : list.getByRole("button", { name: /file-\d+\.ts/ });
  await expect(entries).toHaveCount(100);
  await more.click();
  await expect(entries).toHaveCount(200);
  if (phone) await expect(select).toBeFocused();
  else await expect(entries.nth(100)).toBeFocused();
  await more.click();
  await expect(entries).toHaveCount(230);
  await expect(more).toHaveCount(0);
  if (phone) await expect(select).toBeFocused();
  else await expect(entries.nth(200)).toBeFocused();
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
  await page.getByRole("link", { name: /Open artifact/ }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  const { choose } = patchFiles(dialog);
  await choose("docs/retention.md");
  const renamed = dialog.getByRole("group", { name: "docs/retention.md" });
  await expect(renamed).toContainText("\u2066docs/old-name.md\u2069");
  await expect(renamed.locator(".ui-diff-review__path")).toHaveAttribute(
    "dir",
    "ltr",
  );
  await windowStill(page, "viewer-diff-rtl");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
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
  await page.keyboard.press("ArrowRight");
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

test(
  "attached files share one table above the run's outputs (#446)",
  async ({ page }, testInfo) => {
    const patch = storedEntry(1, "patch", "Implement patch", 640);
    const large = storedEntry(
      2,
      "attachment",
      "interviews.pdf",
      12 * 1024 ** 2,
      3,
    );
    const broken = storedEntry(3, "attachment", "notes.txt", 40);
    const slow = storedEntry(4, "attachment", "week-1.csv", 2048);
    await mockArtifacts(page, [patch, large, broken, slow]);
    const unread = await holdVersions(page, broken);
    const release = Promise.withResolvers<void>();
    await page.route(
      `**/v1/artifacts/${slow.artifact.id}/versions*`,
      async (route) => {
        await release.promise;
        await route.fulfill({
          json: { items: slow.versions, nextCursor: null },
        });
      },
    );
    await page.goto(`/tasks/${id}`);
    const section = page.getByLabel("Task artifacts", { exact: true });
    const files = attachedFiles(section, testInfo.project.name === "mobile");
    await files.expectRead("interviews.pdf", "12 MB", 3);
    const brokenRow = files.row("notes.txt");
    await expect(brokenRow).toContainText(UNREAD, { timeout: 20_000 });
    await expect(
      files.row("week-1.csv").getByLabel("Loading file details").first(),
    ).toBeVisible();
    const cards = section.locator('[data-ui-component="runArtifactSummary"]');
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText("Implement patch");
    await expect(section.getByText("Unknown")).toHaveCount(0);
    expect((await files.list.boundingBox())!.y).toBeLessThan(
      (await cards.boundingBox())!.y,
    );
    await files.list.scrollIntoViewIfNeeded();
    await still(page, "task-attached-files-states");
    unread.failing = false;
    await brokenRow.getByRole("button", { name: "Try again to load notes.txt" })
      .click();
    release.resolve();
    await files.expectRead("notes.txt", "40 B", 1);
    await files.expectRead("week-1.csv", "2 KB", 1);
    await files.list.scrollIntoViewIfNeeded();
    await still(page, "task-attached-files");
    await files.list.getByRole("link", { name: "interviews.pdf" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/tasks/${id}/artifacts/${large.artifact.id}$`),
    );
  },
);

test("a run output whose details can't load says so and tries again (#446)", async ({ page }) => {
  const patch = storedEntry(5, "patch", "Implement patch", 640);
  await mockArtifacts(page, [patch]);
  const unread = await holdVersions(page, patch);
  await page.goto(`/tasks/${id}`);
  const section = page.getByLabel("Task artifacts", { exact: true });
  const card = section.locator('[data-ui-component="runArtifactSummary"]');
  await expect(card).toContainText(UNREAD, { timeout: 20_000 });
  await expect(card.getByText("Unknown")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Download" })).toHaveCount(0);
  await card.scrollIntoViewIfNeeded();
  await still(page, "task-output-unread");
  unread.failing = false;
  await card.getByRole("button", { name: "Try again" }).click();
  await expect(card).toContainText("Version 1");
  await expect(card).not.toContainText(UNREAD);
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

test("a transcript log owned by this run never becomes the aside card", async ({ page }) => {
  const log = {
    ...artifact,
    artifactType: "log",
    name: "output-transcript/session/segment",
    currentVersionId: versionIds[0],
  };
  await mockArtifacts(page, [
    { artifact: log, versions: [artifactVersion(0, "text/plain")] },
  ]);
  await page.goto(`/tasks/${id}`);
  const pane = page.getByRole("complementary", {
    name: "Artifact",
    exact: true,
  });
  await expect(pane).toHaveCount(0);
  await expect(page.getByText("output-transcript/session/segment"))
    .toHaveCount(0);
});

test("the aside prefers this run's patch even when it sits on a later page", async ({ page }) => {
  const patchId = "00000000-0000-4000-8000-000000000040";
  const brief = {
    ...artifact,
    artifactType: "other",
    currentVersionId: versionIds[1],
  };
  const laterPatch = {
    id: patchId,
    taskId: id,
    artifactType: "patch",
    name: "Implement patch",
    currentVersionId: "00000000-0000-4000-8000-000000000041",
    createdAt: "2026-01-01T00:00:04.000Z",
    updatedAt: "2026-01-01T00:00:05.000Z",
    version: 1,
  };
  await mockArtifacts(page, [
    {
      artifact: brief,
      versions: [artifactVersion(1), artifactVersion(0)],
    },
    {
      artifact: laterPatch,
      versions: [{
        id: laterPatch.currentVersionId,
        artifactId: patchId,
        revision: 1,
        runStepId: implementStepId,
        authorId: "00000000-0000-4000-8000-000000000001",
        mediaType: "text/x-diff",
        sizeBytes: 32,
        sha256: digest("c"),
        subjectHeadSha: "a".repeat(40),
        subjectBaseSha: "b".repeat(40),
        metadata: {},
        createdAt: "2026-01-01T00:00:04.000Z",
        updatedAt: "2026-01-01T00:00:04.000Z",
        version: 1,
      }],
    },
  ], { pageSize: 1 });
  await page.goto(`/tasks/${id}`);
  const pane = page.getByRole("complementary", {
    name: "Artifact",
    exact: true,
  });
  await expect(pane.getByRole("heading", { name: "Implement patch" }))
    .toBeVisible();
  await expect(pane.getByRole("heading", { name: "Task brief" }))
    .toHaveCount(0);
});

test("the aside prefers this run's patch and never flashes the brief while that page loads", async ({ page }) => {
  const patchId = "00000000-0000-4000-8000-000000000040";
  const brief = {
    ...artifact,
    artifactType: "other",
    currentVersionId: versionIds[1],
  };
  const laterPatch = {
    id: patchId,
    taskId: id,
    artifactType: "patch",
    name: "Implement patch",
    currentVersionId: "00000000-0000-4000-8000-000000000041",
    createdAt: "2026-01-01T00:00:04.000Z",
    updatedAt: "2026-01-01T00:00:05.000Z",
    version: 1,
  };
  await mockArtifacts(page, [
    {
      artifact: brief,
      versions: [artifactVersion(1), artifactVersion(0)],
    },
    {
      artifact: laterPatch,
      versions: [{
        id: laterPatch.currentVersionId,
        artifactId: patchId,
        revision: 1,
        runStepId: implementStepId,
        authorId: "00000000-0000-4000-8000-000000000001",
        mediaType: "text/x-diff",
        sizeBytes: 32,
        sha256: digest("c"),
        subjectHeadSha: "a".repeat(40),
        subjectBaseSha: "b".repeat(40),
        metadata: {},
        createdAt: "2026-01-01T00:00:04.000Z",
        updatedAt: "2026-01-01T00:00:04.000Z",
        version: 1,
      }],
    },
  ], { pageSize: 1 });
  // Registered last, so it runs first: hold the second page back.
  let requested!: () => void;
  const secondPageRequested = new Promise<void>((resolve) => {
    requested = resolve;
  });
  await page.route("**/v1/artifacts?*cursor=*", async (route) => {
    requested();
    await new Promise((resolve) => setTimeout(resolve, 2500));
    await route.fallback();
  });
  await page.goto(`/tasks/${id}`);
  const pane = page.getByRole("complementary", {
    name: "Artifact",
    exact: true,
  });
  await secondPageRequested;
  // Long enough for the pane to settle on the brief if it wrongly did.
  await page.waitForTimeout(1000);
  // One immediate count: `toHaveCount` would retry until the page arrives.
  expect(await pane.getByText("Task brief", { exact: true }).count()).toBe(0);
  await expect(pane.getByRole("heading", { name: "Implement patch" }))
    .toBeVisible();
  await expect(pane.getByRole("heading", { name: "Task brief" }))
    .toHaveCount(0);
});

test("the aside is not empty while a later page may hold this run's patch", async ({ page }) => {
  const patchId = "00000000-0000-4000-8000-000000000040";
  const log = {
    ...artifact,
    artifactType: "log",
    name: "output-transcript/session/segment",
    currentVersionId: versionIds[0],
  };
  const laterPatch = {
    id: patchId,
    taskId: id,
    artifactType: "patch",
    name: "Implement patch",
    currentVersionId: "00000000-0000-4000-8000-000000000041",
    createdAt: "2026-01-01T00:00:04.000Z",
    updatedAt: "2026-01-01T00:00:05.000Z",
    version: 1,
  };
  await mockArtifacts(page, [
    { artifact: log, versions: [artifactVersion(0, "text/plain")] },
    {
      artifact: laterPatch,
      versions: [{
        id: laterPatch.currentVersionId,
        artifactId: patchId,
        revision: 1,
        runStepId: implementStepId,
        authorId: "00000000-0000-4000-8000-000000000001",
        mediaType: "text/x-diff",
        sizeBytes: 32,
        sha256: digest("c"),
        subjectHeadSha: "a".repeat(40),
        subjectBaseSha: "b".repeat(40),
        metadata: {},
        createdAt: "2026-01-01T00:00:04.000Z",
        updatedAt: "2026-01-01T00:00:04.000Z",
        version: 1,
      }],
    },
  ], { pageSize: 1 });
  let requested!: () => void;
  const secondPageRequested = new Promise<void>((resolve) => {
    requested = resolve;
  });
  await page.route("**/v1/artifacts?*cursor=*", async (route) => {
    requested();
    await new Promise((resolve) => setTimeout(resolve, 2500));
    await route.fallback();
  });
  await page.goto(`/tasks/${id}`);
  const pane = page.getByRole("complementary", {
    name: "Artifact",
    exact: true,
  });
  await secondPageRequested;
  await page.waitForTimeout(1000);
  // One immediate count: `toHaveCount` would retry until the page arrives.
  expect(
    await pane.getByText("This run has published no artifact yet.").count(),
  ).toBe(0);
  await expect(pane.getByRole("heading", { name: "Implement patch" }))
    .toBeVisible();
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
    await expect(page.locator('[data-ui-component="runTimeline"]'))
      .toBeVisible();
    const pane = page.locator('[data-ui-component="artifactPane"]');
    await expectAsideFacts(pane, briefDigest(1, "application/json"));
    // At 320 px the Fingerprint name, its info icon and the value never overlap,
    // whatever the locale's name is.
    const fingerprint = pane.getByTestId("artifact-fingerprint-row");
    const icon = (await fingerprint.locator(".ui-help-tip .ui-icon").first()
      .boundingBox())!;
    const value = (await fingerprint.locator('[data-ui-component="dataText"]')
      .first().boundingBox())!;
    expect(
      icon.x < value.x + value.width && value.x < icon.x + icon.width &&
        icon.y < value.y + value.height && value.y < icon.y + icon.height,
    ).toBe(false);
    await expect(pane.locator("pre")).toHaveAttribute("dir", "ltr");
    await expect(pane.locator("pre")).toHaveCSS("direction", "ltr");
    expect(
      await page.evaluate(() =>
        document.documentElement.scrollWidth <=
          document.documentElement.clientWidth
      ),
    ).toBe(true);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
}

// The artifact Details, open, as a still: desktop and phone, light and dark, in a
// left-to-right and a right-to-left locale. Written only when stills are asked for.
for (
  const [locale, narrow] of [["en", null], ["ar-XB", null], [
    "ar-XB",
    320,
  ]] as const
) {
  test(`still: the artifact details open, ${locale}${narrow ? ` at ${narrow}` : ""}`, async ({ page }) => {
    if (narrow) await page.setViewportSize({ width: narrow, height: 800 });
    await page.addInitScript((value) => {
      Object.defineProperty(navigator, "languages", {
        configurable: true,
        value: [value],
      });
    }, locale);
    await mockUserPreferences(page, {
      effectiveLocale: locale,
      direction: locale === "ar-XB" ? "rtl" : "ltr",
    });
    await mockArtifact(page, { mediaType: "application/json" });
    await page.goto(`/tasks/${id}`);
    const pane = page.locator('[data-ui-component="artifactPane"]');
    await expectAsideFacts(pane, briefDigest(1, "application/json"));
    await still(
      page,
      `artifact-details-${locale}${narrow ? `-${narrow}` : ""}`,
      pane,
    );
  });
}

async function mockWorkPages(page: Page) {
  await page.route("**/v1/tasks?*", (route) => {
    const url = new URL(route.request().url());
    const second = url.searchParams.has("cursor");
    return route.fulfill({
      json: {
        items: [{ ...task, title: second ? "Second page" : task.title }],
        nextCursor: second ? null : "opaque-next",
      },
    });
  });
  await page.route(
    `**/v1/tasks/${id}`,
    (route) => route.fulfill({ json: task }),
  );
  await page.route(
    "**/v1/artifacts?*",
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await mockRepositories(page, ["web", "api"]);
}

test("Work keeps its filters and page in the address through a reload and Back from a task", async ({ page }) => {
  await mockWorkPages(page);
  await page.goto("/tasks");
  await (await searchField(page)).fill("needle");
  await (await statusField(page)).selectOption("draft");
  await dismissFilters(page);
  await chooseRepository(page, "example/web");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("link", { name: "Second page" })).toBeVisible();
  await expect(page).toHaveURL(/q=needle/);
  await expect(page).toHaveURL(/status=draft/);
  await expect(page).toHaveURL(new RegExp(`repository=${task.repositoryId}`));
  await expect(page).toHaveURL(/pages=/);
  const keptAsLeft = async () => {
    await expect(page.getByRole("link", { name: "Second page" })).toBeVisible();
    await expect(await searchField(page)).toHaveValue("needle");
    await expect(await statusField(page)).toHaveValue("draft");
    await dismissFilters(page);
    await expect(repositoryButton(page)).toHaveAccessibleName(
      "Repository: example/web",
    );
  };
  await page.reload();
  await keptAsLeft();
  await page.getByRole("link", { name: "Second page" }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}$`));
  await page.goBack();
  await keptAsLeft();
});

test("Clear filters on Work clears them from the address too", async ({ page }) => {
  await page.route("**/v1/tasks?*", (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({
      json: {
        items: url.searchParams.has("search") ? [] : [task],
        nextCursor: null,
      },
    });
  });
  await mockRepositories(page, ["web", "api"]);
  await page.goto("/tasks?q=zzz&status=draft");
  await page.getByRole("button", { name: "Clear filters", exact: true })
    .click();
  await expect(page.getByRole("main").getByRole("link", { name: task.title }))
    .toBeVisible();
  await expect(page).not.toHaveURL(/q=|status=/);
  await expect(await searchField(page)).toHaveValue("");
  await expect(await statusField(page)).toHaveValue("");
});

test("a saved Work page the server refuses starts again from the first page, filters kept", async ({ page }) => {
  await page.route("**/v1/tasks?*", (route) => {
    const url = new URL(route.request().url());
    return url.searchParams.get("cursor") === "gone"
      ? route.fulfill(problem(400, "INVALID_CURSOR"))
      : route.fulfill({ json: { items: [task], nextCursor: "opaque-next" } });
  });
  await mockRepositories(page, ["web", "api"]);
  await page.goto(
    `/tasks?status=draft&pages=${encodeURIComponent('["gone"]')}`,
  );
  await expect(page.getByRole("main").getByRole("link", { name: task.title }))
    .toBeVisible();
  await expect(page).not.toHaveURL(/pages=/);
  await expect(page).toHaveURL(/status=draft/);
  await expect(await statusField(page)).toHaveValue("draft");
  await expect(page.locator('[data-ui-component="taskInbox"]')).toHaveAttribute(
    "data-state",
    "ready",
  );
});

test("a Work status the page does not know leaves the address", async ({ page }) => {
  await mockWorkPages(page);
  await page.goto("/tasks?status=bogus");
  await expect(page.getByRole("main").getByRole("link", { name: task.title }))
    .toBeVisible();
  await expect(page).not.toHaveURL(/status=/);
  await expect(await statusField(page)).toHaveValue("");
});

test("Work returns to the same scroll position after Back from a task", async ({ page }) => {
  const rows = Array.from({ length: 25 }, (_, position) => ({
    ...task,
    id: `00000000-0000-4000-8000-${String(position + 100).padStart(12, "0")}`,
    title: `Row ${position}`,
  }));
  await page.route(
    "**/v1/tasks?*",
    (route) => route.fulfill({ json: { items: rows, nextCursor: null } }),
  );
  await page.route(
    /\/v1\/tasks\/00000000-0000-4000-8000-0000000001\d\d$/,
    (route) => route.fulfill({ json: task }),
  );
  await page.route(
    "**/v1/artifacts?*",
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await mockRepositories(page, ["web", "api"]);
  await page.goto("/tasks");
  await expect(page.getByRole("main").getByRole("link", { name: "Row 0" }))
    .toBeVisible();
  await page.evaluate(() => globalThis.scrollTo(0, 400));
  await expect.poll(() => page.evaluate(() => globalThis.scrollY)).toBe(400);
  await page.getByRole("main").getByRole("link", { name: /^Row 14\b/ }).click();
  await expect(page).toHaveURL(
    /\/tasks\/00000000-0000-4000-8000-0000000001\d\d$/,
  );
  await page.goBack();
  await expect(page.getByRole("main").getByRole("link", { name: "Row 0" }))
    .toBeAttached();
  await expect.poll(() => page.evaluate(() => globalThis.scrollY))
    .toBeGreaterThan(
      300,
    );
});

test("a search applied on a phone fills the row, with its clear button inside it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(
    "**/v1/tasks?*",
    (route) =>
      route.fulfill({
        json: {
          items: [{ ...task, title: "Reconnected task" }],
          nextCursor: null,
        },
      }),
  );
  await page.goto("/tasks");
  await expect(
    page.getByRole("main").getByRole("link", { name: "Reconnected task" }),
  )
    .toBeVisible();
  const search = await searchField(page);
  await search.fill("health");
  await page.keyboard.press("Escape");
  const field = await page.getByRole("button", { name: "Search: health" })
    .boundingBox();
  const clear = await page.getByRole("button", { name: "Clear search" })
    .boundingBox();
  const row = await page.locator("[data-search-filter]").locator("..")
    .boundingBox();
  expect(field!.x + field!.width).toBeGreaterThan(row!.x + row!.width - 24);
  expect(clear!.x).toBeGreaterThan(field!.x);
  expect(clear!.x + clear!.width).toBeLessThanOrEqual(
    field!.x + field!.width + 1,
  );
  expect(clear!.width).toBeGreaterThanOrEqual(44);
});
