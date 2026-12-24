import { loadFailed } from "./helpers/load-failed.ts";
import { presetRead } from "./helpers/preset-read.ts";
import {
  expect,
  type Locator,
  type Page,
  type Route,
  test,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import {
  mockAuthenticatedSession,
  mockUserPreferences,
} from "./helpers/mock-session.ts";
import { still, wideWindow } from "./helpers/stills.ts";
import { quietTaskReads } from "./helpers/quiet-task-reads.ts";
import { expectScene } from "./helpers/scene.ts";
import { goOffline } from "./helpers/go-offline.ts";
import { ticket } from "./helpers/issues-fixture.ts";
import { worker } from "./helpers/machines-fixture.ts";

const organizationId = "00000000-0000-4000-8000-000000000003";
const principalId = "00000000-0000-4000-8000-000000000001";
const intentKey = `bakery.taskComposer.intent:${organizationId}:${principalId}`;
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
type ComposerAvailability = {
  status: "ready" | "setup_required";
  reasons: string[];
  minimumBudgetLimitUsd?: string | null;
};
const preset = (
  availability: ComposerAvailability = {
    status: "ready",
    reasons: [],
  },
) =>
  presetRead({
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
    availability: { minimumBudgetLimitUsd: null, ...availability },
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
  // Required since #921: the run's pinned environment.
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
const problem = (status: number, code: string, retryable = false) => ({
  type: "about:blank",
  title: code,
  status,
  code,
  detail: "The server refused the request.",
  requestId: "00000000-0000-4000-8000-000000000110",
  traceId: "00000000-0000-4000-8000-000000000111",
  retryable,
});

/** Every availability reason, with the copy the composer owes it. */
const REASON_COPY: Record<string, string> = {
  repository_archived:
    "This repository is archived. Restore it in Repositories to start tasks here.",
  application_archived:
    "The application this repository belongs to is archived. Restore it in Repositories to start tasks here.",
  no_active_profile:
    "This repository is not set up for Bakery yet. Finish its setup in Repositories.",
  coding_agent_unbound:
    "No coding model is chosen for this repository. An organization administrator can choose one in the repository's setup.",
  coding_agent_disabled:
    "The coding model chosen for this repository is turned off or no longer available. An organization administrator can turn it on or choose another.",
  coding_agent_unbilled:
    "The coding model has no way to pay for its use. Add a billing source on the machine it runs on, or publish a new version of the model with an API key and choose it for this repository.",
  coding_agent_capability_denied:
    "The coding model chosen for this repository is not allowed to change code. An organization administrator can choose a different model.",
  coding_agent_unpriced:
    "Bakery has no price for the coding model, so it cannot work out a budget. Ask whoever runs your Bakery server to add the price.",
  review_agent_unavailable:
    "This workflow has a second model check the work, and none is available. An organization administrator can pick one that is turned on and has a way to pay for its use.",
  repair_agent_unavailable:
    "This workflow fixes problems it finds, and no model is available to do that. An organization administrator can choose a model for fixes that is turned on and has a way to pay for its use.",
  profile_effect_denied:
    "This repository's setup does not allow something this workflow needs to do. Choose a different workflow, or ask an organization administrator to change the repository's setup.",
  budget_below_reservation:
    "The budget for this task is lower than the amount Bakery must set aside to start. Raise the budget.",
  budget_policy_unavailable:
    "Bakery could not read your organization's budget settings, so it cannot set money aside for this task. Try again in a moment; if it continues, ask whoever runs your Bakery server.",
  required_check_missing:
    "Your organization requires a check that this workflow does not run. Choose a workflow that runs checks, or ask an organization administrator to change the rule in Repository rules.",
};

type Seen = {
  tasks: { key: string | undefined; body: unknown }[];
  runs: { key: string | undefined; body: unknown; taskId: string }[];
  messages: { key: string | undefined; body: unknown }[];
};

/**
 * Mock the composer's reads and writes. `presets` answers
 * `workflowPresets.list`; `runReply` answers `runs.create` per attempt.
 */
async function mockComposer(
  page: Page,
  options: {
    availability?: ComposerAvailability;
    taskReply?: (route: Route, attempt: number) => Promise<void> | void;
    runReply?: (route: Route, attempt: number) => Promise<void> | void;
    messageReply?: (route: Route, attempt: number) => Promise<void> | void;
    taskAfterRun?: () => unknown;
    presets?: unknown[];
    repositories?: unknown[];
    spendLimits?: boolean | "unread";
  } = {},
): Promise<Seen> {
  const seen: Seen = { tasks: [], runs: [], messages: [] };
  let created = false;
  await page.route(
    "**/v1/spend-settings",
    (route) =>
      options.spendLimits === "unread"
        ? route.fulfill({ status: 500, json: {} })
        : route.fulfill({
          json: { enforceLimits: options.spendLimits ?? true, version: 1 },
        }),
  );
  await page.route(
    "**/v1/repositories?*",
    (route) =>
      route.fulfill({
        json: {
          items: options.repositories ?? [repository],
          nextCursor: null,
        },
      }),
  );
  await page.route("**/v1/workflow-presets*", (route) =>
    route.fulfill({
      json: {
        items: options.presets ?? [preset(options.availability)],
        nextCursor: null,
      },
    }));
  await page.route("**/v1/tasks?*", (route) =>
    route.fulfill({
      json: {
        items: created ? [task] : [],
        nextCursor: null,
      },
    }));
  await page.route("**/v1/tasks", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const headers = route.request().headers();
    expect(headers["bakery-organization-id"]).toBe(organizationId);
    seen.tasks.push({
      key: headers["idempotency-key"],
      body: route.request().postDataJSON(),
    });
    if (options.taskReply) {
      return options.taskReply(route, seen.tasks.length);
    }
    created = true;
    return route.fulfill({ status: 201, json: task });
  });
  await page.route(
    `**/v1/conversations/${task.conversationId}/messages`,
    (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      seen.messages.push({
        key: route.request().headers()["idempotency-key"],
        body: route.request().postDataJSON(),
      });
      if (options.messageReply) {
        return options.messageReply(route, seen.messages.length);
      }
      const sent = route.request().postDataJSON() as {
        body: string;
        clientMessageId: string;
        intent: string;
      };
      return route.fulfill({
        status: 201,
        json: {
          id: "00000000-0000-4000-8000-0000000001c1",
          conversationId: task.conversationId,
          authorId: principalId,
          agentSessionId: null,
          messageType: "user",
          body: sent.body,
          clientMessageId: sent.clientMessageId,
          replyToId: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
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
  await page.route(`**/v1/tasks/${taskId}/runs`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const headers = route.request().headers();
    seen.runs.push({
      key: headers["idempotency-key"],
      body: route.request().postDataJSON(),
      taskId,
    });
    if (options.runReply) return options.runReply(route, seen.runs.length);
    return route.fulfill({ status: 201, json: run });
  });
  await page.route(`**/v1/tasks/${taskId}`, (route) =>
    route.fulfill({
      json: seen.runs.length > 0 && !options.taskAfterRun
        ? { ...task, status: "queued", currentRunId: runId }
        : options.taskAfterRun?.() ?? task,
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

async function expectOnlySourceTabs(page: Page) {
  await expect(page.getByRole("radio", { name: "Describe it" }))
    .toHaveCount(1);
  await expect(page.getByRole("radio", { name: "Start from an issue" }))
    .toHaveCount(1);
  await expect(
    page.getByRole("radio", { name: /^(?!Describe it$|Start from an issue$)/ }),
  ).toHaveCount(0);
}

const form = (page: Page) => page.getByRole("form", { name: "New task" });
const field = {
  repository: (page: Page) =>
    page.getByRole("combobox", { name: /^Repository/ }),
  description: (page: Page) =>
    page.getByRole("textbox", {
      name:
        /^(What should the agent do\?|What to write|What to change|What the video is about)$/,
    }),
  budget: (page: Page) =>
    page.getByRole("textbox", { name: /^Budget limit \(USD\)/ }),
  preset: (page: Page) => page.getByRole("combobox", { name: /^Workflow/ }),
  start: (page: Page) =>
    page.getByRole("button", { name: "Start task", exact: true }),
  create: (page: Page) =>
    page.getByRole("button", { name: "Save task", exact: true }),
  retry: (page: Page) =>
    page.getByRole("button", { name: "Retry submission", exact: true }),
  discard: (page: Page) =>
    page.getByRole("button", { name: "Discard draft", exact: true }),
};

const startBlocked = (page: Page) =>
  form(page).locator("[data-ui-region='start-blocked']");

const setupNotice = (page: Page) =>
  form(page).locator("[data-ui-region='setup']");

const moreOptions = (page: Page) =>
  form(page).locator("[data-ui-component='disclosure']");

async function openMore(page: Page) {
  await expect(moreOptions(page)).toBeVisible();
  if (await moreOptions(page).getAttribute("data-state") !== "open") {
    await moreOptions(page).locator("summary").click();
  }
}

async function choose(
  page: Page,
  workflow: Parameters<Locator["selectOption"]>[0],
) {
  await openMore(page);
  await field.preset(page).selectOption(workflow);
}

const prompt = (title: string, rest: string) => `${title}\n\n${rest}`;

const planFirst = (page: Page) =>
  form(page).getByRole("switch", { name: "Ask for a plan first" });

async function fill(page: Page) {
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "fixed-coding");
  await field.description(page).fill(prompt(task.title, task.description));
}

test.beforeEach(async ({ page }) => {
  await mockAuthenticatedSession(page);
});

test(
  "New task opens the composer as one full page",
  async ({ page }, testInfo) => {
    await mockComposer(page);
    await page.goto("/tasks");
    await (testInfo.project.name === "mobile"
      ? page.locator('[data-slot="bottom-nav"]').getByRole("link", {
        name: "New task",
      })
      : page.locator('[data-slot="shell-sidebar"]').getByRole("button", {
        name: "New task",
      })).click();
    await expect(page).toHaveURL(/\/tasks\/new$/);
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "What should the agent do?",
      }),
    ).toBeVisible();
    await expect(page.getByRole("complementary", { name: "New task" }))
      .toHaveCount(0);
    await expect(field.repository(page)).toHaveValue(repositoryId);
    await expect(field.preset(page)).toBeHidden();
    await expectOnlySourceTabs(page);
    await expect(field.start(page)).toBeDisabled();
    await field.description(page).fill(task.title);
    await expect(field.start(page)).toBeEnabled();
    await openMore(page);
    await expect(field.budget(page)).toHaveValue("5.00");
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  },
);

test("starting from an issue fills the text, picks its repository and links the issue", async ({ page }) => {
  const seen = await mockComposer(page);
  const issue = ticket({
    number: 88,
    title: "Dates show in UTC",
    body: "Show them in the reader's time zone.",
  });
  issue.snapshot.container.displayName = "example/web";
  await page.route("**/v1/external-tickets?*", (route) => {
    expect(new URL(route.request().url()).searchParams.get("state")).toBe(
      "open",
    );
    return route.fulfill({ json: { items: [issue], nextCursor: null } });
  });
  await page.goto("/tasks/new");
  await form(page).getByText("Start from an issue", { exact: true }).click();
  const search = form(page).getByRole("searchbox", {
    name: "Search open issues",
  });
  await search.fill("nothing like this");
  await expect(form(page).getByText("No open issue matches your search."))
    .toBeVisible();
  await search.fill("utc");
  await form(page).getByRole("button", { name: /^Use this issue: #88/ })
    .click();
  await expect(field.description(page)).toHaveText(
    "Show them in the reader's time zone.",
  );
  await expect(field.repository(page)).toHaveValue(repositoryId);
  await expect(page.locator("[data-ui-region='linked-issue']")).toContainText(
    "#88 Dates show in UTC",
  );
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks).toHaveLength(1);
  expect((seen.tasks[0].body as { references: unknown }).references).toEqual([
    { type: "github.issue", key: "example/web#88" },
  ]);
});

test("a linked issue can be removed before the task starts", async ({ page }) => {
  const seen = await mockComposer(page);
  const issue = ticket({ number: 91, title: "Export notes" });
  issue.snapshot.container.displayName = "example/web";
  await page.route(
    "**/v1/external-tickets?*",
    (route) => route.fulfill({ json: { items: [issue], nextCursor: null } }),
  );
  await page.goto("/tasks/new");
  await form(page).getByText("Start from an issue", { exact: true }).click();
  await form(page).getByRole("button", { name: /^Use this issue: #91/ })
    .click();
  await form(page).getByRole("button", { name: "Unlink the issue" }).click();
  await expect(page.locator("[data-ui-region='linked-issue']")).toHaveCount(0);
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).not.toHaveProperty("references");
});

test("the issue list loads the next page on request", async ({ page }) => {
  await mockComposer(page);
  const first = ticket({ number: 10, title: "First page issue" });
  const second = ticket({ number: 11, title: "Second page issue" });
  first.snapshot.container.displayName = "example/web";
  second.snapshot.container.displayName = "example/web";
  await page.route("**/v1/external-tickets?*", (route) => {
    const next = new URL(route.request().url()).searchParams.has("cursor");
    return route.fulfill({
      json: next
        ? { items: [second], nextCursor: null }
        : { items: [first], nextCursor: "page-2" },
    });
  });
  await page.goto("/tasks/new");
  await form(page).getByText("Start from an issue", { exact: true }).click();
  await expect(form(page).getByText("First page issue")).toBeVisible();
  await expect(form(page).getByText("Second page issue")).toHaveCount(0);
  await form(page).getByRole("button", { name: "Show more issues" }).click();
  await expect(form(page).getByText("Second page issue")).toBeVisible();
  await expect(form(page).getByRole("button", { name: "Show more issues" }))
    .toHaveCount(0);
});

test("the issue list says when it cannot be read", async ({ page }) => {
  await mockComposer(page);
  await page.route("**/v1/external-tickets?*", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/problem+json",
      json: problem(500, "INTERNAL"),
    }));
  await page.goto("/tasks/new");
  await form(page).getByText("Start from an issue", { exact: true }).click();
  await expect(
    form(page).getByRole("alert").filter({
      hasText: "Can't load the open issues. Try again in a moment.",
    }),
  ).toBeVisible();
});

test(
  "a failed repositories load shows one page heading with the error",
  async ({ page }) => {
    await mockComposer(page);
    await page.route(
      "**/v1/repositories?*",
      (route) =>
        route.fulfill({
          status: 500,
          contentType: "application/problem+json",
          json: problem(500, "INTERNAL"),
        }),
    );
    await page.goto("/tasks/new");
    const error = "Tasks could not be loaded. Try again.";
    await expect(page.getByRole("heading", { level: 1, name: error }))
      .toBeVisible();
    await expect(page.locator("main h1")).toHaveCount(1);
    await expectScene(
      loadFailed(page),
      "server-error",
    );
    await expect(page.getByRole("button", { name: "Try again", exact: true }))
      .toBeVisible();
  },
);

test(
  "opening New task on desktop puts focus in Title; the phone page does not",
  async ({ page }, testInfo) => {
    await mockComposer(page);
    await page.goto("/tasks/new");
    await expect(form(page)).toBeVisible();
    if (testInfo.project.name === "mobile") {
      await expect(field.description(page)).not.toBeFocused();
    } else {
      await expect(field.description(page)).toBeFocused();
    }
    await still(page, "new-task-title-focused");
  },
);

test("still: the New task panel", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  await mockComposer(page);
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await field.description(page).fill("Add repository onboarding");
  await expect(form(page)).toBeVisible();
  await still(page, "new-task-panel");
});

test("the description shows a focus ring when it takes keyboard focus", async ({ page }) => {
  await mockComposer(page);
  await page.goto("/tasks/new");
  await field.description(page).focus();
  await expect(field.description(page)).toBeFocused();
  const ring = await field.description(page).evaluate((element) =>
    getComputedStyle(element).boxShadow
  );
  expect(ring).not.toBe("none");
});

test("on a phone the setup links sit in their line with no gap above", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockComposer(page, {
    availability: {
      status: "setup_required",
      reasons: Object.keys(REASON_COPY),
      minimumBudgetLimitUsd: "6",
    },
  });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "fixed-coding");
  await field.description(page).fill("Needs setup");
  await expect(setupNotice(page)).toBeVisible();
  const links = setupNotice(page).getByRole("link");
  await expect(links.first()).toBeVisible();
  for (const link of await links.all()) {
    const box = await link.boundingBox();
    expect(box?.height ?? 0).toBeLessThan(30);
  }
});

test("a setup-required preset names every missing requirement and Start task waits with the reason", async ({ page }) => {
  const seen = await mockComposer(page, {
    availability: {
      status: "setup_required",
      reasons: Object.keys(REASON_COPY),
      // The default budget (5.00) is below this, so the server reason stands.
      minimumBudgetLimitUsd: "6",
    },
  });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "fixed-coding");
  await field.description(page).fill("Needs setup");
  await expect(setupNotice(page)).toBeVisible();
  await expect(setupNotice(page).getByRole("list")).toHaveCount(1);
  await expect(setupNotice(page).getByRole("listitem")).toHaveCount(
    Object.keys(REASON_COPY).length,
  );
  await expect(
    setupNotice(page).getByText(
      "You can still save the task: under More options, choose “Don't start yet”.",
    ),
  ).toBeVisible();
  const list = setupNotice(page).getByRole("listitem");
  await expect(list).toHaveCount(Object.keys(REASON_COPY).length);
  for (const [reason, copy] of Object.entries(REASON_COPY)) {
    // The budget reason also names the smallest budget that works ($6.00).
    const text = reason === "budget_below_reservation"
      ? `${copy} The smallest budget that works is $6.00.`
      : copy;
    await expect(form(page).getByText(text, { exact: true })).toBeVisible();
  }
  await expect(field.start(page)).toBeDisabled();
  await expect(field.start(page)).toHaveAccessibleDescription(
    /^Can't start yet\. The reason is below\. This workflow cannot start here yet/,
  );
  await expect(startBlocked(page)).toHaveText(
    "Can't start yet. The reason is below.",
  );
  expect(seen.tasks).toHaveLength(0);
  expect(seen.runs).toHaveLength(0);
  // The rule it names is a link to the page where it is changed.
  await expect(form(page).getByRole("link", { name: "Repository rules" }))
    .toHaveAttribute("href", "/settings/organization/repository-rules");
  const projects = form(page).getByRole("link", {
    name: "Repositories",
    exact: true,
  });
  await expect(projects).toHaveCount(3);
  for (const link of await projects.all()) {
    await expect(link).toHaveAttribute("href", "/projects");
  }
  await still(page, "composer-setup", form(page));
});

test("still: the composer pressed with one requirement missing", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  await mockComposer(page, {
    availability: {
      status: "setup_required",
      reasons: ["coding_agent_unbound"],
    },
  });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "fixed-coding");
  await field.description(page).fill("Needs a coding agent");
  await expect(setupNotice(page).getByRole("listitem")).toHaveCount(0);
  await expect(
    form(page).getByText(REASON_COPY.coding_agent_unbound, { exact: true }),
  ).toBeVisible();
  await expect(field.start(page)).toBeDisabled();
  await expect(startBlocked(page)).toBeVisible();
  await still(page, "composer-not-ready-pressed");
});

test("a budget below the reservation names the smallest one that works and sends nothing", async ({ page }) => {
  const seen = await mockComposer(page, {
    availability: {
      status: "ready",
      reasons: [],
      minimumBudgetLimitUsd: "1.5",
    },
  });
  await page.goto("/tasks/new");
  await fill(page);
  await expect(field.start(page)).toBeEnabled();
  await field.budget(page).fill("0.5");
  await expect(field.start(page)).toBeDisabled();
  await expect(form(page)).toHaveAttribute(
    "data-reasons",
    /budget_below_reservation/,
  );
  await expect(
    form(page).getByText(
      `${REASON_COPY.budget_below_reservation} The smallest budget that works is $1.50.`,
      { exact: true },
    ),
  ).toBeVisible();
  await expect(startBlocked(page)).toBeVisible();
  expect(seen.tasks).toHaveLength(0);
  expect(seen.runs).toHaveLength(0);
  await field.budget(page).fill("2");
  await expect(form(page)).not.toHaveAttribute(
    "data-reasons",
    /budget_below_reservation/,
  );
  await expect(
    setupNotice(page),
  ).toHaveCount(0);
  await field.budget(page).fill("1.5");
  await expect(form(page)).not.toHaveAttribute(
    "data-reasons",
    /budget_below_reservation/,
  );
  await expect(field.start(page)).toBeEnabled();
});

test("the default-budget server reason clears when the user raises the budget", async ({ page }) => {
  const seen = await mockComposer(page, {
    availability: {
      status: "setup_required",
      reasons: ["budget_below_reservation"],
      minimumBudgetLimitUsd: "6",
    },
  });
  await page.goto("/tasks/new");
  await fill(page);
  await expect(form(page)).toHaveAttribute(
    "data-reasons",
    /budget_below_reservation/,
  );
  await expect(field.start(page)).toBeDisabled();
  await expect(startBlocked(page)).toBeVisible();
  expect(seen.tasks).toHaveLength(0);
  expect(seen.runs).toHaveLength(0);
  await field.budget(page).fill("6");
  await expect(form(page)).not.toHaveAttribute(
    "data-reasons",
    /budget_below_reservation/,
  );
  await expect(
    setupNotice(page),
  ).toHaveCount(0);
  await expect(field.start(page)).toBeEnabled();
});

test("a long first line is cut to a short title and the whole request is sent", async ({ page }) => {
  const seen = await mockComposer(page);
  await page.goto("/tasks/new");
  await fill(page);
  const words = "word ".repeat(120).trim();
  await field.description(page).fill(words);
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toMatchObject({
    title: "word ".repeat(16).trim(),
    description: words,
  });
});

test("Enter starts the task and Shift+Enter adds a new line (#1423)", async ({ page }) => {
  const seen = await mockComposer(page);
  await page.goto("/tasks/new");
  await fill(page);
  await field.description(page).fill("");
  await field.description(page).click();
  await page.keyboard.type("Fix the login page");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Keep the old URL working");
  expect(seen.tasks).toHaveLength(0);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks).toHaveLength(1);
  expect(seen.tasks[0].body).toMatchObject({
    title: "Fix the login page",
    description: "Fix the login page\nKeep the old URL working",
  });
});

test("the chips under the box set the title and type, and Workflow opens its picker (#1423)", async ({ page }) => {
  const seen = await mockComposer(page);
  await page.goto("/tasks/new");
  await fill(page);
  await field.description(page).fill("Fix the login page\nKeep the old URL");
  const details = page.getByRole("group", { name: "Task details" });
  await expect(
    details.getByRole("button", {
      name: "Title: Fix the login page",
      exact: true,
    }),
  ).toBeVisible();
  await details.getByRole("button", {
    name: "Title: Fix the login page",
    exact: true,
  }).click();
  await page.getByRole("textbox", { name: "Title", exact: true }).fill(
    "Login page fix",
  );
  await page.keyboard.press("Escape");
  for (
    const size of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]
  ) {
    await page.setViewportSize(size);
    await expect(
      details.getByRole("button", {
        name: "Title: Login page fix",
        exact: true,
      }),
    ).toBeVisible();
  }
  await details.getByRole("button", { name: "Type: Feature", exact: true })
    .click();
  await page.getByRole("menuitemradio", { name: "Bug" }).click();
  await expect(details.getByRole("button", { name: "Type: Bug", exact: true }))
    .toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await still(page, "new-task-detail-chips-phone");
  await details.getByRole("button", {
    name: "Workflow: None: one agent does the whole task",
    exact: true,
  }).click();
  await expect(field.preset(page)).toBeFocused();
  await field.start(page).click();
  await expect.poll(() => seen.tasks.length).toBe(1);
  expect(seen.tasks[0].body).toMatchObject({
    title: "Login page fix",
    taskType: "bug",
  });
});

test("a description over 20000 characters shows a field error with the count and sends nothing", async ({ page }) => {
  const seen = await mockComposer(page);
  await page.goto("/tasks/new");
  await fill(page);
  await field.description(page).fill("d".repeat(20_001));
  await field.start(page).click();
  await expect(
    form(page).getByText(
      "Use 20,000 characters or fewer. This has 20,001.",
    ),
  ).toBeVisible();
  await expect(field.description(page)).toBeFocused();
  await expect(field.description(page)).toHaveAttribute("aria-invalid", "true");
  expect(seen.tasks).toHaveLength(0);
  expect(seen.runs).toHaveLength(0);
  await still(page, "task-description-too-long");
  await field.description(page).fill(task.description);
  await expect(form(page).getByText(/Use 20,000 characters or fewer/))
    .toHaveCount(0);
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks).toHaveLength(1);
});

test("the description counts its characters from 18,000", async ({ page }) => {
  await mockComposer(page);
  await page.goto("/tasks/new");
  await field.description(page).fill("d".repeat(17_999));
  await expect(form(page).getByText(/ characters$/)).toHaveCount(0);
  await field.description(page).fill("d".repeat(18_000));
  await expect(form(page).getByText("18,000 of 20,000 characters"))
    .toBeVisible();
  await still(page, "task-description-counter");
});

test("submit sends one task then one preset run on one scoped intent and opens the task", async ({ page }) => {
  const seen = await mockComposer(page);
  await page.goto("/tasks/new");
  await fill(page);
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  await expect(page.getByRole("status", { name: "Run updates" })).toHaveText(
    "Current run: Queued",
  );
  expect(seen.tasks).toHaveLength(1);
  expect(seen.runs).toHaveLength(1);
  const intent = seen.tasks[0].key!.replace(/:task$/, "");
  expect(intent).toMatch(/^[0-9a-f-]{36}$/);
  expect(seen.tasks[0].key).toBe(`${intent}:task`);
  expect(seen.runs[0].key).toBe(`${intent}:run`);
  expect(seen.tasks[0].body).toEqual({
    applicationId,
    repositoryId,
    repositoryProfileId: profileId,
    taskType: "feature",
    title: task.title,
    description: prompt(task.title, task.description),
  });
  expect(seen.runs[0].body).toEqual({
    presetId: "fixed-coding",
    repositoryProfileId: profileId,
    executionMode: "repository",
    budgetLimitUsd: "5.00",
  });
  // The definitive outcome ends the intent.
  expect(await page.evaluate((key) => sessionStorage.getItem(key), intentKey))
    .toBeNull();
});

test("with spend limits off the composer asks for no budget", async ({ page }) => {
  const seen = await mockComposer(page, { spendLimits: false });
  await page.goto("/tasks/new");
  await fill(page);
  await expect(field.start(page)).toBeVisible();
  await expect(field.budget(page)).toHaveCount(0);
  await expect(form(page)).not.toContainText("stops at this limit");
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.runs[0].body).toEqual({
    presetId: "fixed-coding",
    repositoryProfileId: profileId,
    executionMode: "repository",
  });
});

test("with spend limits unread the composer asks for a budget, in case they are on", async ({ page }) => {
  const seen = await mockComposer(page, { spendLimits: "unread" });
  await page.goto("/tasks/new");
  await fill(page);
  await expect(field.budget(page)).toHaveCount(1);
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.runs[0].body).toEqual({
    presetId: "fixed-coding",
    repositoryProfileId: profileId,
    executionMode: "repository",
    budgetLimitUsd: "5.00",
  });
});

test("the agent and the machine chosen on the form are sent with the run", async ({ page }) => {
  const seen = await mockComposer(page);
  const writer = "00000000-0000-4000-8000-000000000411";
  const lazy = "00000000-0000-4000-8000-000000000412";
  const claudeWriter = "00000000-0000-4000-8000-000000000414";
  const idle = "00000000-0000-4000-8000-0000000000c9";
  await page.route("**/v1/agent-defaults/options*", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            agentId: writer,
            name: "Codex",
            state: "ready",
            answersChat: false,
          },
          {
            agentId: claudeWriter,
            name: "Writer",
            state: "ready",
            model: "claude-sonnet-4-5",
            answersChat: true,
          },
          {
            agentId: lazy,
            name: "Claude",
            state: "turned_off",
            answersChat: false,
          },
        ],
        nextCursor: null,
      },
    }));
  await page.route("**/v1/workers?*", (route) =>
    route.fulfill({
      json: {
        items: [
          worker(),
          {
            ...worker("offline"),
            id: idle,
            name: "spare-mac",
            connectivity: "offline",
            lastHeartbeatAt: "2025-12-24T09:30:00.000Z",
          },
        ],
        nextCursor: null,
      },
    }));
  const bindingReads: string[] = [];
  await page.route(
    `**/v1/workers/${worker().id}/provider-bindings*`,
    (route) => {
      bindingReads.push(route.request().url());
      return route.fulfill({
        json: {
          items: [{
            id: "00000000-0000-4000-8000-000000000413",
            workerHostId: worker().id,
            componentKey: "claude-code",
            provider: "anthropic",
            billingRoute: "subscription",
            paymentMethodSupported: true,
            enabled: true,
            authMode: "host_native",
            credentialLocation: "harness_host",
            modelProviderAccountId: null,
            authGeneration: 1,
            lastCheckedAt: "2025-12-24T09:30:00.000Z",
            safeProblem: null,
          }],
          nextCursor: null,
        },
      });
    },
  );
  await page.goto("/tasks/new");
  await fill(page);
  const agent = page.getByRole("combobox", { name: "Model", exact: true });
  await expect(agent).toHaveValue("");
  await expect(agent.getByRole("option", { name: "Default model" }))
    .toBeAttached();
  await expect(agent.getByRole("option", { name: "Claude (turned off)" }))
    .toBeDisabled();
  const machine = page.getByRole("combobox", { name: "Machine" });
  await expect(machine).toBeVisible();
  await expect(page.locator("[data-slot='more-summary']")).toHaveText(
    "Plan first, workflow",
  );
  await expect(machine).toHaveValue("");
  await page.mouse.move(5, 5);
  await still(page, "task-composer-agent-and-machine-default");
  expect(bindingReads).toEqual([]);
  await agent.selectOption(writer);
  await machine.focus();
  await expect.poll(() => bindingReads.length).toBe(1);
  await expect(machine.getByRole("option", { name: "Any free machine" }))
    .toBeAttached();
  await expect(
    machine.getByRole("option", { name: /^spare-mac \(offline since/ }),
  )
    .toBeDisabled();
  await expect(
    machine.getByRole("option", {
      name: "touch-target-host (no Codex sign-in)",
    }),
  ).toBeDisabled();
  const machineList = page.locator(
    'select:has(option:text-is("Any free machine"))',
  );
  await machineList.evaluate(
    (select: HTMLSelectElement, style) => {
      select.size = select.options.length;
      for (const [property, value] of style) {
        select.style.setProperty(property, value, "important");
      }
    },
    LISTED_SELECT_STYLE,
  );
  await page.mouse.move(5, 5);
  await still(page, "task-composer-machine-menu", form(page));
  await machineList.evaluate((select: HTMLSelectElement) => {
    select.size = 0;
    select.removeAttribute("style");
  });
  await agent.selectOption(claudeWriter);
  await machine.selectOption({
    label: "touch-target-host · Claude Code signed in",
  });
  await expect(
    form(page).getByText(/^Starts on touch-target-host\./),
  ).toBeVisible();
  await page.mouse.move(5, 5);
  await still(page, "task-composer-agent-and-machine");
  await field.start(page).click();
  await expect.poll(() => seen.runs.length).toBe(1);
  expect(seen.runs[0].body).toEqual({
    presetId: "fixed-coding",
    repositoryProfileId: profileId,
    executionMode: "repository",
    budgetLimitUsd: "5.00",
    agentId: claudeWriter,
    workerHostId: worker().id,
  });
});

test("an unknown outcome locks the form; Retry replays identical keys and bodies", async ({ page }) => {
  const seen = await mockComposer(page, {
    runReply: (route, attempt) =>
      attempt === 1
        ? route.abort("failed")
        : route.fulfill({ status: 201, json: run }),
  });
  await page.goto("/tasks/new");
  await fill(page);
  await field.start(page).click();
  const notice = form(page).getByRole("status");
  await expect(notice).toContainText(
    "The server did not confirm the submission.",
  );
  await expect(field.start(page)).toHaveCount(0);
  await expect(field.description(page)).toHaveAttribute(
    "aria-readonly",
    "true",
  );
  await expect(field.description(page)).toHaveAttribute(
    "aria-readonly",
    "true",
  );
  await expect(field.budget(page)).toHaveAttribute("readonly", "");
  await expect(field.repository(page)).toBeDisabled();
  await expect(field.retry(page)).toBeVisible();
  await expect(field.discard(page)).toBeVisible();
  expect(seen.tasks).toHaveLength(1);
  expect(seen.runs).toHaveLength(1);
  await field.retry(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks).toHaveLength(2);
  expect(seen.runs).toHaveLength(2);
  expect(seen.tasks[1]).toEqual(seen.tasks[0]);
  expect(seen.runs[1]).toEqual(seen.runs[0]);
  expect(seen.runs[0].key).toBe(seen.tasks[0].key!.replace(/:task$/, ":run"));
});

test("a reload during an unknown outcome restores the frozen draft and its intent", async ({ page }) => {
  const seen = await mockComposer(page, {
    runReply: (route, attempt) =>
      attempt === 1
        ? route.abort("failed")
        : route.fulfill({ status: 201, json: run }),
  });
  await page.goto("/tasks/new");
  await fill(page);
  await field.start(page).click();
  await expect(field.retry(page)).toBeVisible();
  const stored = await page.evaluate(
    (key) => sessionStorage.getItem(key),
    intentKey,
  );
  expect(stored).not.toBeNull();
  await page.reload();
  await expect(field.retry(page)).toBeVisible();
  await expect(field.description(page)).toHaveText(
    prompt(task.title, task.description),
  );
  await expect(field.description(page)).toHaveAttribute(
    "aria-readonly",
    "true",
  );
  await field.retry(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[1]).toEqual(seen.tasks[0]);
  expect(seen.runs[1]).toEqual(seen.runs[0]);
});

test("what was typed stays when the window crosses the phone width and back", async ({ page }) => {
  await mockComposer(page, { presets: [preset(), writtenContent()] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "content-factory");
  await brief(page).fill("Release notes for administrators, one page.");
  await field.budget(page).fill("7.50");
  for (
    const size of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]
  ) {
    await page.setViewportSize(size);
    await expect(field.preset(page)).toHaveValue("content-factory");
    await expect(brief(page)).toHaveText(
      "Release notes for administrators, one page.",
    );
    await expect(field.budget(page)).toHaveValue("7.50");
  }
});

test("the chosen agent stays when the window crosses the phone width and back", async ({ page }) => {
  const writer = "00000000-0000-4000-8000-000000000411";
  await mockComposer(page);
  await page.route("**/v1/agent-defaults/options*", (route) =>
    route.fulfill({
      json: {
        items: [{
          agentId: writer,
          name: "Codex",
          state: "ready",
          answersChat: false,
        }],
        nextCursor: null,
      },
    }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/tasks/new");
  await fill(page);
  await page.getByRole("combobox", { name: "Model", exact: true })
    .selectOption(writer);
  for (
    const size of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]
  ) {
    await page.setViewportSize(size);
    await expect(page.getByRole("combobox", { name: "Model", exact: true }))
      .toHaveValue(writer);
  }
});

test("a composer left for the task list opens empty again", async ({ page }) => {
  await mockComposer(page);
  await page.goto("/tasks");
  await page.getByRole("link", { name: "New task", exact: true })
    .or(page.getByRole("button", { name: "New task", exact: true }))
    .first().click();
  await fill(page);
  await page.goBack();
  await expect(page).toHaveURL(/\/tasks$/);
  await page.goForward();
  await expect(field.description(page)).toHaveText("");
});

test("Discard drops the draft and the stored intent", async ({ page }) => {
  await mockComposer(page, {
    runReply: (route) => route.abort("failed"),
  });
  await page.goto("/tasks/new");
  await fill(page);
  await field.start(page).click();
  await field.discard(page).click();
  await expect(page).toHaveURL(/\/tasks$/);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), intentKey))
    .toBeNull();
});

test("a refused task shows the definitive copy and keeps no stale intent", async ({ page }) => {
  let status = 409;
  await mockComposer(page, {
    taskReply: (route) =>
      route.fulfill({
        status,
        contentType: "application/problem+json",
        json: status === 403
          ? problem(403, "AUTH_FORBIDDEN")
          : problem(409, "STATE_CONFLICT"),
      }),
  });
  await page.goto("/tasks/new");
  await fill(page);
  await field.start(page).click();
  await expect(form(page).getByRole("status")).toContainText(
    "This draft conflicts with a task that already exists.",
  );
  await expect(field.retry(page)).toHaveCount(0);
  await expect(field.discard(page)).toBeVisible();
  expect(await page.evaluate((key) => sessionStorage.getItem(key), intentKey))
    .toBeNull();
  await field.discard(page).click();
  await expect(page).toHaveURL(/\/tasks$/);

  status = 403;
  await page.goto("/tasks/new");
  await fill(page);
  await field.start(page).click();
  await expect(form(page).getByRole("status")).toContainText(
    "You are not allowed to start tasks in this repository.",
  );
  await expect(field.retry(page)).toHaveCount(0);
  await expect(field.start(page)).toBeDisabled();
  await expect(field.start(page)).toHaveAccessibleDescription(
    "You are not allowed to start tasks in this repository.",
  );
  await expect(field.discard(page)).toBeVisible();
  await field.discard(page).click();
  await expect(page).toHaveURL(/\/tasks$/);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), intentKey))
    .toBeNull();
});

test("a task refused because the default branch changed names the cause, keeps the draft and links to the settings", async ({ page }) => {
  let refused = 0;
  await mockComposer(page, {
    taskReply: (route) => {
      refused += 1;
      return route.fulfill({
        status: 409,
        contentType: "application/problem+json",
        json: {
          ...problem(409, "STATE_CONFLICT"),
          reason: "default_branch_changed",
        },
      });
    },
  });
  await page.goto("/tasks/new");
  await fill(page);
  await field.start(page).click();
  const notice = page.getByTestId("default-branch-changed");
  await expect(notice).toContainText(
    "The default branch of example/web changed. Save its Working settings again, then create the task. Your draft is kept.",
  );
  await expect(page.getByText("This draft conflicts")).toHaveCount(0);
  await expect(field.retry(page)).toHaveCount(0);
  await expect(notice).toBeFocused();
  await expect(notice).toBeInViewport();
  await expect(field.description(page)).toHaveText(
    prompt(task.title, task.description),
    { useInnerText: true },
  );
  await expect(field.start(page)).toBeEnabled();
  expect(refused).toBe(1);
  await notice.getByRole("link", { name: "Open Working settings" }).click();
  await expect(page).toHaveURL(
    new RegExp(`/projects/repositories/${repositoryId}\\?settings=true`),
  );
});

test("a run refused with STATE_CONFLICT leaves a draft that shows the same setup copy", async ({ page }) => {
  let refused = false;
  const seen = await mockComposer(page, {
    availability: { status: "ready", reasons: [] },
    runReply: (route) => {
      refused = true;
      return route.fulfill({
        status: 409,
        contentType: "application/problem+json",
        json: problem(409, "STATE_CONFLICT"),
      });
    },
    taskAfterRun: () => task,
  });
  // The server's availability reads setup_required once the refusal happened.
  await page.route("**/v1/workflow-presets*", (route) =>
    route.fulfill({
      json: {
        items: [
          preset(
            refused
              ? {
                status: "setup_required",
                reasons: ["coding_agent_unbound"],
              }
              : { status: "ready", reasons: [] },
          ),
        ],
        nextCursor: null,
      },
    }));
  await page.goto("/tasks/new");
  await fill(page);
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.runs).toHaveLength(1);
  const start = page.getByText("Start a run", { exact: true });
  await expect(start).toBeVisible();
  await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Fixed coding",
  });
  await expect(page.getByText(REASON_COPY.coding_agent_unbound)).toBeVisible();
  await expect(page.getByRole("button", { name: "Start agent", exact: true }))
    .toBeEnabled();
  // Nothing was duplicated: the task exists once, as a draft.
  expect(seen.tasks).toHaveLength(1);
});

test("a refused run keeps its problem notice on the draft detail across reload", async ({ page }) => {
  await mockComposer(page, {
    runReply: (route) =>
      route.fulfill({
        status: 409,
        contentType: "application/problem+json",
        json: {
          ...problem(409, "STATE_CONFLICT"),
          title: "Workflow is disabled.",
        },
      }),
    taskAfterRun: () => task,
  });
  await page.goto("/tasks/new");
  await fill(page);
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  const detail = page.locator('[data-ui-region="start-run"]');
  await expect(detail.getByRole("status")).toContainText(
    "Workflow is disabled.",
  );
  await expect(detail.getByRole("status")).toContainText(
    "The server did not admit the run.",
  );
  await page.reload();
  await expect(detail.getByRole("status")).toContainText(
    "Workflow is disabled.",
  );
});

test("Start run on a draft task uses its own scoped intent and replays it after an unknown outcome", async ({ page }) => {
  const seen = await mockComposer(page, {
    runReply: (route, attempt) =>
      attempt === 1
        ? route.abort("failed")
        : route.fulfill({ status: 201, json: run }),
    taskAfterRun: undefined,
  });
  await page.goto(`/tasks/${taskId}`);
  await expect(page.getByText("Start a run", { exact: true })).toBeVisible();
  await expect(
    page.getByText(
      "The agent starts with the coding workflow. Pick another one first if you want.",
    ),
  ).toBeVisible();
  const startRun = page.getByRole("button", {
    name: "Start agent",
    exact: true,
  });
  await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Fixed coding",
  });
  await expect(startRun).toBeEnabled();
  await startRun.click();
  await expect(page.getByText("The server did not confirm the run."))
    .toBeVisible();
  const retry = page.getByRole("button", { name: "Retry run", exact: true });
  await expect(retry).toBeVisible();
  const stored = await page.evaluate(
    () =>
      Object.keys(sessionStorage).filter((key) =>
        key.startsWith("bakery.taskStartRun.intent:")
      ),
  );
  expect(stored).toEqual([
    `bakery.taskStartRun.intent:${organizationId}:${principalId}:${taskId}`,
  ]);
  await retry.click();
  await expect(page.getByRole("status", { name: "Run updates" })).toHaveText(
    "Current run: Queued",
  );
  expect(seen.runs).toHaveLength(2);
  expect(seen.runs[1]).toEqual(seen.runs[0]);
  expect(seen.runs[0].key).toMatch(/^[0-9a-f-]{36}:run$/);
  expect(seen.runs[0].body).toEqual({
    presetId: "fixed-coding",
    repositoryProfileId: profileId,
    executionMode: "repository",
    budgetLimitUsd: "5.00",
  });
  expect(seen.tasks).toHaveLength(0);
});

test("offline blocks submit and says nothing is sent; back online restores the form", async ({ page, context }) => {
  const seen = await mockComposer(page);
  await page.goto("/tasks/new");
  await fill(page);
  await expect(field.start(page)).toBeEnabled();
  await context.setOffline(true);
  await expect(form(page).getByRole("status")).toContainText(
    "Offline. Nothing is sent until the connection returns.",
  );
  await expect(field.start(page)).toBeDisabled();
  await context.setOffline(false);
  await expect(form(page).getByText(/^Offline\./)).toHaveCount(0);
  await expect(field.start(page)).toBeEnabled();
  expect(seen.tasks).toHaveLength(0);
});

for (const scheme of ["light", "dark", "system-dark"] as const) {
  test(`composer is accessible in the ${scheme} theme`, async ({ page }) => {
    await mockComposer(page);
    await page.addInitScript((value) => {
      localStorage.setItem(
        "bakery.theme.v1",
        value === "system-dark" ? "system" : value,
      );
    }, scheme);
    // System follows the emulated scheme; light and dark are stored choices.
    await page.emulateMedia({
      colorScheme: scheme === "system-dark" ? "dark" : "light",
    });
    // The server's answer wins over the stored choice, so it asks for the same.
    await mockUserPreferences(page, {
      theme: scheme === "system-dark" ? "system" : scheme,
    });
    await page.goto("/tasks/new");
    await expect(form(page)).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute(
      "data-theme",
      scheme === "light" ? "light" : "dark",
    );
    await fill(page);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
}

for (const locale of ["en-XA", "ar-XB"]) {
  test(`composer reflows at 320px in ${locale} with the right direction`, async ({ page }) => {
    await mockComposer(page, {
      availability: {
        status: "setup_required",
        reasons: ["coding_agent_unbound", "coding_agent_unpriced"],
      },
    });
    await page.addInitScript((value) => {
      Object.defineProperty(navigator, "languages", {
        configurable: true,
        value: [value],
      });
    }, locale);
    // The server's answer wins over the browser, so it asks for the same.
    await mockUserPreferences(page, {
      effectiveLocale: locale,
      direction: locale === "ar-XB" ? "rtl" : "ltr",
    });
    // 320 CSS px is a 1280px window at 400% zoom; it also bounds 200% on a phone.
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto("/tasks/new");
    await expect(page.locator("html")).toHaveAttribute(
      "dir",
      locale === "ar-XB" ? "rtl" : "ltr",
    );
    await expect(page.getByRole("form")).toBeVisible();
    await page.getByRole("combobox").first().selectOption(repositoryId);
    const more = page.locator('[data-ui-component="disclosure"]');
    await more.locator("summary").click();
    await more.getByRole("combobox").selectOption("fixed-coding");
    await expect(page.getByRole("form").getByRole("listitem")).toHaveCount(2);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(
      await page.evaluate(() =>
        document.documentElement.scrollWidth <=
          document.documentElement.clientWidth
      ),
    ).toBe(true);
  });
}

test("keyboard order follows the form", async ({ page }) => {
  await mockComposer(page);
  await page.goto("/tasks/new");
  await fill(page);
  await field.description(page).focus();
  const order: string[] = [];
  const label = () =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      const named = el?.getAttribute("aria-label") ??
        (el?.id
          ? document.querySelector(`label[for="${el.id}"]`)?.textContent
          : null) ??
        el?.textContent ?? el?.tagName;
      return `${el?.tagName.toLowerCase()}:${
        (named ?? "").trim().slice(0, 40)
      }`;
    });
  order.push(await label());
  for (let step = 0; step < 7; step++) {
    await page.keyboard.press("Tab");
    order.push(await label());
  }
  expect(order.map((entry) => entry.split(":")[0])).toEqual([
    "div",
    "button",
    "button",
    "button",
    "button",
    "select",
    "button",
    "summary",
  ]);
  expect(order[1]).toContain("Title: ");
  expect(order[2]).toContain("Type: ");
  expect(order[3]).toContain("Workflow: ");
  expect(order[4]).toContain("browse");
  expect(order[6]).toContain("Start task");
});

// Coarse-pointer floor: 44px. The iPhone project is the coarse pointer.
test(
  "every composer control is at least 44px with a coarse pointer",
  async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name !== "mobile",
      "44px applies to coarse pointers; the fine-pointer lane keeps token sizes",
    );
    await mockComposer(page);
    await page.goto("/tasks/new");
    await fill(page);
    const targets = [
      field.repository(page),
      field.description(page),
      field.budget(page),
      field.start(page),
      moreOptions(page).locator("summary"),
    ];
    for (const control of targets) {
      const box = await control.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.width).toBeGreaterThanOrEqual(44);
    }
  },
);

test(
  "the phone New task tab is touch-sized on the Tasks screen",
  async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name !== "mobile",
      "Coarse pointer project only",
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await mockComposer(page);
    await page.goto("/tasks");
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches))
      .toBe(true);
    const tab = page.locator('[data-slot="bottom-nav"]').getByRole("link", {
      name: "New task",
    });
    const box = await tab.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  },
);

test("reduced motion removes composer transitions", async ({ page }) => {
  await mockComposer(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tasks/new");
  await fill(page);
  const durations = await field.start(page).evaluate((button) => {
    const style = getComputedStyle(button);
    return [style.transitionDuration, style.animationDuration];
  });
  for (const duration of durations.flatMap((value) => value.split(", "))) {
    // The design system collapses motion to 1ms, not 0, so it still ends.
    expect(parseFloat(duration)).toBeLessThanOrEqual(0.001);
  }
});

test("the composer opens with no workflow chosen: one agent does the whole task", async ({ page }) => {
  await mockComposer(page);
  await page.goto("/tasks/new");
  await openMore(page);
  await expect(field.preset(page)).toHaveValue("fixed-coding");
  await expect(field.preset(page).locator("option:checked")).toHaveText(
    "None: one agent does the whole task",
  );
  await expectOnlySourceTabs(page);
  await expect(form(page).getByText(/recommended|default workflow/i))
    .toHaveCount(0);
  await expect(field.budget(page)).toHaveValue("5.00");
  await expect(field.start(page)).toBeDisabled();
  await expect(field.create(page)).toHaveCount(0);
});

test("a task that is only saved starts no run, also after a workflow was chosen first (#429)", async ({ page }) => {
  const seen = await mockComposer(page);
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "fixed-coding");
  await expect(field.budget(page)).toHaveValue("5.00");
  await choose(page, "none");
  await expect(field.budget(page)).toHaveCount(0);
  await field.description(page).fill(prompt(task.title, task.description));
  await field.create(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks).toHaveLength(1);
  expect(seen.runs).toHaveLength(0);
});

test("a budget the person typed stays when they switch workflow (#429)", async ({ page }) => {
  await mockComposer(page);
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "fixed-coding");
  await field.budget(page).fill("7.50");
  await choose(page, "none");
  await choose(page, "fixed-coding");
  await expect(field.budget(page)).toHaveValue("7.50");
});

test("Start agent opens with the coding workflow already chosen", async ({ page }) => {
  const seen = await mockComposer(page, { taskAfterRun: undefined });
  await page.goto(`/tasks/${taskId}`);
  const workflow = page.getByRole("combobox", { name: /^Workflow/ });
  const startRun = page.getByRole("button", {
    name: "Start agent",
    exact: true,
  });
  const hint = page.getByText("Pick a workflow to start a run.");
  await expect(workflow).toHaveValue("fixed-coding");
  await expect(startRun).toBeEnabled();
  await expect(hint).toHaveCount(0);
  expect(seen.runs).toHaveLength(0);
});

const GATES_INPUTS = {
  repositoryId: { type: "uuid", required: true },
  brief: { type: "TaskBrief", required: true },
  gates: { type: "string", enum: ["plan", "none"], required: true },
};
const deliver = (id: string) =>
  presetRead({
    id,
    revision: 1,
    digest: "c".repeat(64),
    nameKey: `workflowPresets.${id}.name`,
    steps: [{ id: "brief", uses: "task.brief" }, {
      id: "plan",
      uses: "rpi.plan",
    }],
    acceptsTarget: false,
    defaultBudgetLimitUsd: "5.00",
    availability: { minimumBudgetLimitUsd: null, status: "ready", reasons: [] },
  }, GATES_INPUTS);
const WITH_DELIVER = [
  preset(),
  deliver("deliver-oneshot"),
  deliver("deliver-lean"),
];
const approval = (page: Page) =>
  page.getByRole("checkbox", { name: "Wait for my approval before building" });

test("the approval box is not drawn with no workflow, nor for a workflow with no approval steps", async ({ page }) => {
  await mockComposer(page, { presets: WITH_DELIVER });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await openMore(page);
  await expect(field.preset(page)).toHaveValue("fixed-coding");
  await expect(approval(page)).toHaveCount(0);
  await choose(page, "none");
  await expect(approval(page)).toHaveCount(0);
  await choose(page, "fixed-coding");
  await expect(field.budget(page)).toBeVisible();
  await expect(approval(page)).toHaveCount(0);
  await still(page, "task-composer-no-approval");
});

test("a Deliver template draws the approval box ticked, between Workflow and Budget, with its help text", async ({ page }) => {
  await mockComposer(page, { presets: WITH_DELIVER });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "deliver-oneshot");
  await expect(approval(page)).toBeChecked();
  await expect(
    form(page).getByText(
      "This workflow has approval steps before it builds. Ticked: the run waits at each one until you approve it. Cleared: it skips them and builds straight away.",
    ),
  ).toBeVisible();
  const at = async (locator: Locator) => (await locator.boundingBox())!.y;
  expect(await at(field.preset(page))).toBeLessThan(await at(approval(page)));
  expect(await at(approval(page))).toBeLessThan(await at(field.budget(page)));
  await page.mouse.move(5, 5);
  await still(page, "task-composer-approval");
});

test("ticked sends gates plan; cleared sends gates none and the choice survives a switch of template", async ({ page }) => {
  const seen = await mockComposer(page, { presets: WITH_DELIVER });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "deliver-oneshot");
  await approval(page).uncheck();
  await choose(page, "deliver-lean");
  await expect(approval(page)).not.toBeChecked();
  await field.description(page).fill(task.title);
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toMatchObject({
    approvalPolicy: { plan: "automatic", gates: "none" },
  });
  expect(seen.runs[0].body).toEqual({
    presetId: "deliver-lean",
    repositoryProfileId: profileId,
    executionMode: "repository",
    budgetLimitUsd: "5.00",
    gates: "none",
  });
});

test("left ticked, a Deliver template run is sent with gates plan", async ({ page }) => {
  const seen = await mockComposer(page, { presets: WITH_DELIVER });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "deliver-oneshot");
  await field.description(page).fill(task.title);
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.runs[0].body).toMatchObject({
    presetId: "deliver-oneshot",
    gates: "plan",
  });
  expect(seen.tasks[0].body).toMatchObject({
    approvalPolicy: { plan: "automatic", gates: "plan" },
  });
});

test("switching from a Deliver template to Fixed coding sends no gates", async ({ page }) => {
  const seen = await mockComposer(page, { presets: WITH_DELIVER });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "deliver-oneshot");
  await approval(page).uncheck();
  await choose(page, "fixed-coding");
  await expect(approval(page)).toHaveCount(0);
  await field.description(page).fill(task.title);
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.runs[0].body).not.toHaveProperty("gates");
  expect(seen.tasks[0].body).not.toHaveProperty("approvalPolicy");
});

test("Plan first and no workflow send no run, so no approval choice", async ({ page }) => {
  const seen = await mockComposer(page, { presets: WITH_DELIVER });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "deliver-oneshot");
  await expect(approval(page)).toBeVisible();
  await planFirst(page).check();
  await expect(approval(page)).toHaveCount(0);
  await field.description(page).fill(task.title);
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.runs).toHaveLength(0);
});

test("Plan first asks the agent for a plan with the brief as the first message", async ({ page }) => {
  const seen = await mockComposer(page, { presets: WITH_DELIVER });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await openMore(page);
  await planFirst(page).check();
  await field.description(page).fill(
    "Add onboarding\n\nWalk a new person through the first run.",
  );
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toMatchObject({
    approvalPolicy: { plan: "human_approval" },
  });
  expect(seen.runs).toHaveLength(0);
  expect(seen.messages).toHaveLength(1);
  const intent = seen.tasks[0].key!.replace(/:task$/, "");
  expect(seen.messages[0].key).toBe(`${intent}:message`);
  expect(seen.messages[0].body).toMatchObject({
    body: "Add onboarding\n\nWalk a new person through the first run.",
    intent: "agent_request",
  });
  expect(await page.evaluate((key) => sessionStorage.getItem(key), intentKey))
    .toBeNull();
});

test("Plan first whose message could not be sent opens the task with the run-start error", async ({ page }) => {
  const seen = await mockComposer(page, {
    presets: WITH_DELIVER,
    messageReply: (route) =>
      route.fulfill({
        status: 409,
        contentType: "application/problem+json",
        json: {
          ...problem(409, "STATE_CONFLICT"),
          title: "The agent is not available.",
        },
      }),
    taskAfterRun: () => task,
  });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await openMore(page);
  await planFirst(page).check();
  await field.description(page).fill(task.title);
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.messages).toHaveLength(1);
  await expect(
    page.locator('[data-ui-region="start-run"]').getByRole("status"),
  ).toContainText("The agent is not available.");
});

const PLAN_WRITER = "00000000-0000-4000-8000-000000000421";

async function mockPlanPickers(page: Page) {
  await page.route("**/v1/agent-defaults/options*", (route) =>
    route.fulfill({
      json: {
        items: [{
          agentId: PLAN_WRITER,
          name: "Writer",
          state: "ready",
          model: "claude-sonnet-4-5",
          answersChat: false,
        }],
        nextCursor: null,
      },
    }));
  await page.route(
    "**/v1/workers?*",
    (route) => route.fulfill({ json: { items: [worker()], nextCursor: null } }),
  );
  await page.route(
    `**/v1/workers/${worker().id}/provider-bindings*`,
    (route) =>
      route.fulfill({
        json: {
          items: [{
            id: "00000000-0000-4000-8000-000000000422",
            workerHostId: worker().id,
            componentKey: "claude-code",
            provider: "anthropic",
            billingRoute: "subscription",
            paymentMethodSupported: true,
            enabled: true,
            authMode: "host_native",
            credentialLocation: "harness_host",
            modelProviderAccountId: null,
            authGeneration: 1,
            lastCheckedAt: "2025-12-24T09:30:00.000Z",
            safeProblem: null,
          }],
          nextCursor: null,
        },
      }),
  );
}

const agentPicker = (page: Page) =>
  form(page).getByRole("combobox", { name: "Model", exact: true });
const machinePicker = (page: Page) =>
  form(page).getByRole("combobox", { name: "Machine" });

test("Workflow, Agent and Machine stay on the form whether Plan first is off or on (#2271)", async ({ page }) => {
  await mockComposer(page, { presets: WITH_DELIVER });
  await mockPlanPickers(page);
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await openMore(page);
  for (const planned of [false, true]) {
    await planFirst(page).setChecked(planned);
    await expect(planFirst(page)).toBeChecked({ checked: planned });
    await expect(field.preset(page)).toBeVisible();
    await expect(field.preset(page)).toBeEnabled();
    await expect(form(page).locator("[data-detail='workflow']"))
      .toBeVisible();
    await expect(agentPicker(page)).toBeVisible();
    await expect(agentPicker(page)).toBeEnabled();
    await expect(machinePicker(page)).toBeVisible();
    await expect(machinePicker(page)).toBeEnabled();
    await page.mouse.move(5, 5);
    await still(
      page,
      planned
        ? "task-composer-plan-first-pickers"
        : "task-composer-pickers-without-plan-first",
    );
  }
});

test("a workflow, agent and machine chosen with Plan first go with the task and no run starts before the plan is approved (#2271)", async ({ page }) => {
  const seen = await mockComposer(page, { presets: WITH_DELIVER });
  await mockPlanPickers(page);
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "deliver-lean");
  await planFirst(page).check();
  await expect(field.preset(page)).toHaveValue("deliver-lean");
  await expect(approval(page)).toHaveCount(0);
  await agentPicker(page).selectOption(PLAN_WRITER);
  await machinePicker(page).selectOption(worker().id);
  await expect(
    form(page).getByText(
      "No code changes until you approve the plan on the task page.",
    ),
  ).toBeVisible();
  await field.description(page).fill(task.title);
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks).toHaveLength(1);
  expect(seen.tasks[0].body).toMatchObject({
    approvalPolicy: {
      plan: "human_approval",
      presetId: "deliver-lean",
      agentId: PLAN_WRITER,
      workerHostId: worker().id,
    },
  });
  expect(seen.runs).toHaveLength(0);
  expect(seen.messages).toHaveLength(1);
  expect(seen.messages[0].body).toMatchObject({ intent: "agent_request" });
});

test("Plan first with no workflow keeps no workflow on the task (#2271)", async ({ page }) => {
  const seen = await mockComposer(page, { presets: WITH_DELIVER });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "none");
  await planFirst(page).check();
  await expect(field.preset(page)).toHaveValue("none");
  await field.description(page).fill(task.title);
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toHaveProperty("approvalPolicy", {
    plan: "human_approval",
  });
  expect(seen.runs).toHaveLength(0);
});

test("an unknown outcome locks the approval box showing what was sent; a reload restores it", async ({ page }) => {
  const seen = await mockComposer(page, {
    presets: WITH_DELIVER,
    runReply: (route, attempt) =>
      attempt === 1
        ? route.abort("failed")
        : route.fulfill({ status: 201, json: run }),
  });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "deliver-oneshot");
  await approval(page).uncheck();
  await field.description(page).fill(task.title);
  await field.start(page).click();
  await expect(field.retry(page)).toBeVisible();
  await expect(approval(page)).toBeDisabled();
  await expect(approval(page)).not.toBeChecked();
  await page.reload();
  await expect(field.retry(page)).toBeVisible();
  await expect(approval(page)).toBeDisabled();
  await expect(approval(page)).not.toBeChecked();
  await field.retry(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.runs[1]).toEqual(seen.runs[0]);
  expect(seen.runs[1].body).toMatchObject({ gates: "none" });
});

const writtenContent = (
  availability: ComposerAvailability = { status: "ready", reasons: [] },
) =>
  presetRead({
    id: "content-factory",
    revision: 1,
    digest: "c".repeat(64),
    nameKey: "workflowPresets.contentFactory.name",
    steps: [{ id: "brief", uses: "task.brief" }, {
      id: "draft",
      uses: "agent.freeform",
    }],
    acceptsTarget: false,
    defaultBudgetLimitUsd: "5.00",
    availability: { minimumBudgetLimitUsd: null, ...availability },
  });
const brief = (page: Page) =>
  page.getByRole("textbox", { name: /^What to write/ });
const startWritten = (route: Route) =>
  route.fulfill({
    status: 201,
    json: {
      ...run,
      repositoryProfileId: null,
      repositoryProfileRevision: null,
      repositoryProfileDigest: null,
    },
  });
const WRITTEN_RUN = {
  presetId: "content-factory",
  executionMode: "cloud_only",
  budgetLimitUsd: "5.00",
};

test("Written content asks only for the brief and starts a task with no repository (#442)", async ({ page }) => {
  const seen = await mockComposer(page, {
    presets: [preset(), writtenContent()],
    runReply: startWritten,
  });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, { label: "Written content" });
  await expect(field.repository(page)).toHaveCount(0);
  await expect(planFirst(page))
    .toHaveCount(0);
  await expect(brief(page)).toHaveAttribute(
    "data-placeholder",
    "Say who it's for, what it should cover and how long it should be.",
  );
  await expect(
    form(page).getByText(
      "You approve the final draft on the task page before it's done.",
    ),
  ).toBeVisible();
  await expect(field.start(page)).toBeDisabled();
  await brief(page).fill("Release notes for administrators, one page.");
  await page.mouse.move(5, 5);
  await still(page, "task-composer-written-content");
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toEqual({
    taskType: "content",
    title: "Release notes for administrators, one page",
    description: "Release notes for administrators, one page.",
  });
  expect(seen.runs[0].body).toEqual(WRITTEN_RUN);
});

const video = () =>
  presetRead({
    id: "video-factory",
    revision: 1,
    digest: "d".repeat(64),
    nameKey: "workflowPresets.videoFactory.name",
    steps: [{ id: "brief", uses: "task.brief" }, {
      id: "script",
      uses: "agent.freeform",
    }],
    defaultBudgetLimitUsd: "20.00",
    availability: { minimumBudgetLimitUsd: null, status: "ready", reasons: [] },
  });
const videoBrief = (page: Page) =>
  page.getByRole("textbox", { name: /^What the video is about/ });

test("Video asks what the video is about, shows the most it can cost and starts with no repository (#442)", async ({ page }) => {
  const seen = await mockComposer(page, {
    presets: [preset(), writtenContent(), video()],
    runReply: startWritten,
  });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, { label: "Video" });
  await expect(field.repository(page)).toHaveCount(0);
  await expect(videoBrief(page)).toHaveAttribute(
    "data-placeholder",
    "Say who it's for, how long it should be and the tone.",
  );
  await expect(
    form(page).getByText(
      "The most this can cost is $20.00. The run stops before going over.",
    ),
  ).toBeVisible();
  await expect(
    form(page).getByText(
      "You approve the video on the task page before it's published.",
    ),
  ).toBeVisible();
  await expect(field.start(page)).toBeDisabled();
  await videoBrief(page).fill("A 30 second launch video for operators.");
  await page.mouse.move(5, 5);
  await still(page, "task-composer-video");
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toEqual({
    taskType: "content",
    title: "A 30 second launch video for operators",
    description: "A 30 second launch video for operators.",
  });
  expect(seen.runs[0].body).toEqual({
    presetId: "video-factory",
    executionMode: "cloud_only",
    budgetLimitUsd: "20.00",
  });
});

const studio = { id: "00000000-0000-4000-8000-0000000002a1", name: "Studio" };
const backup = { id: "00000000-0000-4000-8000-0000000002a2", name: "Backup" };
const VIDEO_TOOLS = ["generate_clip", "render", "voiceover"];
const videoWithMedia = (
  connections: readonly { id: string; name: string }[],
  missingToolCount = 0,
) =>
  presetRead({
    id: "video-factory",
    revision: 1,
    digest: "d".repeat(64),
    nameKey: "workflowPresets.videoFactory.name",
    steps: [{ id: "brief", uses: "task.brief" }, {
      id: "script",
      uses: "agent.freeform",
    }],
    defaultBudgetLimitUsd: "20.00",
    availability: {
      minimumBudgetLimitUsd: null,
      status: connections.length === 1 ? "ready" : "setup_required",
      reasons: connections.length === 0
        ? ["media_connection_missing"]
        : connections.length > 1
        ? ["media_connection_ambiguous"]
        : [],
      media: { connections, missingToolCount, tools: VIDEO_TOOLS },
    },
  });
const mediaField = (page: Page) =>
  page.getByRole("combobox", { name: /^Media connection/ });

async function openVideo(
  page: Page,
  connections: readonly { id: string; name: string }[],
  options: {
    missingToolCount?: number;
    role?: "admin" | "developer";
    runReply?: (route: Route, attempt: number) => Promise<void> | void;
    prepare?: (page: Page) => Promise<unknown>;
  } = {},
) {
  const seen = await mockComposer(page, {
    presets: [
      preset(),
      writtenContent(),
      videoWithMedia(
        connections,
        options.missingToolCount,
      ),
    ],
    runReply: options.runReply ?? startWritten,
  });
  await options.prepare?.(page);
  await page.route(
    "**/v1/organizations/*/effective-access",
    (route) =>
      route.fulfill({
        json: {
          organizationId,
          role: options.role ?? "developer",
          capabilities: [],
        },
      }),
  );
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, { label: "Video" });
  await videoBrief(page).fill("A 30 second launch video for operators.");
  return seen;
}

test("one media connection makes the video without asking which (#442)", async ({ page }) => {
  const seen = await openVideo(page, [studio]);
  await expect(mediaField(page)).toHaveCount(0);
  await expect(form(page).getByText("Makes media with Studio.")).toBeVisible();
  await page.mouse.move(5, 5);
  await still(page, "task-composer-media-connection-one");
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.runs[0].body).toEqual({
    presetId: "video-factory",
    executionMode: "cloud_only",
    budgetLimitUsd: "20.00",
  });
});

test("two media connections ask which to use and send the choice (#442)", async ({ page }) => {
  const seen = await openVideo(page, [backup, studio]);
  await expect(mediaField(page)).toHaveValue("");
  await expect(mediaField(page)).toHaveAccessibleDescription(
    "The connection that makes the images, clips and voiceover.",
  );
  await expect(mediaField(page).locator("option")).toHaveText([
    "Choose a connection",
    "Backup",
    "Studio",
  ]);
  await expect(form(page).getByRole("alert")).toHaveCount(0);
  await field.start(page).click();
  await expect(form(page).getByText("Choose a media connection."))
    .toBeVisible();
  expect(seen.tasks).toHaveLength(0);
  await page.mouse.move(5, 5);
  await still(page, "task-composer-media-connection-choose");
  await mediaField(page).selectOption({ label: "Studio" });
  await expect(form(page).getByText("Choose a media connection."))
    .toHaveCount(0);
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.runs[0].body).toEqual({
    presetId: "video-factory",
    executionMode: "cloud_only",
    budgetLimitUsd: "20.00",
    mediaConnectionId: studio.id,
  });
});

test("a media connection missing a tool is not listed and is counted (#442)", async ({ page }) => {
  await openVideo(page, [backup, studio], { missingToolCount: 2 });
  await expect(mediaField(page).locator("option")).toHaveCount(3);
  await expect(
    form(page).getByText(
      "2 more connections are missing a tool this workflow needs.",
    ),
  ).toBeVisible();
  await page.mouse.move(5, 5);
  await still(page, "task-composer-media-connection-missing-tool");
});

test("with no media connection the composer names the tools and an administrator can add one (#442)", async ({ page }) => {
  const seen = await openVideo(page, [], { role: "admin" });
  const line =
    "No media connection can make videos yet. It needs generate_clip, render, and voiceover.";
  await expect(form(page).getByText(line)).toBeVisible();
  await expect(form(page).getByRole("link", { name: "Add a connection" }))
    .toHaveAttribute("href", "/settings/organization/integrations");
  await expect(mediaField(page)).toHaveCount(0);
  await expect(field.start(page)).toBeEnabled();
  await field.start(page).click();
  await expect(form(page).getByRole("alert")).toContainText(line);
  expect(seen.tasks).toHaveLength(0);
  await page.mouse.move(5, 5);
  await still(page, "task-composer-media-connection-none");
});

test("with no media connection a developer sees no Add a connection link (#442)", async ({ page }) => {
  await openVideo(page, []);
  await expect(
    form(page).getByText(/^No media connection can make videos yet\./),
  ).toBeVisible();
  await expect(form(page).getByRole("link", { name: "Add a connection" }))
    .toHaveCount(0);
});

test("a media connection the server refuses shows its reason under the field and keeps the choice (#442)", async ({ page }) => {
  const seen = await openVideo(page, [backup, studio], {
    runReply: (route, attempt) =>
      attempt === 1
        ? route.fulfill({
          status: 409,
          contentType: "application/problem+json",
          json: {
            ...problem(409, "STATE_CONFLICT"),
            reason: "media_connection_unusable",
            issues: [{
              path: ["mediaTools", "render"],
              code: "media_tool_required",
              message: "A media connection must offer the tool render",
            }, {
              path: ["mediaConnectionId", backup.id],
              code: "media_connection_candidate",
              message: backup.name,
            }],
          },
        })
        : startWritten(route),
  });
  await mediaField(page).selectOption({ label: "Studio" });
  await field.start(page).click();
  await expect(
    form(page).getByText(
      "Studio can't make videos right now. It needs render.",
    ),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/tasks\/new$/);
  await expect(mediaField(page)).toHaveValue(studio.id);
  await page.mouse.move(5, 5);
  await still(page, "task-composer-media-connection-refused");
  await mediaField(page).selectOption({ label: "Backup" });
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks).toHaveLength(1);
  expect(
    seen.runs.map((run) =>
      (run.body as { mediaConnectionId?: string }).mediaConnectionId
    ),
  ).toEqual([
    studio.id,
    backup.id,
  ]);
});

test("going back to a coding workflow shows the only Repository chosen again (#442)", async ({ page }) => {
  await mockComposer(page, { presets: [preset(), writtenContent()] });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "content-factory");
  await choose(page, "fixed-coding");
  await expect(field.repository(page)).toHaveValue(repositoryId);
  await expect(field.description(page)).toBeVisible();
});

test("hides the repository hint for a workflow that needs none (#1759)", async ({ page }) => {
  const seen = await mockComposer(page, {
    presets: [preset(), writtenContent()],
    repositories: [],
    runReply: startWritten,
  });
  await page.goto("/tasks/new");
  await expect(field.preset(page)).toHaveValue("content-factory");
  await expect(
    page.getByRole("option", {
      name: "None: one agent does the whole task (needs a repository)",
    }),
  ).toBeDisabled();
  await expect(
    page.getByRole("option", { name: "Don't start yet: only save the task" }),
  ).toBeDisabled();
  await expect(form(page).getByText("Coding workflows need a repository."))
    .toHaveCount(0);
  await field.description(page).fill("Release notes");
  await brief(page).fill("Release notes for administrators, one page.");
  await page.mouse.move(5, 5);
  await still(page, "task-composer-no-repository");
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.runs[0].body).toEqual(WRITTEN_RUN);
});

test("an unset default model sends the person to Default models (#442)", async ({ page }) => {
  const seen = await mockComposer(page, {
    presets: [writtenContent({
      status: "setup_required",
      reasons: [
        "default_writer_agent_unset",
        "default_reviewer_agent_unusable",
      ],
    })],
    repositories: [],
  });
  await page.goto("/tasks/new");
  const links = form(page).getByRole("link", { name: "Default models" });
  await expect(links).toHaveCount(2);
  await expect(links.first()).toHaveAttribute(
    "href",
    "/settings/organization/default-agents",
  );
  await expect(form(page).getByText("this repository")).toHaveCount(0);
  await field.description(page).fill("Release notes");
  await brief(page).fill("Release notes for administrators, one page.");
  await page.mouse.move(5, 5);
  await expect(field.start(page)).toBeDisabled();
  await expect(startBlocked(page)).toHaveText(
    "Can't start yet. The reason is below.",
  );
  await expect(form(page).getByText("No model is set to write the draft."))
    .toBeVisible();
  await expect(form(page)).not.toContainText(/writing model|reviewing model/);
  await still(page, "task-composer-default-agents-missing");
  expect(seen.tasks).toHaveLength(0);
});

test("a new install with no machine says to add one first and Start task waits (#1759)", async ({ page }) => {
  const seen = await mockComposer(page, {
    presets: [
      preset(),
      writtenContent({
        status: "setup_required",
        reasons: ["default_writer_agent_unset", "default_reviewer_agent_unset"],
      }),
    ],
    repositories: [],
  });
  await page.route(
    "**/v1/workers?*",
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.route(
    "**/v1/organizations/*/effective-access",
    (route) =>
      route.fulfill({
        json: {
          organizationId,
          role: "admin",
          capabilities: [],
        },
      }),
  );
  await page.goto("/tasks/new");
  const firstStep = form(page).getByRole("region", {
    name: "Add a machine first",
  });
  await expect(firstStep).toBeVisible();
  await expect(firstStep.getByRole("link", { name: "Add a machine" }))
    .toHaveAttribute("href", "/machines/new");
  await expect(form(page).getByText("This workflow cannot start here yet"))
    .toHaveCount(0);
  await expect(form(page).getByText("Coding workflows need a repository."))
    .toHaveCount(0);
  await field.description(page).fill("Release notes");
  await brief(page).fill("Release notes for administrators, one page.");
  await expect(field.start(page)).toBeDisabled();
  await expect(startBlocked(page)).toHaveText("Add a machine to start a task.");
  await expect(field.start(page)).toHaveAccessibleDescription(
    "Add a machine to start a task.",
  );
  await page.mouse.move(5, 5);
  await still(page, "task-composer-no-machine");
  expect(seen.tasks).toHaveLength(0);
  await firstStep.getByRole("link", { name: "Add a machine" }).click();
  await expect(page).toHaveURL(/\/machines\/new$/);
});

test("after the defaults are saved the composer never repeats the old reason (#442)", async ({ page }) => {
  await mockComposer(page, { repositories: [] });
  const reread = Promise.withResolvers<void>();
  let saved = false;
  await page.route("**/v1/workflow-presets*", async (route) => {
    const unset = writtenContent({
      status: "setup_required",
      reasons: ["default_writer_agent_unset"],
    });
    if (saved) await reread.promise;
    await route.fulfill({
      json: { items: [saved ? writtenContent() : unset], nextCursor: null },
    });
  });
  const agent = {
    agentId: "00000000-0000-4000-8000-000000000401",
    name: "Drafting agent",
    state: "ready",
    answersChat: true,
  };
  await page.route(
    "**/v1/agent-defaults/options*",
    (route) => route.fulfill({ json: { items: [agent], nextCursor: null } }),
  );
  await page.route("**/v1/agent-defaults", (route) => {
    saved = route.request().method() === "PUT";
    return route.fulfill({
      json: {
        writer: saved ? agent : null,
        reviewer: null,
        answering: null,
        answerer: saved ? agent : null,
        version: saved ? 1 : 0,
      },
    });
  });
  const refused = page.getByText("This workflow cannot start here yet");
  await page.goto("/tasks/new");
  await expect(refused).toBeVisible();
  await form(page).getByRole("link", { name: "Default models" }).click();
  await page.getByRole("combobox", { name: "Writing model" })
    .selectOption(agent.agentId);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Default models saved.")).toBeVisible();
  await page.goBack();
  await expect(page.getByText("Loading workflows…")).toBeVisible();
  await expect(refused).toHaveCount(0);
  reread.resolve();
  await expect(field.preset(page)).toHaveValue("content-factory");
  await expect(refused).toHaveCount(0);
});

test("a draft task with no repository starts Written content from its own page (#442)", async ({ page }) => {
  const seen = await mockComposer(page, {
    presets: [preset(), writtenContent()],
    runReply: startWritten,
    taskAfterRun: () => ({
      ...task,
      applicationId: null,
      repositoryId: null,
      repositoryProfileId: null,
      repositoryProfileRevision: null,
      repositoryProfileDigest: null,
      taskType: "content",
    }),
  });
  await page.goto(`/tasks/${taskId}`);
  const start = page.locator('[data-ui-region="start-run"]');
  await expect(start.getByRole("option", { name: "Fixed coding" }))
    .toHaveCount(0);
  await start.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Written content",
  });
  await page.mouse.move(5, 5);
  await still(page, "task-start-written-content");
  await start.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect.poll(() => seen.runs.length).toBe(1);
  expect(seen.runs[0].body).toEqual(WRITTEN_RUN);
});

const blobId = "00000000-0000-4000-8000-000000000901";
const attachmentId = "00000000-0000-4000-8000-000000000902";
const attachmentVersionId = "00000000-0000-4000-8000-000000000903";

const attachment = (name: string) => ({
  id: attachmentId,
  taskId,
  taskTitle: task.title,
  artifactType: "attachment",
  name,
  currentVersionId: attachmentVersionId,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  pinnedAt: null,
  pinnedBy: null,
  version: 1,
});

async function mockAttaching(
  page: Page,
  options: { holdParts?: boolean; refuseVersion?: boolean } = {},
) {
  const seen = {
    parts: 0,
    artifacts: [] as unknown[],
    versions: [] as { ifMatch: string | undefined; body: unknown }[],
  };
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let size = 0;
  const session = (receivedBytes: number) => ({
    id: blobId,
    state: "pending",
    sha256: "0".repeat(64),
    sizeBytes: size,
    mediaType: "text/plain",
    receivedBytes,
    partCount: 1,
    expiresAt: "2027-01-01T00:00:00.000Z",
  });
  await page.route(
    (url) => url.pathname === "/v1/blobs/upload-limits",
    (route) =>
      route.fulfill({
        json: {
          maxFileBytes: 4096,
          maxAttachmentBytes: 1024,
          maxAttachmentsTotalBytes: 2048,
          partBytes: 1024,
        },
      }),
  );
  await page.route(
    (url) => url.pathname === "/v1/blobs/uploads",
    (route) => {
      size = route.request().postDataJSON().sizeBytes;
      return route.fulfill({ json: session(0) });
    },
  );
  await page.route(
    (url) => url.pathname.endsWith(`/uploads/${blobId}/parts/1`),
    async (route) => {
      seen.parts += 1;
      if (options.holdParts) await held;
      await route.fulfill({ json: session(size) }).catch(() => undefined);
    },
  );
  await page.route(
    (url) => url.pathname.endsWith(`/uploads/${blobId}/complete`),
    (route) =>
      route.fulfill({
        json: {
          id: blobId,
          sha256: "0".repeat(64),
          sizeBytes: size,
          mediaType: "text/plain",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      }),
  );
  await page.route(
    (url) => url.pathname === "/v1/artifacts",
    (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      const body = route.request().postDataJSON() as { name: string };
      seen.artifacts.push(body);
      return route.fulfill({ status: 201, json: attachment(body.name) });
    },
  );
  await page.route(
    (url) => url.pathname === `/v1/artifacts/${attachmentId}/versions`,
    (route) => {
      seen.versions.push({
        ifMatch: route.request().headers()["if-match"],
        body: route.request().postDataJSON(),
      });
      if (options.refuseVersion) {
        return route.fulfill({
          status: 422,
          contentType: "application/problem+json",
          json: problem(422, "UNPROCESSABLE"),
        });
      }
      return route.fulfill({
        status: 201,
        json: {
          id: attachmentVersionId,
          artifactId: attachmentId,
          revision: 1,
          runStepId: null,
          authorId: principalId,
          mediaType: "text/plain",
          sizeBytes: size,
          sha256: "0".repeat(64),
          subjectHeadSha: null,
          subjectBaseSha: null,
          metadata: {},
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          version: 1,
        },
      });
    },
  );
  return { seen, release: () => release() };
}

const textFile = (name: string, content = "meeting notes") => ({
  name,
  mimeType: "text/plain",
  buffer: Buffer.from(content),
});

async function attach(page: Page, ...files: ReturnType<typeof textFile>[]) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "browse", exact: true }).click();
  await (await chooser).setFiles(files);
}

const attachedList = (page: Page) =>
  page.getByRole("list", { name: "Attached files" });

const SAVED_NOTE =
  "Saved in Files, in this task's attachments folder. The first step gets these versions, even if the files change later.";

test("an attached file is uploaded, saved on the task and given to the run (#446)", async ({ page }) => {
  const seen = await mockComposer(page);
  const server = await mockAttaching(page, { holdParts: true });
  await page.goto("/tasks/new");
  await fill(page);
  await expect(
    page.getByText("Screenshots, logs, PDFs · up to 10 files, 1 KB each"),
  ).toBeVisible();
  await attach(page, textFile("notes.txt"));
  await expect(page.getByText(SAVED_NOTE)).toBeVisible();
  const list = attachedList(page);
  await expect(list.getByRole("progressbar", { name: "Uploading notes.txt" }))
    .toBeVisible();
  await field.start(page).click();
  const waiting = page.getByRole("alert").filter({
    hasText: "Wait until every file is attached.",
  });
  await expect(waiting).toBeVisible();
  expect(seen.tasks).toHaveLength(0);
  await still(page, "new-task-attach-uploading");
  server.release();
  await expect(list.getByText("Attached", { exact: true })).toBeVisible();
  await expect(waiting).toHaveCount(0);
  await expect(page.getByText(SAVED_NOTE)).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await still(page, "new-task-attach-attached");
  await field.start(page).click();
  await expect.poll(() => seen.runs.length).toBe(1);
  expect(server.seen.artifacts).toEqual([
    { taskId, artifactType: "attachment", name: "notes.txt" },
  ]);
  expect(server.seen.versions).toEqual([
    {
      ifMatch: '"v1"',
      body: { contentType: "text/plain", blobId, metadata: {} },
    },
  ]);
  expect(seen.runs[0].body).toMatchObject({
    attachmentVersionIds: [attachmentVersionId],
  });
});

test("a file over the limit is refused before upload and blocks Start until removed (#446)", async ({ page }) => {
  const seen = await mockComposer(page);
  const server = await mockAttaching(page);
  await page.goto("/tasks/new");
  await fill(page);
  await attach(page, textFile("big.txt", "x".repeat(2000)));
  await expect(
    attachedList(page).getByText(
      "This file is larger than 1 KB, the most one attached file can be. It wasn't uploaded.",
    ),
  ).toBeVisible();
  await field.start(page).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Remove big.txt." }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again with big.txt" }))
    .toHaveCount(0);
  await still(page, "new-task-attach-too-large");
  expect(seen.tasks).toHaveLength(0);
  expect(server.seen.parts).toBe(0);
  await page.getByRole("button", { name: "Remove big.txt", exact: true })
    .click();
  await expect(attachedList(page)).toHaveCount(0);
  await field.start(page).click();
  await expect.poll(() => seen.runs.length).toBe(1);
  expect(seen.runs[0].body).not.toHaveProperty("attachmentVersionIds");
});

test("files past the total for one run are refused until room is made (#446)", async ({ page }) => {
  const seen = await mockComposer(page);
  await mockAttaching(page);
  await page.goto("/tasks/new");
  await fill(page);
  const list = attachedList(page);
  await attach(
    page,
    textFile("first.txt", "a".repeat(900)),
    textFile("second.txt", "b".repeat(900)),
  );
  await expect(list.getByText("Attached", { exact: true })).toHaveCount(2);
  await attach(page, textFile("third.txt", "c".repeat(400)));
  await expect(
    list.getByText(
      "Files of 8 MB or less can add up to 2 KB, and this one would go past that. Remove one of them, then try again.",
    ),
  ).toBeVisible();
  await field.start(page).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Remove or retry third.txt." }),
  ).toBeVisible();
  await still(page, "new-task-attach-over-total");
  expect(seen.tasks).toHaveLength(0);
  await page.getByRole("button", { name: "Remove first.txt", exact: true })
    .click();
  await page.getByRole("button", {
    name: "Try again with third.txt",
    exact: true,
  }).click();
  await expect(list.getByText("Attached", { exact: true })).toHaveCount(2);
});

test("a run refused for its attached files says why on the task page (#446)", async ({ page }) => {
  const seen = await mockComposer(page, {
    taskAfterRun: () => task,
    runReply: (route) =>
      route.fulfill({
        status: 422,
        contentType: "application/problem+json",
        json: {
          ...problem(422, "UNPROCESSABLE"),
          issues: [{
            path: ["attachmentVersionIds"],
            code: "attachments_too_large",
            message: "attachments too large",
          }],
        },
      }),
  });
  await mockAttaching(page);
  await page.goto("/tasks/new");
  await fill(page);
  await attach(page, textFile("notes.txt"));
  await expect(attachedList(page).getByText("Attached", { exact: true }))
    .toBeVisible();
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  await expect(
    page.locator('[data-ui-region="start-run"]').getByText(
      "The attached files and folders are more than one run takes, so the run didn't start. Create a new task with fewer files.",
    ),
  ).toBeVisible();
  await still(page, "task-attach-run-refused");
  expect(seen.runs).toHaveLength(1);
});

test("files dropped on the form attach, up to ten, and an offline upload waits (#446)", async ({ page }) => {
  await mockComposer(page);
  const server = await mockAttaching(page, { holdParts: true });
  await page.goto("/tasks/new");
  await fill(page);
  const files = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    for (let number = 1; number <= 11; number += 1) {
      transfer.items.add(
        new File(["notes"], `notes-${number}.txt`, { type: "text/plain" }),
      );
    }
    return transfer;
  });
  await field.description(page).dispatchEvent("drop", { dataTransfer: files });
  await expect(attachedList(page).getByRole("listitem")).toHaveCount(10);
  await expect(
    page.getByText("A task takes up to 10 files. The others weren't added."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "browse", exact: true }),
  ).toBeDisabled();
  await goOffline(page);
  await expect(
    attachedList(page).getByText(
      "Paused: you're offline. It continues when the connection is back.",
    ).first(),
  ).toBeVisible();
  await still(page, "new-task-attach-paused");
  server.release();
  await page.context().setOffline(false);
  await expect(attachedList(page).getByText("Attached", { exact: true }))
    .toHaveCount(10);
});

test("a refused attachment leaves the task unstarted and says so on its page (#446)", async ({ page }) => {
  const seen = await mockComposer(page);
  await mockAttaching(page, { refuseVersion: true });
  await page.route(
    (url) =>
      url.pathname === "/v1/artifacts" &&
      url.searchParams.get("artifactType") === "attachment",
    (route) =>
      route.fulfill({
        json: {
          items: [{ ...attachment("notes.txt"), currentVersionId: null }],
          nextCursor: null,
        },
      }),
  );
  await page.goto("/tasks/new");
  await fill(page);
  await attach(page, textFile("notes.txt"));
  await expect(attachedList(page).getByText("Attached", { exact: true }))
    .toBeVisible();
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  await expect(
    page.locator('[data-ui-region="start-run"]').getByText(
      "Bakery couldn't attach every file, so the run didn't start. No files were attached, so Start run goes on without them.",
    ),
  ).toBeVisible();
  await still(page, "task-attach-refused");
  expect(seen.tasks).toHaveLength(1);
  expect(seen.runs).toHaveLength(0);
});

test("Start run on a task page gives the run the files attached to the task (#446)", async ({ page }) => {
  const seen = await mockComposer(page);
  await page.route(
    (url) =>
      url.pathname === "/v1/artifacts" &&
      url.searchParams.get("artifactType") === "attachment",
    (route) =>
      route.fulfill({
        json: { items: [attachment("notes.txt")], nextCursor: null },
      }),
  );
  await page.goto(`/tasks/${taskId}`);
  await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Fixed coding",
  });
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect.poll(() => seen.runs.length).toBe(1);
  expect(seen.runs[0].body).toMatchObject({
    attachmentVersionIds: [attachmentVersionId],
  });
});

test("New task on a phone task page opens the composer", async ({ page }) => {
  await mockComposer(page, { taskAfterRun: undefined });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/tasks/${taskId}`);
  await page.getByRole("link", { name: "New task", exact: true }).click();
  await expect(page).toHaveURL(/\/tasks\/new$/);
  await expect(form(page)).toBeVisible();
});

test("New task on a desktop task page opens the composer", async ({ page }) => {
  await mockComposer(page, { taskAfterRun: undefined });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/tasks/${taskId}`);
  await page.locator('[data-slot="shell-sidebar"]').getByRole("button", {
    name: "New task",
  }).click();
  await expect(page).toHaveURL(/\/tasks\/new$/);
  await expect(form(page)).toBeVisible();
});

for (
  const [name, viewport] of [
    ["phone", { width: 390, height: 844 }],
    ["desktop", { width: 1440, height: 900 }],
  ] as const
) {
  test(`a task created from a composer opened on a ${name} task page lands on the new task`, async ({ page }) => {
    const originId = "00000000-0000-4000-8000-000000000013";
    const seen = await mockComposer(page, { taskAfterRun: undefined });
    await page.route(
      `**/v1/tasks/${originId}`,
      (route) => route.fulfill({ json: { ...task, id: originId } }),
    );
    await page.setViewportSize(viewport);
    await page.goto(`/tasks/${originId}`);
    if (name === "phone") {
      await page.getByRole("link", { name: "New task", exact: true }).click();
    } else {
      await page.locator('[data-slot="shell-sidebar"]').getByRole("button", {
        name: "New task",
      }).click();
    }
    await fill(page);
    await field.start(page).click();
    await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
    expect(page.url()).not.toContain(originId);
    expect(seen.tasks).toHaveLength(1);
  });
}

test("New task on the task list still opens the composer", async ({ page }) => {
  await mockComposer(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/tasks");
  await page.locator('[data-slot="shell-sidebar"]').getByRole("button", {
    name: "New task",
  }).click();
  await expect(page).toHaveURL(/\/tasks\/new$/);
  await expect(form(page)).toBeVisible();
});

const targetFileId = "00000000-0000-4000-8000-0000000000f1";
const targetOlderId = "00000000-0000-4000-8000-0000000000f2";
const targetCurrentId = "00000000-0000-4000-8000-0000000000f3";
const targetUrl = (versionId: string) =>
  `/tasks/new?file=${targetFileId}&version=${versionId}`;
const acceptingPreset = presetRead({
  id: "content-factory",
  revision: 1,
  digest: "d".repeat(64),
  nameKey: "workflowPresets.contentFactory.name",
  steps: [{ id: "brief", uses: "task.brief" }, {
    id: "draft",
    uses: "harness.implement",
  }],
  defaultBudgetLimitUsd: "5.00",
  acceptsTarget: true,
  availability: { minimumBudgetLimitUsd: null, status: "ready", reasons: [] },
});
const TARGET_PRESETS = [preset(), acceptingPreset];

async function mockTargetFile(
  page: Page,
  options: {
    found?: boolean;
    currentRevision?: number;
    outage?: { on: boolean };
    mediaType?: string;
  } = {},
) {
  const currentRevision = options.currentRevision ?? 3;
  const file = {
    id: targetFileId,
    parentId: null,
    path: "/projects/web/report.md",
    name: "report.md",
    displayName: null,
    kind: "file",
    policy: "record",
    kindName: null,
    mediaType: options.mediaType ?? "text/markdown",
    sizeBytes: 900,
    artifactId: null,
    pinned: false,
    contentRemoved: false,
    thumbnailState: "none",
    canAddFiles: false,
    version: 1,
    updatedAt: "2026-01-04T13:00:00.000Z",
  };
  await page.route(
    (url) => /^\/v1\/storage\/file-versions\/[^/]+$/.test(url.pathname),
    (route) => {
      const id = new URL(route.request().url()).pathname.split("/")[4]!;
      if (options.outage?.on) {
        return route.fulfill({
          status: 503,
          contentType: "application/problem+json",
          json: problem(503, "DEPENDENCY_UNAVAILABLE"),
        });
      }
      if (options.found === false) {
        return route.fulfill({
          status: 404,
          contentType: "application/problem+json",
          json: problem(404, "RESOURCE_NOT_FOUND"),
        });
      }
      return route.fulfill({
        json: {
          file,
          versionId: id,
          revision: id === targetCurrentId ? currentRevision : 1,
          isCurrent: id === targetCurrentId,
        },
      });
    },
  );
  await page.route(
    (url) => url.pathname === `/v1/storage/files/${targetFileId}/versions`,
    (route) =>
      route.fulfill({
        json: {
          items: [
            { id: targetCurrentId, revision: currentRevision, isCurrent: true },
            { id: targetOlderId, revision: 1, isCurrent: false },
          ].map((version) => ({
            ...version,
            createdAt: "2026-01-02T10:00:00.000Z",
            sizeBytes: 900,
            mediaType: "text/markdown",
            sha256: "0".repeat(64),
            contentRemoved: false,
            removedAt: null,
            makerKind: "person",
            makerPrincipalId: principalId,
            makerName: "Ana Reyes",
            stepId: null,
            stepName: null,
            runId: null,
            workItemId: null,
            workItemTitle: null,
            sessionId: null,
            attemptId: null,
            agentName: null,
            actingForPrincipalId: null,
            actingForName: null,
            sourceTaskId: null,
            sourceTaskTitle: null,
          })),
          nextCursor: null,
        },
      }),
  );
}

const whatToChange = (page: Page) =>
  page.getByRole("textbox", { name: /^What to change/ });
const targetRow = (page: Page) =>
  page.getByRole("list", { name: "File to change" });

test("a task started from the current version of a file lists it, asks what to change and sends the target (#446)", async ({ page }) => {
  const seen = await mockComposer(page, { presets: TARGET_PRESETS });
  await mockTargetFile(page);
  await page.goto(targetUrl(targetCurrentId));
  await expect(targetRow(page).getByText("report.md, version 3")).toBeVisible();
  await expect(targetRow(page).getByText(/You're starting from version/))
    .toHaveCount(0);
  await expect(field.preset(page).locator("option")).toHaveText([
    "Written content",
  ]);
  await expect(field.preset(page)).toHaveValue("content-factory");
  await expect(page.getByText("What to change", { exact: false }).first())
    .toBeVisible();
  await expect(whatToChange(page)).toHaveAttribute(
    "data-placeholder",
    "Say what should be different. The agent works on this version.",
  );
  await expect(
    page.getByText(
      "When you approve the result, it's saved as version 4 of report.md.",
    ),
  ).toBeVisible();
  await whatToChange(page).fill("Shorten the summary to three lines.");
  await still(page, "task-composer-target-current");
  await field.start(page).click();
  await expect.poll(() => seen.tasks.length).toBe(1);
  expect(seen.tasks[0].body).toMatchObject({
    target: { fileId: targetFileId, baseVersionId: targetCurrentId },
  });
});

test("an older version says which version it starts from and which is current", async ({ page }) => {
  await mockComposer(page, { presets: TARGET_PRESETS });
  await mockTargetFile(page);
  await page.goto(targetUrl(targetOlderId));
  await expect(targetRow(page).getByText("report.md, version 1")).toBeVisible();
  await expect(
    targetRow(page).getByText(
      "You're starting from version 1. The current version is 3.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText(
      "This starts from version 1 of report.md. When you approve the result, you choose where to save it.",
    ),
  ).toBeVisible();
  await expect(page.getByText(/it's saved as version/)).toHaveCount(0);
  await page.mouse.move(5, 5);
  await still(page, "task-composer-target-older");
});

const textOnly =
  "Bakery can only change text and Markdown files. Remove the file to start an ordinary task.";

test("a file that is not text says so, and Start task refuses it under the file and sends nothing (#446)", async ({ page }) => {
  const seen = await mockComposer(page, { presets: TARGET_PRESETS });
  await mockTargetFile(page, { mediaType: "image/png" });
  await page.goto(targetUrl(targetCurrentId));
  await expect(page.getByText(textOnly)).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await field.description(page).fill("Brighten the photo");
  await expect(field.start(page)).toBeEnabled();
  await field.start(page).click();
  await expect(page.getByRole("alert").getByText(textOnly)).toBeVisible();
  await expect(page.getByText(textOnly)).toHaveCount(1);
  expect(seen.tasks).toHaveLength(0);
  await still(page, "task-composer-target-not-text");
});

test("a server refusal of the file's type shows the same line under the file (#446)", async ({ page }) => {
  const seen = await mockComposer(page, {
    presets: TARGET_PRESETS,
    taskReply: (route) =>
      route.fulfill({
        status: 422,
        contentType: "application/problem+json",
        json: targetRefusal("target_type_unsupported"),
      }),
  });
  await mockTargetFile(page);
  await page.goto(targetUrl(targetCurrentId));
  await whatToChange(page).fill("Shorten the summary to three lines.");
  await field.start(page).click();
  await expect(page.getByRole("alert").getByText(textOnly)).toBeVisible();
  await expect(field.description(page)).toHaveText(
    "Shorten the summary to three lines.",
  );
  expect(seen.tasks).toHaveLength(1);
});

test("an empty file task keeps Start off and sends nothing", async ({ page }) => {
  const seen = await mockComposer(page, { presets: TARGET_PRESETS });
  await mockTargetFile(page);
  await page.goto(targetUrl(targetCurrentId));
  await expect(targetRow(page)).toContainText("report.md");
  await expect(whatToChange(page)).toHaveText("");
  await expect(field.start(page)).toBeDisabled();
  await whatToChange(page).press("Control+Enter");
  expect(seen.tasks).toHaveLength(0);
  await still(page, "task-composer-target-missing");
});

test("Remove drops the file: every workflow is offered again and the task is ordinary", async ({ page }) => {
  const seen = await mockComposer(page, { presets: TARGET_PRESETS });
  await mockTargetFile(page);
  await page.goto(targetUrl(targetOlderId));
  await targetRow(page).getByRole("button", {
    name: "Remove report.md from this task",
  }).click();
  await expect(targetRow(page)).toHaveCount(0);
  await expect(field.preset(page).locator("option")).toHaveCount(3);
  await choose(page, "fixed-coding");
  await fill(page);
  await field.start(page).click();
  await expect.poll(() => seen.tasks.length).toBe(1);
  expect(seen.tasks[0].body).not.toHaveProperty("target");
});

test("a file that can't be found says so and can be removed; nothing is sent with it", async ({ page }) => {
  const seen = await mockComposer(page, { presets: TARGET_PRESETS });
  await mockTargetFile(page, { found: false });
  await page.goto(targetUrl(targetCurrentId));
  await expect(page.getByText("This version was not found.")).toBeVisible();
  await expect(page.getByText(
    "It may have been removed, or you may not have access to it.",
  )).toBeVisible();
  await expect(page.getByRole("textbox", { name: /^What to change/ }))
    .toBeVisible();
  await field.description(page).fill("Tighten the summary");
  await expect(field.start(page)).toBeDisabled();
  await expect(field.start(page)).toHaveAccessibleDescription(
    /This version was not found\./,
  );
  await still(page, "task-composer-target-gone");
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText("This version was not found.")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: /^What to change/ }))
    .toHaveCount(0);
  await expect(field.create(page).or(field.start(page))).toBeEnabled();
  expect(seen.tasks).toHaveLength(0);
});

test("a file read that fails says so, offers Try again and holds Create until the file is read", async ({ page }) => {
  const seen = await mockComposer(page, { presets: TARGET_PRESETS });
  const outage = { on: true };
  await mockTargetFile(page, { outage });
  await page.goto(targetUrl(targetCurrentId));
  await expect(page.getByText("Couldn't load this file's details."))
    .toBeVisible();
  await expect(page.getByText("This version was not found.")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: /^What to change/ }))
    .toBeVisible();
  await expect(whatToChange(page)).toHaveAttribute(
    "data-placeholder",
    "Say what should be different. The agent works on this version.",
  );
  await field.description(page).fill("Tighten the summary");
  await expect(field.start(page)).toBeDisabled();
  await expect(field.start(page)).toHaveAccessibleDescription(
    /Couldn't load this file's details\./,
  );
  await still(page, "task-composer-target-failed");
  outage.on = false;
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(targetRow(page)).toContainText("report.md, version 3");
  await expect(field.description(page)).toHaveText("Tighten the summary");
  expect(seen.tasks).toHaveLength(0);
});

test("when no workflow can change a file, the page says so instead of offering one", async ({ page }) => {
  await mockComposer(page, { presets: [preset()] });
  await mockTargetFile(page);
  await page.goto(targetUrl(targetCurrentId));
  await expect(planFirst(page))
    .toHaveCount(0);
  await expect(
    page.getByText(
      "No workflow here can change a file yet. Remove the file to start an ordinary task.",
    ),
  ).toBeVisible();
  await field.description(page).fill("Tighten the summary");
  await field.repository(page).selectOption(repositoryId);
  await expect(field.create(page).or(field.start(page))).toBeDisabled();
  await expect(field.create(page).or(field.start(page)))
    .toHaveAccessibleDescription(/No workflow here can change a file yet\./);
  await still(page, "task-composer-target-no-workflow");
});

const targetRefusal = (code: string) => ({
  ...problem(422, "UNPROCESSABLE"),
  issues: [{ path: ["target"], code, message: "target refused" }],
});

for (
  const { code, refusal, said, afterChoosing } of [
    {
      code: "target_unavailable",
      refusal: targetRefusal("target_unavailable"),
      said:
        "You can't change this task's file, so the run didn't start. Ask for edit access to it, or create a new task without the file.",
      afterChoosing:
        "You can't change this task's file, so the run didn't start. Ask for edit access to it, or create a new task without the file.",
    },
    {
      code: "target_needs_approved_publish",
      refusal: targetRefusal("target_needs_approved_publish"),
      said:
        "This workflow can't save a result to a file. Pick one that asks for your approval first.",
      afterChoosing: "",
    },
    {
      code: "ARTIFACT_CONTENT_MISMATCH",
      refusal: problem(409, "ARTIFACT_CONTENT_MISMATCH"),
      said:
        "The file this task changes does not match its record, so the run didn't start. Ask an administrator to check it.",
      afterChoosing:
        "The file this task changes does not match its record, so the run didn't start. Ask an administrator to check it.",
    },
  ]
) {
  test(`a run refused with ${code} says why under Workflow on the task page (#446)`, async ({ page }) => {
    await quietTaskReads(page);
    const seen = await mockComposer(page, {
      presets: TARGET_PRESETS,
      taskAfterRun: () => task,
      runReply: (route) =>
        route.fulfill({
          status: refusal.status,
          contentType: "application/problem+json",
          json: refusal,
        }),
    });
    await mockTargetFile(page);
    await page.goto(targetUrl(targetCurrentId));
    await expect(targetRow(page)).toContainText("report.md");
    await expect(planFirst(page))
      .toHaveCount(0);
    await whatToChange(page).fill("Shorten the summary to three lines.");
    await field.start(page).click();
    await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
    const startRun = page.locator('[data-ui-region="start-run"]');
    const workflow = startRun.getByRole("combobox", { name: /^Workflow/ });
    await expect(workflow).toHaveAccessibleDescription(said);
    await expect(startRun.getByRole("status")).toBeEmpty();
    await expect(page.getByText(/could not be loaded/)).toHaveCount(0);
    await still(
      page,
      `task-target-run-refused-${code.toLowerCase().replaceAll("_", "-")}`,
    );
    await workflow.selectOption({ label: "Fixed coding" });
    await expect(workflow).toHaveAccessibleDescription(afterChoosing);
    expect(seen.runs).toHaveLength(1);
  });
}

test("a server refusal because the person can't change the file keeps the draft and names the file", async ({ page }) => {
  const seen = await mockComposer(page, {
    presets: TARGET_PRESETS,
    taskReply: (route) =>
      route.fulfill({
        status: 422,
        contentType: "application/problem+json",
        json: {
          ...problem(422, "UNPROCESSABLE"),
          issues: [{
            path: ["target"],
            code: "target_unavailable",
            message: "target unavailable",
          }],
        },
      }),
  });
  await mockTargetFile(page);
  await page.goto(targetUrl(targetCurrentId));
  await whatToChange(page).fill("Shorten the summary to three lines.");
  await field.start(page).click();
  await expect(
    page.getByRole("alert").getByText(
      "You can't change report.md from here. Ask for edit access, or remove the file to start an ordinary task.",
    ),
  ).toBeVisible();
  await expect(field.description(page)).toHaveText(
    "Shorten the summary to three lines.",
  );
  await expect(field.start(page)).toBeEnabled();
  expect(seen.tasks).toHaveLength(1);
  await still(page, "task-composer-target-refused");
});

test("starting again carries the earlier brief to the current version (#446)", async ({ page }) => {
  const earlierId = "00000000-0000-4000-8000-0000000000f4";
  await mockComposer(page, { presets: TARGET_PRESETS });
  await mockTargetFile(page);
  const outage = { on: true };
  await page.route(
    `**/v1/tasks/${earlierId}`,
    (route) =>
      outage.on
        ? route.fulfill({
          status: 503,
          contentType: "application/problem+json",
          json: problem(503, "DEPENDENCY_UNAVAILABLE"),
        })
        : route.fulfill({
          json: {
            ...task,
            id: earlierId,
            title: "Tighten the summary",
            description: "Shorten the summary to three lines.",
          },
        }),
  );
  await page.goto(`${targetUrl(targetCurrentId)}&from=${earlierId}`);
  await expect(targetRow(page)).toContainText("report.md, version 3");
  const unread = page.getByRole("alert").filter({
    hasText: "Couldn't copy the brief from the earlier task.",
  });
  await expect(unread).toBeVisible();
  await expect(field.description(page)).toHaveText("");
  outage.on = false;
  await unread.getByRole("button", { name: "Try again" }).click();
  await expect(whatToChange(page)).toHaveText(
    "Tighten the summary\n\nShorten the summary to three lines.",
  );
  await expect(unread).toHaveCount(0);
  await field.description(page).fill("Tighten it harder");
  const width = page.viewportSize()!.width;
  await page.setViewportSize({ width: width > 600 ? 390 : 1440, height: 844 });
  await expect(targetRow(page)).toContainText("report.md, version 3");
  await expect(field.description(page)).toHaveText("Tighten it harder");
  await still(page, "task-composer-target-start-again");
});

const refuseMediaConnection = (route: Route) =>
  route.fulfill({
    status: 409,
    contentType: "application/problem+json",
    json: {
      ...problem(409, "STATE_CONFLICT"),
      reason: "media_connection_unusable",
      issues: [{
        path: ["mediaTools", "render"],
        code: "media_tool_required",
        message: "A media connection must offer the tool render",
      }],
    },
  });

async function refuseThenStartAfter(
  page: Page,
  change: (page: Page) => Promise<void>,
  refusals: number,
) {
  let attaching: Awaited<ReturnType<typeof mockAttaching>> | undefined;
  const seen = await openVideo(page, [backup, studio], {
    runReply: (route, attempt) =>
      attempt <= refusals ? refuseMediaConnection(route) : startWritten(route),
    prepare: async (target) => {
      attaching = await mockAttaching(target);
    },
  });
  await attach(page, textFile("notes.txt"));
  await expect(attachedList(page).getByText("Attached", { exact: true }))
    .toBeVisible();
  await mediaField(page).selectOption({ label: "Studio" });
  await field.start(page).click();
  await expect(
    form(page).getByText(
      "Studio can't make videos right now. It needs render.",
    ),
  ).toBeVisible();
  expect(seen.tasks).toHaveLength(1);
  expect(attaching!.seen.artifacts).toHaveLength(1);
  await change(page);
  return { seen, attaching: attaching! };
}

test("after a media refusal the same form starts the same task and does not publish the files again (#442)", async ({ page }) => {
  const { seen, attaching } = await refuseThenStartAfter(
    page,
    async (target) => {
      await mediaField(target).selectOption({ label: "Backup" });
    },
    1,
  );
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks).toHaveLength(1);
  expect(attaching.seen.artifacts).toHaveLength(1);
  expect(seen.runs).toHaveLength(2);
  expect(seen.runs[1]!.body).toMatchObject({
    attachmentVersionIds: [attachmentVersionId],
  });
});

test("after a media refusal a changed request starts a new task with its own files (#442)", async ({ page }) => {
  const { seen, attaching } = await refuseThenStartAfter(
    page,
    async (target) => {
      await field.description(target).fill("Launch video, second try");
    },
    1,
  );
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks).toHaveLength(2);
  expect(
    seen.tasks.map((created) => (created.body as { title: string }).title),
  ).toEqual([
    "A 30 second launch video for operators",
    "Launch video, second try",
  ]);
  expect(attaching.seen.artifacts).toHaveLength(2);
  expect(seen.runs).toHaveLength(2);
});

test("after a media refusal a changed workflow starts a new task (#442)", async ({ page }) => {
  const { seen } = await refuseThenStartAfter(
    page,
    async (target) => {
      await choose(target, { label: "Written content" });
    },
    1,
  );
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks).toHaveLength(2);
  expect(
    seen.runs.map((started) => (started.body as { presetId: string }).presetId),
  ).toEqual(["video-factory", "content-factory"]);
});

const startBranch = "feature/start-here";
const branchProfileId = "00000000-0000-4000-8000-000000000066";
const onboardingId = "00000000-0000-4000-8000-000000000067";

const onboarding = (status: string, profile: string | null) => ({
  id: onboardingId,
  repositoryId,
  jobId: "00000000-0000-4000-8000-000000000068",
  status,
  profileId: profile,
  observationId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

async function mockBranches(page: Page) {
  await page.route("**/v1/agent-defaults/options*", (route) =>
    route.fulfill({
      json: {
        items: [{
          agentId: "00000000-0000-4000-8000-000000000411",
          name: "Codex",
          state: "ready",
          answersChat: false,
        }],
        nextCursor: null,
      },
    }));
  await page.route(
    "**/v1/workers?*",
    (route) => route.fulfill({ json: { items: [worker()], nextCursor: null } }),
  );
  await page.route(
    `**/v1/repositories/${repositoryId}/branches*`,
    (route) =>
      route.fulfill({
        json: {
          items: [
            { name: "main", isDefault: true, committedAt: null },
            {
              name: startBranch,
              isDefault: false,
              committedAt: "2026-01-02T00:00:00.000Z",
            },
          ],
          nextCursor: null,
        },
      }),
  );
}

test("a start branch is checked, then the task and run use its profile", async ({ page }) => {
  const seen = await mockComposer(page);
  await mockBranches(page);
  const started: unknown[] = [];
  let reads = 0;
  await page.route(
    `**/v1/repositories/${repositoryId}/onboarding-runs`,
    (route) => {
      started.push(route.request().postDataJSON());
      return route.fulfill({
        status: 202,
        json: onboarding("queued", null),
      });
    },
  );
  await page.route(`**/v1/repository-onboardings/${onboardingId}`, (route) => {
    reads += 1;
    return route.fulfill({
      json: reads < 2
        ? onboarding("running", null)
        : onboarding("completed", branchProfileId),
    });
  });
  await page.goto("/tasks/new");
  await fill(page);
  const branch = page.getByRole("combobox", { name: "Branch" });
  await expect(branch).toHaveValue("");
  await expect(branch.getByRole("option", { name: "main (default)" }))
    .toBeAttached();
  await page.mouse.move(5, 5);
  await still(page, "task-composer-branch-default");
  await branch.selectOption(startBranch);
  await page.mouse.move(5, 5);
  await still(page, "task-composer-branch-chosen");
  await field.start(page).click();
  await expect(
    page.getByText(`Checking ${startBranch} before the task starts...`),
  )
    .toBeVisible();
  await still(page, "task-composer-branch-checking");
  await expect.poll(() => seen.runs.length).toBe(1);
  expect(started).toEqual([{ branch: startBranch }]);
  expect(seen.tasks[0].body).toMatchObject({
    repositoryId,
    repositoryProfileId: branchProfileId,
  });
  expect(seen.runs[0].body).toMatchObject({
    repositoryProfileId: branchProfileId,
  });
});

test("a branch that was deleted is refused in plain words and nothing is created", async ({ page }) => {
  const seen = await mockComposer(page);
  await mockBranches(page);
  await page.route(
    `**/v1/repositories/${repositoryId}/onboarding-runs`,
    (route) =>
      route.fulfill({
        status: 409,
        contentType: "application/problem+json",
        json: { ...problem(409, "STATE_CONFLICT"), reason: "branch_not_found" },
      }),
  );
  await page.goto("/tasks/new");
  await fill(page);
  await page.getByRole("combobox", { name: "Branch" }).selectOption(
    startBranch,
  );
  await field.start(page).click();
  await expect(
    page.getByRole("alert").filter({
      hasText:
        `${startBranch} no longer exists on GitHub. Pick another branch.`,
    }),
  ).toBeVisible();
  await page.mouse.move(5, 5);
  await still(page, "task-composer-branch-refused");
  expect(seen.tasks).toHaveLength(0);
  expect(seen.runs).toHaveLength(0);
  await expect(field.start(page)).toBeEnabled();
});

test("a member who cannot inspect branches is told which branch was refused", async ({ page }) => {
  const seen = await mockComposer(page);
  await mockBranches(page);
  await page.route(
    `**/v1/repositories/${repositoryId}/onboarding-runs`,
    (route) =>
      route.fulfill({
        status: 403,
        contentType: "application/problem+json",
        json: problem(403, "AUTH_FORBIDDEN"),
      }),
  );
  await page.goto("/tasks/new");
  await fill(page);
  await page.getByRole("combobox", { name: "Branch" }).selectOption(
    startBranch,
  );
  await field.start(page).click();
  await expect(
    page.getByRole("alert").filter({
      hasText: `Only an admin can start a task from ${startBranch}.`,
    }),
  ).toBeVisible();
  expect(seen.tasks).toHaveLength(0);
});

const writeTestsSkillId = "00000000-0000-4000-8000-0000000000a1";
const writeTestsVersionId = "00000000-0000-4000-8000-0000000000a2";
const releaseNotesSkillId = "00000000-0000-4000-8000-0000000000a3";
const releaseNotesVersionId = "00000000-0000-4000-8000-0000000000a4";

const skillRow = (
  options: {
    id: string;
    versionId: string;
    slug: string;
    name: string;
    description: string;
    scope: "global" | "organization" | "personal";
    revision: number;
  },
) => ({
  id: options.id,
  sourceId: null,
  slug: options.slug,
  name: options.name,
  description: options.description,
  activeVersionId: options.versionId,
  activeRevision: options.revision,
  enabled: true,
  scope: options.scope,
  ownerPrincipalId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: 1,
  copiedFromSkillId: null,
  copiedFromVersionId: null,
});

async function mockSkills(page: Page) {
  await page.route("**/v1/skills?*", (route) =>
    route.fulfill({
      json: {
        items: [
          skillRow({
            id: writeTestsSkillId,
            versionId: writeTestsVersionId,
            slug: "write-tests",
            name: "Write tests",
            description: "Add tests that cover the change",
            scope: "organization",
            revision: 3,
          }),
          skillRow({
            id: releaseNotesSkillId,
            versionId: releaseNotesVersionId,
            slug: "release-notes",
            name: "Release notes",
            description: "Write release notes from merged work",
            scope: "global",
            revision: 5,
          }),
        ],
        nextCursor: null,
      },
    }));
}

async function startSkillPrompt(page: Page) {
  const seen = await mockComposer(page);
  await mockSkills(page);
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "fixed-coding");
  await field.description(page).click();
  return seen;
}

const LISTED_SELECT_STYLE = [
  ["height", "auto"],
  ["block-size", "auto"],
  ["max-block-size", "none"],
  ["width", "max-content"],
  ["max-width", "none"],
  ["padding-block", "8px"],
] as const;

const skillMenu = (page: Page) => page.getByRole("listbox", { name: "Skills" });

test("typing / lists the skills and Enter makes a chip that is sent as a reference", async ({ page }) => {
  const seen = await startSkillPrompt(page);
  const editor = field.description(page);
  await page.keyboard.type("Add a refund field, then /");
  await expect(skillMenu(page).getByRole("option")).toHaveCount(2);
  await expect(skillMenu(page).getByRole("option").first()).toContainText(
    "/write-testsAdd tests that cover the changeOrganization · v3",
  );
  await still(page, "composer-skills-menu");
  await page.keyboard.type("tests");
  await expect(skillMenu(page).getByRole("option")).toHaveCount(1);
  expect(
    (await new AxeBuilder({ page }).analyze()).violations.map((violation) => ({
      id: violation.id,
      targets: violation.nodes.map((node) => node.target),
    })),
  ).toEqual([]);
  await page.keyboard.press("Enter");
  await expect(skillMenu(page)).toBeHidden();
  await expect(
    editor.getByRole("img", { name: "Skill Write tests, version 3" }),
  )
    .toBeVisible();
  await page.keyboard.type("for the new field.");
  await still(page, "composer-skill-chip");
  await page.keyboard.type(" Keep [ref:1] as plain text.");
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toMatchObject({
    title: "Add a refund field, then /write-tests for the new field",
    description:
      "Add a refund field, then [ref:1] for the new field. Keep [ref\u200b:1] as plain text.",
    references: [{
      type: "skill",
      key: `${writeTestsSkillId}@${writeTestsVersionId}`,
    }],
  });
});

test("a slash inside a link or a path opens no menu, and Escape closes the one that is open", async ({ page }) => {
  await startSkillPrompt(page);
  await page.keyboard.type("Read https://example.com/docs and src/lib/");
  await expect(skillMenu(page)).toBeHidden();
  await page.keyboard.type(" then /");
  await expect(skillMenu(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(skillMenu(page)).toBeHidden();
  await expect(field.description(page)).toHaveText(
    "Read https://example.com/docs and src/lib/ then /",
  );
});

test("a skill added twice stays one chip, and Backspace selects a chip before it removes it", async ({ page }) => {
  const seen = await startSkillPrompt(page);
  const editor = field.description(page);
  await page.keyboard.type("/");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/");
  await expect(skillMenu(page).getByRole("option").first()).toContainText(
    "Added",
  );
  await page.keyboard.press("Escape");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(editor.getByRole("img")).toHaveCount(1);
  await expect(editor.locator("[data-selected]")).toHaveCount(1);
  await page.keyboard.press("Backspace");
  await expect(editor.getByRole("img")).toHaveCount(0);
  await page.keyboard.type("Fix the typo.");
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).not.toHaveProperty("references");
  expect(seen.tasks[0].body).toMatchObject({ description: "Fix the typo." });
});

const tagItems = {
  issue: {
    kind: "issue",
    type: "github.issue",
    key: "example/web#88",
    label: "Issue #88",
    title: "Dates show in UTC",
    state: "open",
    provider: "github",
    href: "https://github.com/example/web/issues/88",
    connected: true,
    id: null,
  },
  pullRequest: {
    kind: "pull_request",
    type: "github.pull_request",
    key: "example/web!219",
    label: "Pull request #219",
    title: "Handle partial refunds",
    state: "open",
    provider: "github",
    href: "https://github.com/example/web/pull/219",
    connected: true,
    id: null,
  },
  repository: {
    kind: "repository",
    type: "github.repository",
    key: "example/web",
    label: "example/web",
    title: null,
    state: null,
    provider: "github",
    href: "https://github.com/example/web",
    connected: true,
    id: null,
  },
  linear: {
    kind: "connection",
    type: null,
    key: "linear",
    label: "Linear",
    title: "Linear",
    state: "not_connected",
    provider: "linear",
    href: null,
    connected: false,
    id: null,
  },
  linearIssue: {
    kind: "issue",
    type: "linear.issue",
    key: "ENG-42",
    label: "Issue ENG-42",
    title: "Checkout fails on retry",
    state: "In Progress",
    provider: "linear",
    href: null,
    connected: true,
    id: null,
  },
  jiraIssue: {
    kind: "issue",
    type: "jira.issue",
    key: "PAY-9",
    label: "Issue PAY-9",
    title: "Refund email shows the wrong total",
    state: "To Do",
    provider: "jira",
    href: null,
    connected: true,
    id: null,
  },
  mcp: {
    kind: "mcp_server",
    type: "mcp.connection",
    key: "00000000-0000-4000-8000-0000000000d4",
    label: "Sentry errors",
    title: "Sentry errors",
    state: "enabled",
    provider: "mcp",
    href: null,
    connected: true,
    id: "00000000-0000-4000-8000-0000000000d4",
  },
  person: {
    kind: "person",
    type: null,
    key: "00000000-0000-4000-8000-0000000000b1",
    label: "Dana Lee",
    title: "Dana Lee",
    state: null,
    provider: "bakery",
    href: null,
    connected: true,
    id: "00000000-0000-4000-8000-0000000000b1",
  },
};

async function mockTags(
  page: Page,
  options: { mcp?: boolean; linear?: boolean; jira?: boolean } = {},
) {
  const queries: string[] = [];
  await page.route("**/v1/references/search*", (route) => {
    const query = new URL(route.request().url()).searchParams.get("query") ??
      "";
    queries.push(query);
    const keep = (item: { key: string; title: string | null }) =>
      (item.key + " " + (item.title ?? "")).toLowerCase().includes(
        query.toLowerCase(),
      );
    return route.fulfill({
      json: {
        groups: [
          {
            kind: "issue",
            items: [
              ...(options.linear ? [tagItems.linearIssue] : []),
              ...(options.jira ? [tagItems.jiraIssue] : []),
              tagItems.issue,
            ].filter(keep),
            nextCursor: null,
          },
          {
            kind: "pull_request",
            items: [tagItems.pullRequest].filter(keep),
            nextCursor: null,
          },
          {
            kind: "repository",
            items: [tagItems.repository].filter(keep),
            nextCursor: null,
          },
          {
            kind: "connection",
            items: [tagItems.linear].filter(keep),
            nextCursor: null,
          },
          {
            kind: "person",
            items: [tagItems.person].filter(keep),
            nextCursor: null,
          },
          ...(options.mcp
            ? [{
              kind: "mcp_server",
              items: [tagItems.mcp].filter(keep),
              nextCursor: null,
            }]
            : []),
        ],
      },
    });
  });
  return queries;
}

const tagMenu = (page: Page) =>
  page.getByRole("listbox", { name: "Things to tag" });

test("typing @ lists open issues, pull requests and repositories, and Enter makes a chip sent as a reference", async ({ page }) => {
  const queries = await mockTags(page);
  const seen = await startSkillPrompt(page);
  const editor = field.description(page);
  await page.keyboard.type("Fix @");
  await expect(tagMenu(page).getByRole("option")).toHaveCount(4);
  await expect(tagMenu(page).getByRole("option").first()).toContainText(
    "Issue #88Dates show in UTCexample/web",
  );
  await expect(tagMenu(page)).not.toContainText("Dana Lee");
  await still(page, "composer-tags-menu");
  await page.keyboard.type("dates");
  await expect(tagMenu(page).getByRole("option")).toHaveCount(1);
  expect(queries).toContain("dates");
  expect(
    (await new AxeBuilder({ page }).analyze()).violations.map((violation) => ({
      id: violation.id,
      targets: violation.nodes.map((node) => node.target),
    })),
  ).toEqual([]);
  await page.keyboard.press("Enter");
  await expect(tagMenu(page)).toBeHidden();
  await expect(
    editor.getByRole("img", {
      name: "GitHub issue #88, Dates show in UTC",
    }),
  ).toBeVisible();
  await page.keyboard.type("then /");
  await page.keyboard.press("Escape");
  await still(page, "composer-tag-chip");
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toMatchObject({
    description: "Fix [ref:1] then /",
    references: [{ type: "github.issue", key: "example/web#88" }],
  });
});

test("an unconnected provider stays in the @ list with Connect", async ({ page }) => {
  await mockTags(page);
  await startSkillPrompt(page);
  await page.keyboard.type("@lin");
  const row = tagMenu(page).getByRole("option");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("LinearNot connectedConnect");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/settings\/organization\/integrations/);
});

test("the same tag twice stays one chip", async ({ page }) => {
  await mockTags(page);
  await startSkillPrompt(page);
  await page.keyboard.type("@partial");
  await expect(tagMenu(page).getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await page.keyboard.type("@partial");
  await expect(tagMenu(page).getByRole("option").first()).toContainText(
    "Added",
  );
  await page.keyboard.press("Escape");
  await expect(field.description(page).getByRole("img")).toHaveCount(1);
});

const issueUrl = "https://github.com/example/web/issues/88";
const privateUrl = "https://github.com/acme/vault/pull/7";
const goneUrl = "https://github.com/example/web/issues/404";
const pullUrl = "https://github.com/example/web/pull/219";
const apiUrl = "https://github.com/example/api";
const linearUrl = "https://linear.app/example/issue/ENG-42/checkout-fails";
const lockedLinearUrl = "https://linear.app/example/issue/OPS-7/rotate-keys";
const jiraUrl = "https://example.atlassian.net/browse/PAY-9";
const apiRepositoryId = "00000000-0000-4000-8000-0000000000c5";

const resolveItems: Record<string, Record<string, unknown>> = {
  [issueUrl]: {
    status: "resolved",
    type: "github.issue",
    key: "example/web#88",
    label: "Issue #88",
    href: issueUrl,
    title: "Dates show in UTC",
    state: "open",
    reason: null,
  },
  [privateUrl]: {
    status: "no_access",
    type: "github.pull_request",
    key: "acme/vault!7",
    label: "Pull request #7",
    href: privateUrl,
    title: null,
    state: null,
    reason: "not_connected",
  },
  [pullUrl]: {
    status: "resolved",
    type: "github.pull_request",
    key: "example/web!219",
    label: "Pull request #219",
    href: pullUrl,
    title: "Handle partial refunds",
    state: "open",
    reason: null,
  },
  [apiUrl]: {
    status: "resolved",
    type: "github.repository",
    key: "example/api",
    label: "example/api",
    href: apiUrl,
    title: null,
    state: null,
    reason: null,
  },
  [linearUrl]: {
    status: "resolved",
    type: "linear.issue",
    key: "ENG-42",
    label: "Issue ENG-42",
    href: linearUrl,
    title: "Checkout fails on retry",
    state: "In Progress",
    reason: null,
  },
  [jiraUrl]: {
    status: "resolved",
    type: "jira.issue",
    key: "PAY-9",
    label: "Issue PAY-9",
    href: jiraUrl,
    title: "Refund email shows the wrong total",
    state: "To Do",
    reason: null,
  },
  [lockedLinearUrl]: {
    status: "no_access",
    type: "linear.issue",
    key: "OPS-7",
    label: "Issue OPS-7",
    href: lockedLinearUrl,
    title: null,
    state: null,
    reason: "not_connected",
  },
  [goneUrl]: {
    status: "not_found",
    type: "github.issue",
    key: "example/web#404",
    label: "Issue #404",
    href: goneUrl,
    title: null,
    state: null,
    reason: null,
  },
};

async function mockResolve(page: Page) {
  const asked: string[][] = [];
  let release: () => void = () => {};
  const held = new Promise<void>((done) => {
    release = done;
  });
  await page.route("**/v1/references/resolve", async (route) => {
    const body = route.request().postDataJSON() as { urls: string[] };
    asked.push(body.urls);
    await held;
    return route.fulfill({
      json: {
        items: body.urls.map((url) => ({ url, ...resolveItems[url] })),
      },
    });
  });
  return { asked, release };
}

async function pasteText(page: Page, text: string) {
  await page.evaluate((value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    globalThis.document.activeElement?.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      }),
    );
  }, text);
}

test("a pasted GitHub link becomes a chip that resolves to its title and is sent as a reference", async ({ page }) => {
  const resolving = await mockResolve(page);
  const seen = await startSkillPrompt(page);
  const editor = field.description(page);
  await pasteText(page, "See " + issueUrl + " now");
  await expect(
    editor.getByRole("button", {
      name: "Looking up github.com/example/web/issues/88",
    }),
  ).toBeVisible();
  await still(page, "composer-link-looking");
  resolving.release();
  const chip = editor.getByRole("button", {
    name: "GitHub issue #88, Dates show in UTC",
  });
  await expect(chip).toBeVisible();
  expect(resolving.asked).toEqual([[issueUrl]]);
  await expect(
    page.getByText("Turned the link into a reference."),
  ).toBeVisible();
  await still(page, "composer-link-resolved");
  await chip.click();
  const card = page.getByRole("dialog", {
    name: "GitHub issue #88, Dates show in UTC",
  });
  await expect(card).toContainText("What the agent gets");
  await expect(card).toContainText("Open · example/web");
  await expect(card.getByRole("link", { name: "Open in GitHub" }))
    .toHaveAttribute(
      "href",
      issueUrl,
    );
  expect(
    (await new AxeBuilder({ page }).analyze()).violations.map((violation) => ({
      id: violation.id,
      targets: violation.nodes.map((node) => node.target),
    })),
  ).toEqual([]);
  await still(page, "composer-link-card");
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toMatchObject({
    description: "See [ref:1] now",
    references: [{ type: "github.issue", key: "example/web#88" }],
  });
});

test("a pasted repository link becomes a chip with the repository name and its service icon", async ({ page }) => {
  await wideWindow(page);
  const resolving = await mockResolve(page);
  await startSkillPrompt(page);
  const editor = field.description(page);
  await pasteText(page, apiUrl);
  resolving.release();
  const chip = editor.getByRole("button", {
    name: "GitHub repository example/api",
  });
  await expect(chip).toContainText("example/api");
  await expect(chip.locator("svg")).toHaveCount(1);
  await chip.click();
  const card = page.getByRole("dialog", {
    name: "GitHub repository example/api",
  });
  await expect(card.getByRole("link", { name: "Open in GitHub" }))
    .toHaveAttribute("href", apiUrl);
  await still(page, "composer-link-repository");
});

test("a link that cannot be read stays a link and does not block Start task", async ({ page }) => {
  const resolving = await mockResolve(page);
  const seen = await startSkillPrompt(page);
  const editor = field.description(page);
  await pasteText(page, privateUrl + " " + goneUrl);
  resolving.release();
  await expect(
    editor.getByRole("button", {
      name: "GitHub pull request acme/vault!7, no access",
    }),
  ).toBeVisible();
  await expect(
    editor.getByRole("button", {
      name: "GitHub issue example/web#404, not found",
    }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "2 references could not be read. The agent gets only the link.",
    ),
  ).toBeVisible();
  await still(page, "composer-link-problems");
  await editor.getByRole("button", { name: /no access/ }).click();
  const card = page.getByRole("dialog");
  await expect(card).toContainText("No connected GitHub account can see this.");
  await still(page, "composer-link-card-no-access");
  await page.keyboard.press("Escape");
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toMatchObject({
    description: privateUrl + " " + goneUrl,
  });
  expect(seen.tasks[0].body).not.toHaveProperty("references");
});

test("Keep as plain link turns the chip back into text and Remove deletes it", async ({ page }) => {
  const resolving = await mockResolve(page);
  await startSkillPrompt(page);
  const editor = field.description(page);
  resolving.release();
  await pasteText(page, issueUrl);
  const chip = editor.getByRole("button", {
    name: "GitHub issue #88, Dates show in UTC",
  });
  await chip.click();
  await page.getByRole("button", { name: "Keep as plain link" }).click();
  await expect(chip).toBeHidden();
  await expect(editor).toContainText(issueUrl);
  await editor.press("Control+a");
  await page.keyboard.press("Delete");
  await pasteText(page, issueUrl);
  await chip.click();
  await page.getByRole("button", { name: "Remove" }).click();
  await expect(chip).toBeHidden();
  await expect(editor).not.toContainText("github.com");
});

test("a chip goes after the issue picked with Start from an issue in sent references, so markers match", async ({ page }) => {
  const resolving = await mockResolve(page);
  resolving.release();
  const seen = await mockComposer(page);
  const issue = ticket({
    number: 88,
    title: "Dates show in UTC",
    body: "Show them in the reader's time zone.",
  });
  issue.snapshot.container.displayName = "example/web";
  await page.route(
    "**/v1/external-tickets?*",
    (route) => route.fulfill({ json: { items: [issue], nextCursor: null } }),
  );
  await mockSkills(page);
  await page.goto("/tasks/new");
  await form(page).getByText("Start from an issue", { exact: true }).click();
  await form(page).getByRole("button", { name: /^Use this issue: #88/ })
    .click();
  await field.description(page).click();
  await page.keyboard.press("Control+End");
  await pasteText(page, " " + pullUrl);
  await expect(
    field.description(page).getByRole("button", {
      name: "GitHub pull request #219, Handle partial refunds",
    }),
  ).toBeVisible();
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toMatchObject({
    description: "Show them in the reader's time zone. [ref:1]",
    references: [
      { type: "github.pull_request", key: "example/web!219" },
      { type: "github.issue", key: "example/web#88" },
    ],
  });
});

test("tagging another repository offers to work in it and sends that repository", async ({ page }) => {
  const resolving = await mockResolve(page);
  resolving.release();
  const apiRepository = {
    ...repository,
    id: apiRepositoryId,
    slug: "api",
    providerRepoId: "2",
    name: "api",
  };
  const seen = await mockComposer(page, {
    repositories: [repository, apiRepository],
  });
  await mockSkills(page);
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  await choose(page, "fixed-coding");
  await field.description(page).click();
  await pasteText(page, apiUrl);
  await expect(
    page.getByText("You tagged example/api, but the task changes example/web."),
  ).toBeVisible();
  await still(page, "composer-link-mismatch");
  await page.getByRole("button", { name: "Work in example/api" }).click();
  await expect(field.repository(page)).toHaveValue(apiRepositoryId);
  await expect(page.getByText("You tagged example/api")).toBeHidden();
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toMatchObject({
    repositoryId: apiRepositoryId,
    references: [{ type: "github.repository", key: "example/api" }],
  });
});

test("when the lookup fails the chip stops spinning and is still sent as a reference", async ({ page }) => {
  await page.route("**/v1/references/resolve", (route) =>
    route.fulfill({
      status: 500,
      json: { type: "about:blank", title: "Lookup failed", status: 500 },
    }));
  const seen = await startSkillPrompt(page);
  const editor = field.description(page);
  await pasteText(page, issueUrl);
  const chip = editor.getByRole("button", { name: /^GitHub issue #88/ });
  await expect(chip).toBeVisible();
  await expect(chip).toContainText("Issue #88");
  await chip.click();
  await expect(page.getByRole("dialog")).toContainText(
    "GitHub did not answer.",
  );
  await page.keyboard.press("Escape");
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toMatchObject({
    description: "[ref:1]",
    references: [{ type: "github.issue", key: "example/web#88" }],
  });
});

test("an MCP server in the @ list becomes a chip that is sent as a connection reference", async ({ page }) => {
  await mockTags(page, { mcp: true });
  const seen = await startSkillPrompt(page);
  await page.keyboard.type("Check @sent");
  await expect(tagMenu(page).getByRole("option")).toHaveCount(1);
  await expect(tagMenu(page)).toContainText("MCP servers");
  await expect(tagMenu(page).getByRole("option")).toContainText(
    "Sentry errors",
  );
  await still(page, "composer-mcp-menu");
  await page.keyboard.press("Enter");
  const chip = field.description(page).getByRole("button", {
    name: "MCP server Sentry errors",
  });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(page.getByRole("dialog")).toContainText(
    "Connected to this task. The agent can use this server's tools while it works on the task.",
  );
  await still(page, "composer-mcp-card");
  await page.keyboard.press("Escape");
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toMatchObject({
    description: "Check [ref:1] ",
    references: [{
      type: "mcp.connection",
      key: "00000000-0000-4000-8000-0000000000d4",
    }],
  });
});

test("a Linear issue in the @ list becomes a chip that is sent as a Linear reference", async ({ page }) => {
  await mockTags(page, { linear: true });
  const seen = await startSkillPrompt(page);
  await page.keyboard.type("Fix @checkout");
  await expect(tagMenu(page).getByRole("option")).toHaveCount(1);
  await expect(tagMenu(page).getByRole("option")).toContainText(
    "Issue ENG-42Checkout fails on retry",
  );
  await still(page, "composer-linear-menu");
  await page.keyboard.press("Enter");
  await expect(
    field.description(page).getByRole("img", {
      name: "Linear issue ENG-42, Checkout fails on retry",
    }),
  ).toBeVisible();
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toMatchObject({
    description: "Fix [ref:1] ",
    references: [{ type: "linear.issue", key: "ENG-42" }],
  });
});

test("a pasted Linear link becomes a chip that resolves and opens in Linear", async ({ page }) => {
  const resolving = await mockResolve(page);
  const seen = await startSkillPrompt(page);
  const editor = field.description(page);
  await pasteText(page, "See " + linearUrl);
  await expect(
    editor.getByRole("button", {
      name: "Looking up linear.app/example/issue/ENG-42/checkout-fails",
    }),
  ).toBeVisible();
  resolving.release();
  const chip = editor.getByRole("button", {
    name: "Linear issue ENG-42, Checkout fails on retry",
  });
  await expect(chip).toBeVisible();
  expect(resolving.asked).toEqual([[linearUrl]]);
  await still(page, "composer-linear-resolved");
  await chip.click();
  const card = page.getByRole("dialog");
  await expect(card).toContainText("Linear issue");
  await expect(card).toContainText("In Progress");
  await expect(card.getByRole("link", { name: "Open in Linear" }))
    .toHaveAttribute("href", linearUrl);
  expect(
    (await new AxeBuilder({ page }).analyze()).violations.map((violation) =>
      violation.id
    ),
  ).toEqual([]);
  await still(page, "composer-linear-card");
  await page.keyboard.press("Escape");
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toMatchObject({
    description: "See [ref:1]",
    references: [{ type: "linear.issue", key: "ENG-42" }],
  });
});

test("a Linear link the workspace cannot read stays a link and says which account is missing", async ({ page }) => {
  const resolving = await mockResolve(page);
  const seen = await startSkillPrompt(page);
  const editor = field.description(page);
  await pasteText(page, lockedLinearUrl);
  resolving.release();
  const chip = editor.getByRole("button", {
    name: "Linear issue OPS-7, no access",
  });
  await expect(chip).toBeVisible();
  await still(page, "composer-linear-problem");
  await chip.click();
  await expect(page.getByRole("dialog")).toContainText(
    "No connected Linear account can see this.",
  );
  await still(page, "composer-linear-no-access");
  await page.keyboard.press("Escape");
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toMatchObject({ description: lockedLinearUrl });
  expect(seen.tasks[0].body).not.toHaveProperty("references");
});

test("a Jira issue in the @ list becomes a chip that is sent as a Jira reference", async ({ page }) => {
  await mockTags(page, { jira: true });
  const seen = await startSkillPrompt(page);
  await page.keyboard.type("Fix @PAY-9");
  await expect(tagMenu(page).getByRole("option")).toHaveCount(1);
  await expect(tagMenu(page).getByRole("option")).toContainText(
    "Issue PAY-9Refund email shows the wrong total",
  );
  await still(page, "composer-jira-menu");
  await page.keyboard.press("Enter");
  await expect(
    field.description(page).getByRole("img", {
      name: "Jira issue PAY-9, Refund email shows the wrong total",
    }),
  ).toBeVisible();
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toMatchObject({
    description: "Fix [ref:1] ",
    references: [{ type: "jira.issue", key: "PAY-9" }],
  });
});

test("a pasted Jira link becomes a chip that resolves and opens in Jira", async ({ page }) => {
  const resolving = await mockResolve(page);
  const seen = await startSkillPrompt(page);
  const editor = field.description(page);
  await pasteText(page, "See " + jiraUrl);
  await expect(
    editor.getByRole("button", {
      name: "Looking up example.atlassian.net/browse/PAY-9",
    }),
  ).toBeVisible();
  resolving.release();
  const chip = editor.getByRole("button", {
    name: "Jira issue PAY-9, Refund email shows the wrong total",
  });
  await expect(chip).toBeVisible();
  expect(resolving.asked).toEqual([[jiraUrl]]);
  await still(page, "composer-jira-resolved");
  await chip.click();
  const card = page.getByRole("dialog");
  await expect(card).toContainText("Jira issue");
  await expect(card).toContainText("To Do");
  await expect(card.getByRole("link", { name: "Open in Jira" }))
    .toHaveAttribute("href", jiraUrl);
  expect(
    (await new AxeBuilder({ page }).analyze()).violations.map((violation) =>
      violation.id
    ),
  ).toEqual([]);
  await still(page, "composer-jira-card");
  await page.keyboard.press("Escape");
  await field.start(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(seen.tasks[0].body).toMatchObject({
    description: "See [ref:1]",
    references: [{ type: "jira.issue", key: "PAY-9" }],
  });
});

test("a 5 MB paste keeps the page answering and says how much of it was added", async ({ page }) => {
  await startSkillPrompt(page);
  const editor = field.description(page);
  const huge = ("x".repeat(99) + "\n").repeat(52_429);
  await pasteText(page, huge);
  const notice = page.getByText(
    "Only the first 20,000 characters were added. Your paste had 5,242,900. To send more, put it in a file and attach it.",
  );
  await expect(notice).toBeVisible();
  await expect(notice.locator("..")).toHaveAttribute("data-tone", "warning");
  await still(page, "composer-paste-cut", undefined, { scrollTo: notice });
  const before = Date.now();
  await field.budget(page).click({ timeout: 1_000 });
  expect(Date.now() - before).toBeLessThan(1_000);
  expect(
    await editor.evaluate((element) => element.textContent?.length ?? 0),
  ).toBeLessThanOrEqual(20_000);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()!.width);
  await editor.click();
  await page.keyboard.type("y");
  await expect(notice).toBeHidden();
});

test("Use in Saved workflows sets the composer's workflow", async ({ page }) => {
  await mockComposer(page, { presets: WITH_DELIVER });
  await page.goto("/tasks/new");
  await field.repository(page).selectOption(repositoryId);
  const saved = page.getByRole("region", {
    name: "Saved workflows",
    exact: true,
  });
  const trigger = saved.getByRole("button", { name: "Saved workflows" });
  if (await trigger.count() > 0) await trigger.click();
  await saved.getByRole("button", { name: "Use Deliver: small change" })
    .click();
  await openMore(page);
  await expect(field.preset(page)).toHaveValue("deliver-oneshot");
});

test("a machine taking runs on a late heartbeat counts as online in the composer", async ({ page }) => {
  await mockComposer(page);
  await page.route("**/v1/workers?*", (route) =>
    route.fulfill({
      json: {
        items: [{ ...worker(), connectivity: "stale", activeAttemptCount: 1 }],
        nextCursor: null,
      },
    }));
  await page.goto("/tasks/new");
  await fill(page);
  await expect(page.getByText(/\(1 is online\)/)).toBeVisible();
  await expect(page.getByText("No machine is online, so this task will wait."))
    .toHaveCount(0);
  await expect(
    page.getByRole("combobox", { name: "Machine" }).getByRole("option", {
      name: /^touch-target-host/,
    }),
  ).toBeEnabled();
});

test("with no connected machine the composer says no machine is online", async ({ page }) => {
  await mockComposer(page);
  await page.route("**/v1/workers?*", (route) =>
    route.fulfill({
      json: {
        items: [{ ...worker("offline"), connectivity: "offline" }],
        nextCursor: null,
      },
    }));
  await page.goto("/tasks/new");
  await fill(page);
  await expect(page.getByText(/No machine is online, so this task will wait\./))
    .toBeVisible();
});
