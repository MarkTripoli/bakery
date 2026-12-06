import { expect, type Page, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { definition, libraryFixture, uuid } from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

const WORKFLOW = definition(10, "Plan with a team", {
  activeVersionId: uuid(1001),
});
const PAGE = `/library/workflows/${WORKFLOW.id}`;
const TEAM = {
  id: "team",
  route: {
    entry: "writer",
    seats: [
      {
        step: { id: "writer", name: "Writer", uses: "harness.implement" },
        handsTo: ["reviewer"],
      },
      {
        step: { id: "reviewer", name: "Reviewer", uses: "review.independent" },
        handsTo: [],
      },
    ],
    exits: ["done"],
  },
};
const LONG =
  "Refunds over 500 euros need a second approval from the finance team before they are paid, and the approval has to be recorded on the ticket with the approver's name. Partial refunds follow the same rule once their total passes the limit.";

const entry = (n: number, over: Record<string, unknown> = {}) => ({
  id: uuid(2000 + n),
  seat: "team.writer",
  revision: 1,
  body: n === 1 ? LONG : `Lesson ${n}: name the release in the first line.`,
  sourceArtifactId: uuid(3000 + n),
  sourceArtifactVersionId: uuid(4000 + n),
  sourceRevision: "3",
  sourceRunId: uuid(5000),
  sourceStepKey: "team.writer",
  promotedByRunId: null,
  supersedesId: null,
  createdAt: "2026-01-01T10:00:00.000Z",
  source: {
    state: "available",
    taskId: uuid(12),
    artifactName: "plan.md",
    versionNumber: 3,
  },
  run: { number: 12, stepName: "Review", stepId: uuid(21) },
  ...over,
});

type Memory = {
  writer: readonly ReturnType<typeof entry>[];
  total?: number;
  failures?: number;
  asked: string[];
};

async function open(page: Page, memory: Memory, path = PAGE) {
  await libraryFixture(page, {
    workflows: [{ ...WORKFLOW }],
    versions: [{
      id: uuid(1001),
      workflowId: WORKFLOW.id,
      revision: 1,
      status: "published",
      steps: [],
      spec: [{ id: "brief", uses: "task.brief" }, TEAM],
    }],
  });
  await page.route(
    (url) => /\/seats\/[^/]+\/memory$/.test(url.pathname),
    (route) => {
      const url = new URL(route.request().url());
      const seat = decodeURIComponent(url.pathname.split("/").at(-2)!);
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const from = Number(url.searchParams.get("cursor") ?? 0);
      memory.asked.push(`${seat} ${limit} ${from}`);
      if (limit > 1 && (memory.failures ?? 0) > 0) {
        memory.failures! -= 1;
        return route.fulfill({
          status: 500,
          contentType: "application/problem+json",
          body: JSON.stringify({
            type: "https://bakery.example/problems/test",
            title: "INTERNAL_ERROR",
            detail: "INTERNAL_ERROR",
            status: 500,
            code: "INTERNAL_ERROR",
            retryable: false,
            requestId: crypto.randomUUID(),
            traceId: crypto.randomUUID(),
          }),
        });
      }
      const all = seat === "team.writer" ? memory.writer : [];
      return route.fulfill({
        json: {
          items: all.slice(from, from + limit),
          nextCursor: from + limit < all.length ? String(from + limit) : null,
          totalCurrent: seat === "team.writer" ? memory.total ?? all.length : 0,
          totalRetired: 0,
          maxCurrent: 100,
        },
      });
    },
  );
  await page.goto(path);
}

const section = (page: Page) => page.getByTestId("workflow-seat-memory");
const rows = (page: Page) => section(page).locator("[data-memory-entry]");
const picker = (page: Page) =>
  section(page).getByRole("combobox", { name: "Seat", exact: true });
const many = (count: number) =>
  Array.from({ length: count }, (_, index) => entry(index + 1));

test.describe("seat memory on the workflow page (#423)", () => {
  test("shows what the first seat with entries remembers and where it came from", async ({ page }) => {
    const memory: Memory = { writer: many(3), asked: [] };
    await open(page, memory);
    await expect(picker(page)).toHaveValue("team.writer");
    await expect(picker(page).locator("option")).toHaveText([
      "Writer (3)",
      "Reviewer (0)",
    ]);
    await expect(section(page)).toContainText("3 of 100 entries");
    await expect(rows(page)).toHaveCount(3);
    const first = rows(page).first();
    await expect(first.getByRole("link", { name: "plan.md, version 3" }))
      .toHaveAttribute(
        "href",
        `/tasks/${uuid(12)}/artifacts/${uuid(3001)}?version=${uuid(4001)}`,
      );
    await expect(first.getByRole("link", { name: "Run 12 · Review" }))
      .toBeVisible();
    await expect(first.locator("time")).toHaveAttribute("title", /2026/);
    await first.getByRole("button", { name: /^Show all/ }).click();
    await expect(first.getByRole("button", { name: "Show less" }))
      .toHaveAttribute("aria-expanded", "true");
    await expect(section(page)).not.toContainText("Memory is full");
    await still(page, "seat-memory", section(page));
    const results = await new AxeBuilder({ page })
      .include('[data-testid="workflow-seat-memory"]').analyze();
    expect(results.violations).toEqual([]);
    await page.waitForLoadState("networkidle");
    expect([...memory.asked].sort()).toEqual([
      "team.reviewer 1 0",
      "team.writer 1 0",
      "team.writer 20 0",
    ]);
  });

  test("a seat with no memory shows one sentence", async ({ page }) => {
    await open(page, { writer: many(2), asked: [] });
    await picker(page).selectOption("team.reviewer");
    await expect(page).toHaveURL(/seat=team\.reviewer/);
    await expect(section(page)).toContainText(
      "No memory yet. When a run records something for this seat, it shows here and later runs get it.",
    );
    await expect(rows(page)).toHaveCount(0);
    await still(page, "seat-memory-empty", section(page));
  });

  test("a full memory says so and loads twenty at a time", async ({ page }) => {
    await open(page, { writer: many(25), total: 100, asked: [] });
    await expect(section(page)).toContainText(
      "Memory is full. Each new entry replaces the oldest.",
    );
    await expect(rows(page)).toHaveCount(20);
    await section(page).getByRole("button", { name: "Show more" }).click();
    await expect(rows(page)).toHaveCount(25);
    await expect(section(page).getByRole("button", { name: "Show more" }))
      .toHaveCount(0);
  });

  test("a link with a seat opens that seat and scrolls to the section", async ({ page }) => {
    const memory = { writer: many(2), asked: [] };
    await open(page, memory, `${PAGE}?seat=team.reviewer`);
    await expect(picker(page)).toHaveValue("team.reviewer");
    await expect(section(page)).toContainText("No memory yet.");
    await expect(section(page)).toBeInViewport();
  });

  test("a failed read says so and can be tried again", async ({ page }) => {
    await open(page, { writer: many(1), failures: 1, asked: [] });
    await expect(section(page)).toContainText(
      "Seat memory could not be loaded.",
    );
    await section(page).getByRole("button", { name: "Try again" }).click();
    await expect(rows(page)).toHaveCount(1);
  });
});
