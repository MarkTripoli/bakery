import { expect, type Page, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import {
  MOCK_PRINCIPAL_ID,
  mockAuthenticatedSession,
  mockUserPreferences,
} from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { problem } from "./helpers/artifact-page-fixture.ts";
import { still } from "./helpers/stills.ts";
import { fulfillTasks } from "./helpers/task-list-reads.ts";
import { deliveryFixture } from "./helpers/delivery-fixture.ts";
import { inboxFixture } from "./helpers/inbox-fixture.ts";

registerPageHealth(test);

const repositoryId = "00000000-0000-4000-8000-000000000005";
const idOf = (position: number) =>
  `00000000-0000-4000-8000-${String(position + 700).padStart(12, "0")}`;
const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

function listed(
  position: number,
  title: string,
  status: string,
  minutes: number,
  extra: Record<string, unknown> = {},
) {
  return {
    id: idOf(position),
    applicationId: "00000000-0000-4000-8000-000000000004",
    repositoryId,
    conversationId: "00000000-0000-4000-8000-000000000006",
    parentTaskId: null,
    title,
    description: "Persisted description",
    taskType: "feature",
    status,
    priority: 50,
    createdBy: MOCK_PRINCIPAL_ID,
    createdByName: "Sam Rivera",
    currentRunId: null,
    archivedAt: null,
    createdAt: minutesAgo(minutes),
    updatedAt: minutesAgo(minutes),
    version: 1,
    repositoryProfileId: null,
    repositoryProfileRevision: null,
    repositoryProfileDigest: null,
    observationId: null,
    observationDigest: null,
    baseSha: null,
    ...extra,
  };
}

const colleague = {
  createdBy: "00000000-0000-4000-8000-000000000099",
};
const tasks = [
  listed(0, "Add repository onboarding", "waiting_input", 2),
  listed(1, "Confirm error tracking provider", "failed", 15, colleague),
  listed(2, "Refine activity filters", "active", 4),
  listed(3, "Add webhook intake", "queued", 32, colleague),
  listed(4, "Improve empty state copy", "completed", 190),
  listed(5, "Preserve worker checkpoints", "canceled", 1600, { stopped: true }),
];

type Listed = (typeof tasks)[number];

async function mockList(page: Page, items: readonly Listed[] = tasks) {
  const requests: URL[] = [];
  await page.route("**/v1/tasks?*", (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const term = url.searchParams.get("search")?.toLowerCase();
    const mine = url.searchParams.get("creator") === "me";
    return fulfillTasks(
      route,
      items.filter((item) =>
        (!term || item.title.toLowerCase().includes(term)) &&
        (!mine || item.createdBy === MOCK_PRINCIPAL_ID)
      ),
    );
  });
  return requests;
}

const list = (page: Page) => page.getByTestId("task-list");
const row = (page: Page, title: string) =>
  list(page).getByRole("link", { name: title });
const search = (page: Page) =>
  page.getByRole("searchbox", { name: "Search tasks" });
const view = (page: Page, name: RegExp) =>
  list(page).getByRole("radio", { name });
const phone = (page: Page) => (page.viewportSize()?.width ?? 1280) <= 743;

const filter = (page: Page) =>
  list(page).getByRole("button", { name: /^Filter/ });
const mineBox = (page: Page) =>
  page.getByRole("checkbox", { name: "Only mine" });

async function onlyMine(page: Page) {
  if (!(await mineBox(page).isVisible())) await filter(page).click();
  await mineBox(page).click();
}

const ended = (page: Page) =>
  list(page).getByRole("button", { name: /^Ended \(/ });

async function chooseView(page: Page, name: string) {
  await list(page).getByRole("radiogroup", { name: "Show" })
    .getByText(new RegExp(`^${name}`)).click();
}

test.beforeEach(async ({ page }) => {
  await mockAuthenticatedSession(page);
  await page.route("**/v1/repositories?*", (route) =>
    route.fulfill({
      json: {
        items: [{
          id: repositoryId,
          applicationId: "00000000-0000-4000-8000-000000000004",
          slug: "web",
          integrationConnectionId: "00000000-0000-4000-8000-000000000007",
          providerRepoId: "1",
          owner: "example",
          name: "web",
          defaultBranch: "main",
          activeProfileId: null,
          archivedAt: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          version: 1,
        }],
        nextCursor: null,
      },
    }));
});

test("the list is grouped by what needs you, and each row is one link", async ({ page }) => {
  await mockList(page);
  await page.goto("/tasks");
  await expect(list(page).getByRole("heading", { level: 2 })).toHaveText([
    /^Needs you/,
    /^Working/,
    /^Ended \(2\)$/,
  ]);
  await expect(row(page, "Preserve worker checkpoints")).toHaveCount(0);
  await expect(ended(page)).toHaveAttribute("aria-expanded", "false");
  await ended(page).click();
  await expect(ended(page)).toHaveAttribute("aria-expanded", "true");
  await expect(row(page, "Add repository onboarding")).toContainText(
    "example/web",
  );
  await expect(row(page, "Add repository onboarding")).toContainText(
    "Started by you",
  );
  await expect(row(page, "Add repository onboarding")).toContainText(
    "Needs your answer",
  );
  await expect(row(page, "Confirm error tracking provider")).toContainText(
    "Sam Rivera",
  );
  await expect(row(page, "Add webhook intake")).toContainText(
    "Waiting for a free machine",
  );
  await expect(row(page, "Preserve worker checkpoints")).toContainText(
    "Stopped",
  );
  await expect(row(page, "Add repository onboarding")).toHaveAttribute(
    "href",
    `/tasks/${idOf(0)}`,
  );
  const sources = list(page).getByRole("navigation", {
    name: "Where tasks come from",
  });
  await expect(sources.getByRole("link")).toHaveCount(2);
  await expect(list(page).getByRole("link")).toHaveCount(tasks.length + 2);
  await expect(page.locator('[data-ui-component="inspectorPanel"]'))
    .toHaveCount(
      0,
    );
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await still(page, "tasks-list");
});

test("the repository filter reaches the server and the address", async ({ page }) => {
  const requests = await mockList(page);
  await page.goto("/tasks");
  await expect(row(page, "Add webhook intake")).toBeVisible();
  await filter(page).click();
  await page.getByLabel("Repository").selectOption({ label: "example/web" });
  await expect(page).toHaveURL(new RegExp(`repository=${repositoryId}`));
  await expect.poll(() => requests.at(-1)?.searchParams.get("repositoryId"))
    .toBe(repositoryId);
  await expect(filter(page)).toHaveText(/^Filter\s*1$/);
  await page.reload();
  await filter(page).click();
  await expect(page.getByLabel("Repository")).toHaveValue(repositoryId);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page).not.toHaveURL(/repository=/);
});

test("search, the view and Only mine reach the server and the address", async ({ page }) => {
  const requests = await mockList(page);
  await page.goto("/tasks");
  await expect(row(page, "Add webhook intake")).toBeVisible();
  await chooseView(page, "Working");
  await expect(page).toHaveURL(/view=working/);
  await expect(row(page, "Add repository onboarding")).toHaveCount(0);
  await onlyMine(page);
  await expect(page).toHaveURL(/mine=true/);
  await expect(row(page, "Add webhook intake")).toHaveCount(0);
  await expect.poll(() => requests.at(-1)?.searchParams.get("creator"))
    .toBe("me");
  await search(page).pressSequentially("activity");
  await expect(search(page)).toBeFocused();
  await expect(page).toHaveURL(/q=activity/);
  await expect.poll(() => requests.at(-1)?.searchParams.get("search"))
    .toBe("activity");
  const asLeft = async () => {
    await expect(row(page, "Refine activity filters")).toBeVisible();
    await expect(search(page)).toHaveValue("activity");
    await expect(view(page, /^Working/)).toBeChecked();
    await expect(filter(page)).toHaveText(/^Filter\s*1$/);
  };
  await page.reload();
  await asLeft();
  await page.route(
    `**/v1/tasks/${idOf(2)}`,
    (route) => route.fulfill({ json: tasks[2] }),
  );
  await row(page, "Refine activity filters").click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${idOf(2)}$`));
  await page.goBack();
  await asLeft();
});

test("no match says so, and clearing the search keeps the field", async ({ page }) => {
  await mockList(page);
  await page.goto("/tasks");
  await search(page).fill("zzz");
  await expect(list(page).getByText("No task matches “zzz”.")).toBeVisible();
  await still(page, "tasks-list-no-match");
  await search(page).fill("");
  await expect(row(page, "Add webhook intake")).toBeVisible();
  await expect(search(page)).toBeFocused();
});

test("an address the list does not understand is dropped", async ({ page }) => {
  await mockList(page);
  await page.goto(
    "/tasks?view=bogus&mine=perhaps&status=draft&repository=web&pages=%5B%22x%22%5D",
  );
  await expect(row(page, "Add webhook intake")).toBeVisible();
  await expect(page).not.toHaveURL(/view=|mine=|status=|repository=|pages=/);
});

test("the number of tasks shown is announced politely", async ({ page }) => {
  await mockList(page);
  await page.goto("/tasks");
  const announcement = list(page).getByText(/^\d+ tasks? shown$/);
  await expect(announcement).toHaveText("6 tasks shown");
  await chooseView(page, "Working");
  await expect(announcement).toHaveText("2 tasks shown");
});

test("the list says it is refreshing while a new filter loads", async ({ page }) => {
  let release: () => void = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/v1/tasks?*", async (route) => {
    if (new URL(route.request().url()).searchParams.get("creator") === "me") {
      await pending;
    }
    await fulfillTasks(route, tasks);
  });
  await page.goto("/tasks");
  await expect(row(page, "Add webhook intake")).toBeVisible();
  await onlyMine(page);
  await expect(list(page)).toHaveAttribute("aria-busy", "true");
  release();
  await expect(list(page)).not.toHaveAttribute("aria-busy", "true");
});

test("results stay while the list reconnects, then it settles", async ({ page, context }) => {
  let hold = false;
  let release: () => void = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/v1/tasks?*", async (route) => {
    if (hold) await pending;
    await fulfillTasks(route, tasks);
  });
  await page.goto("/tasks");
  await expect(row(page, "Add webhook intake")).toBeVisible();
  hold = true;
  await context.setOffline(true);
  await expect(list(page)).toContainText("You are offline");
  await context.setOffline(false);
  await expect(list(page)).toContainText("Reconnecting");
  await expect(row(page, "Add webhook intake")).toBeVisible();
  release();
  await expect(list(page)).not.toContainText("Reconnecting");
  await expect(row(page, "Add webhook intake")).toBeVisible();
});

test("Show older tasks reads the next page", async ({ page }) => {
  await page.route("**/v1/tasks?*", (route) => {
    const url = new URL(route.request().url());
    const older = url.searchParams.has("cursor");
    const done = url.searchParams.get("view") === "done";
    return route.fulfill({
      json: {
        items: done
          ? [older ? { ...tasks[4], id: idOf(9), title: "Older" } : tasks[4]]
          : [],
        nextCursor: done && !older ? "next" : null,
      },
    });
  });
  await page.goto("/tasks");
  await ended(page).click();
  await expect(row(page, "Improve empty state copy")).toBeVisible();
  await page.getByRole("button", { name: "Show older tasks" }).click();
  await expect(row(page, "Older")).toBeVisible();
  await expect(row(page, "Improve empty state copy")).toBeVisible();
  await expect(page.getByRole("button", { name: "Show older tasks" }))
    .toHaveCount(0);
});

test("with no tasks yet there is one New task button and nothing to filter", async ({ page }) => {
  await mockList(page, []);
  await page.goto("/tasks");
  await expect(list(page).getByText("No tasks yet")).toBeVisible();
  await expect(list(page).getByRole("button", { name: "New task" }))
    .toHaveCount(
      1,
    );
  await expect(search(page)).toHaveCount(0);
  await still(page, "tasks-list-first-use");
});

test("a refused, failed and offline read each say so", async ({ page, context }) => {
  let answer: "forbidden" | "error" | "items" = "forbidden";
  await page.route(
    "**/v1/tasks?*",
    (route) =>
      answer === "forbidden"
        ? route.fulfill(problem(403, "FORBIDDEN"))
        : answer === "error"
        ? route.fulfill({ status: 500, body: "unavailable" })
        : fulfillTasks(route, tasks),
  );
  await page.goto("/tasks");
  await expect(list(page)).toContainText("You don’t have access to Tasks");
  await expect(search(page)).toHaveCount(0);
  answer = "error";
  await page.reload();
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  await expect(retry).toBeVisible();
  answer = "items";
  await retry.click();
  await expect(row(page, "Add webhook intake")).toBeVisible();
  await context.setOffline(true);
  await expect(list(page)).toContainText("offline");
  await expect(row(page, "Add webhook intake")).toBeVisible();
  await context.setOffline(false);
});

test("a late answer to an old search cannot replace the current one", async ({ page }) => {
  let release: () => void = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let slow = 0;
  await page.route("**/v1/tasks?*", async (route) => {
    const term = new URL(route.request().url()).searchParams.get("search");
    if (term === "slow") {
      slow += 1;
      await pending;
    }
    await fulfillTasks(route, [{
      ...tasks[0],
      title: term === "slow" ? "Stale result" : "Current result",
    }]);
  });
  await page.goto("/tasks");
  await expect(row(page, "Current result")).toBeVisible();
  await search(page).fill("slow");
  await expect.poll(() => slow).toBeGreaterThan(0);
  await search(page).fill("fast");
  await expect(row(page, "Current result")).toBeVisible();
  release();
  await expect(row(page, "Stale result")).toHaveCount(0);
  await expect(search(page)).toHaveValue("fast");
});

test("the trailing slash opens the same list", async ({ page }) => {
  await mockList(page);
  await page.goto("/tasks/");
  await expect(row(page, "Add webhook intake")).toBeVisible();
});

test("the list returns to the same scroll position after Back", async ({ page }) => {
  const many = Array.from(
    { length: 25 },
    (_, position) => listed(position + 20, `Row ${position}`, "draft", 5),
  );
  await mockList(page, many);
  await page.route(
    /\/v1\/tasks\/00000000-0000-4000-8000-0000000007\d\d$/,
    (route) => route.fulfill({ json: many[14] }),
  );
  await page.goto("/tasks");
  await expect(row(page, "Row 0")).toBeVisible();
  await page.evaluate(() => globalThis.scrollTo(0, 400));
  await expect.poll(() => page.evaluate(() => globalThis.scrollY)).toBe(400);
  await row(page, "Row 14").click();
  await expect(page).toHaveURL(/\/tasks\/00000000-0000-4000-8000-/);
  await page.goBack();
  await expect(row(page, "Row 0")).toBeAttached();
  await expect.poll(() => page.evaluate(() => globalThis.scrollY))
    .toBeGreaterThan(300);
});

test("on a phone the controls and rows are large enough to press", async ({ page }) => {
  test.skip(!phone(page), "desktop pointers are fine");
  await mockList(page);
  await page.goto("/tasks");
  await expect(row(page, "Add webhook intake")).toBeVisible();
  await expect(search(page)).toBeVisible();
  const heights = await list(page).locator("a, input[type=search]")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().height)
    );
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
  expect(
    await page.evaluate(() =>
      document.documentElement.scrollWidth <=
        document.documentElement.clientWidth
    ),
  ).toBe(true);
});

for (const locale of ["en-XA", "ar-XB"]) {
  test(`the list fits a narrow dark ${locale} screen`, async ({ page }) => {
    await page.addInitScript((value) => {
      localStorage.setItem("bakery.theme.v1", "dark");
      Object.defineProperty(navigator, "languages", {
        configurable: true,
        value: [value],
      });
    }, locale);
    await mockUserPreferences(page, {
      theme: "dark",
      effectiveLocale: locale,
      direction: locale === "ar-XB" ? "rtl" : "ltr",
    });
    await page.setViewportSize({ width: 320, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockList(page);
    await page.goto("/tasks");
    await expect(row(page, "Add webhook intake")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute(
      "dir",
      locale === "ar-XB" ? "rtl" : "ltr",
    );
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(
      await page.evaluate(() =>
        document.documentElement.scrollWidth <=
          document.documentElement.clientWidth
      ),
    ).toBe(true);
  });
}

test("a view with no tasks shows its bare name, and one with tasks shows its count", async ({ page }) => {
  await mockList(page, [
    listed(0, "Add repository onboarding", "waiting_input", 2),
    listed(4, "Improve empty state copy", "completed", 190),
  ]);
  await page.goto("/tasks");
  await expect(view(page, /^Needs you/)).toHaveAccessibleName("Needs you 1");
  await expect(view(page, /^Working/)).toHaveAccessibleName("Working");
});

test.describe("page rails", () => {
  const rail = (page: Page, name: string) =>
    page.getByRole("region", { name, exact: true });
  const openOnPhone = async (page: Page, name: string) => {
    if (test.info().project.name !== "mobile") return;
    await rail(page, name).getByRole("button", { name, exact: true }).click();
  };
  const metricUrl = (metric: string) => (url: URL) =>
    url.pathname === "/v1/metrics" &&
    url.searchParams.get("metric") === metric;
  const failMetric = (
    page: Page,
    matcher: (url: URL) => boolean,
    status: number,
  ) =>
    page.route(
      matcher,
      (route) =>
        route.fulfill({
          status,
          contentType: "application/problem+json",
          json: problem(status, status === 403 ? "AUTH_FORBIDDEN" : "INTERNAL"),
        }),
    );

  test("This week shows delivered, merged and median from the metrics", async ({ page }) => {
    await deliveryFixture(page);
    await mockList(page);
    await page.goto("/tasks");
    await openOnPhone(page, "This week");
    const week = rail(page, "This week");
    await expect(week.getByText("Tasks delivered")).toBeVisible();
    await expect(week.getByText("Pull requests merged")).toBeVisible();
    await expect(week.getByText("Median time to deliver")).toBeVisible();
  });

  test("This week says so when nothing was measured", async ({ page }) => {
    await deliveryFixture(page, { nothingMeasured: true, merged: 0, runs: 0 });
    await mockList(page);
    await page.goto("/tasks");
    await openOnPhone(page, "This week");
    await expect(
      rail(page, "This week").getByText("Nothing delivered this week yet."),
    )
      .toBeVisible();
  });

  test("This week shows a busy placeholder while the metrics load", async ({ page }) => {
    await deliveryFixture(page);
    await mockList(page);
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    await page.route("**/v1/metrics?*", async (route) => {
      await held;
      await route.fallback();
    });
    await page.goto("/tasks");
    await openOnPhone(page, "This week");
    await expect(rail(page, "This week").locator("[aria-busy=true]"))
      .toBeVisible();
    release();
    await expect(rail(page, "This week").getByText("Tasks delivered"))
      .toBeVisible();
  });

  test("one failed metric shows the error, and Try again loads it", async ({ page }) => {
    await deliveryFixture(page);
    await mockList(page);
    const merged = metricUrl("prs.merged");
    await failMetric(page, merged, 500);
    await page.goto("/tasks");
    await openOnPhone(page, "This week");
    const week = rail(page, "This week");
    await expect(week.getByText("Bakery couldn't load this.")).toBeVisible();
    await page.unroute(merged);
    await week.getByRole("button", { name: "Try again: This week" }).click();
    await expect(week.getByText("Pull requests merged")).toBeVisible();
  });

  test("a refused metric says access is missing, with no Try again", async ({ page }) => {
    await deliveryFixture(page);
    await mockList(page);
    await failMetric(page, metricUrl("tasks.leadTimeHours"), 403);
    await page.goto("/tasks");
    await openOnPhone(page, "This week");
    const week = rail(page, "This week");
    await expect(week.getByText("You don't have access to this."))
      .toBeVisible();
    await expect(week.getByRole("button", { name: "Try again" })).toHaveCount(
      0,
    );
  });

  test("the rail is left out on first use and when the list fails", async ({ page }) => {
    await deliveryFixture(page);
    await mockList(page, []);
    await page.goto("/tasks");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(rail(page, "This week")).toHaveCount(0);
    await page.unroute("**/v1/tasks?*");
    await page.route("**/v1/tasks?*", (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/problem+json",
        json: problem(500, "INTERNAL"),
      }));
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(rail(page, "This week")).toHaveCount(0);
  });

  test("on a phone each rail is a folded card that opens", async ({ page }) => {
    test.skip(test.info().project.name !== "mobile", "phone only");
    await deliveryFixture(page);
    await mockList(page);
    await page.goto("/tasks");
    const trigger = rail(page, "This week").getByRole("button", {
      name: "This week",
    });
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByText("Tasks delivered")).toBeHidden();
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText("Tasks delivered")).toBeVisible();
  });

  test("the inbox rails list running tasks and link answered rows", async ({ page }) => {
    await inboxFixture(page);
    await mockList(page);
    await page.goto("/notifications");
    await openOnPhone(page, "Running on their own");
    await openOnPhone(page, "Recently answered");
    const running = rail(page, "Running on their own");
    await expect(running.getByRole("link", { name: "Refine activity filters" }))
      .toBeVisible();
    await expect(running.getByText(/^Started /).first()).toBeVisible();
    const answered = rail(page, "Recently answered");
    await expect(answered.getByRole("link", { name: "Task 4" }))
      .toHaveAttribute("href", /\/notifications\?open=/);
    await expect(answered.getByRole("link", { name: "See all in Inbox" }))
      .toBeVisible();
  });
});
