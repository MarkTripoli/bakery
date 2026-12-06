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
  run: { number: 12, stepName: "review", stepId: uuid(21) },
  ...over,
});

type Memory = {
  writer: readonly ReturnType<typeof entry>[];
  reviewer?: readonly ReturnType<typeof entry>[];
  hold?: Promise<void>;
  total?: number;
  failures?: number;
  retireFailures?: number;
  retired?: string[];
  retiredBefore?: number;
  asked: string[];
};

const problem = {
  type: "https://bakery.example/problems/test",
  title: "INTERNAL_ERROR",
  detail: "INTERNAL_ERROR",
  status: 500,
  code: "INTERNAL_ERROR",
  retryable: false,
};

async function open(
  page: Page,
  memory: Memory,
  path = PAGE,
  role: "admin" | "developer" = "admin",
) {
  memory.retired ??= [];
  await libraryFixture(page, {
    role,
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
    async (route) => {
      await memory.hold;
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
            ...problem,
            requestId: crypto.randomUUID(),
            traceId: crypto.randomUUID(),
          }),
        });
      }
      const writer = seat === "team.writer";
      const all = ((writer ? memory.writer : memory.reviewer) ?? [])
        .filter((item) => !memory.retired!.includes(item.id));
      return route.fulfill({
        json: {
          items: all.slice(from, from + limit),
          nextCursor: from + limit < all.length ? String(from + limit) : null,
          totalCurrent: writer && memory.total !== undefined
            ? memory.total - memory.retired!.length
            : all.length,
          totalRetired: writer
            ? (memory.retiredBefore ?? 0) + memory.retired!.length
            : 0,
          maxCurrent: 100,
        },
      });
    },
  );
  await page.route(
    (url) => /\/seats\/[^/]+\/memory\/[^/]+\/retire$/.test(url.pathname),
    (route) => {
      expect(route.request().method()).toBe("POST");
      const id = new URL(route.request().url()).pathname.split("/").at(-2)!;
      if ((memory.retireFailures ?? 0) > 0) {
        memory.retireFailures! -= 1;
        return route.fulfill({
          status: 500,
          contentType: "application/problem+json",
          body: JSON.stringify({
            ...problem,
            requestId: crypto.randomUUID(),
            traceId: crypto.randomUUID(),
          }),
        });
      }
      memory.retired!.push(id);
      const retired = [...memory.writer, ...memory.reviewer ?? []]
        .find((item) => item.id === id)!;
      return route.fulfill({
        json: {
          id,
          seat: retired.seat,
          retiredAt: "2026-01-02T10:00:00.000Z",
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
    await still(page, "seat-memory-collapsed", section(page));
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
    await still(page, "seat-memory-full", section(page));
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

  test("a team turn is named as the run page names it", async ({ page }) => {
    const writer = [
      entry(1, {
        run: { number: 12, stepName: "team@2.writer", stepId: uuid(21) },
      }),
    ];
    await open(page, { writer, asked: [] });
    await expect(
      rows(page).first().getByRole("link", {
        name: "Run 12 · Writer · turn 2",
      }),
    ).toBeVisible();
    await expect(section(page)).not.toContainText("@");
  });

  test("an entry whose source is hidden says why and shows no file", async ({ page }) => {
    const hidden = {
      body: null,
      source: {
        taskId: null,
        artifactName: null,
        versionNumber: null,
      },
      run: null,
    };
    const writer = [
      entry(1, {
        body: null,
        source: {
          state: "deleted",
          taskId: uuid(12),
          artifactName: null,
          versionNumber: null,
        },
      }),
      entry(2, { ...hidden, source: { ...hidden.source, state: "no_access" } }),
      entry(3, { ...hidden, source: { ...hidden.source, state: "unknown" } }),
    ];
    await open(page, { writer, asked: [] });
    await expect(rows(page).nth(0)).toContainText(
      "Hidden: the file it came from was deleted.",
    );
    await expect(rows(page).nth(1)).toContainText(
      "Hidden: you can't open the file it came from. Ask its owner for access.",
    );
    await expect(rows(page).nth(2)).toContainText(
      "Hidden: Bakery can't tell where this came from.",
    );
    for (const index of [0, 1, 2]) {
      await expect(rows(page).nth(index)).toContainText("Not available");
      await expect(
        rows(page).nth(index).getByRole("button", { name: "Retire" }),
      ).toBeVisible();
    }
    await expect(
      rows(page).nth(0).getByRole("link", { name: "Run 12 · Review" }),
    ).toBeVisible();
    await expect(rows(page).nth(1).getByRole("link")).toHaveCount(0);
    await still(page, "seat-memory-hidden", section(page));
  });

  test("retiring asks once, then the entry leaves and the count drops", async ({ page }) => {
    const memory: Memory = { writer: many(2), retireFailures: 1, asked: [] };
    await open(page, memory);
    const first = rows(page).first();
    await first.getByRole("button", { name: "Retire", exact: true }).click();
    await expect(first).toContainText("Later runs won't get this entry.");
    await expect(first.getByRole("button", { name: "Keep it" })).toBeFocused();
    await first.getByRole("button", { name: "Keep it" }).click();
    await expect(first).not.toContainText("Later runs won't get this entry.");
    await expect(first.getByRole("button", { name: "Retire", exact: true }))
      .toBeFocused();
    expect(memory.retired).toEqual([]);
    await first.getByRole("button", { name: "Retire", exact: true }).click();
    await still(page, "seat-memory-retire-ask", section(page));
    await first.getByRole("button", { name: "Retire entry" }).click();
    await expect(first).toContainText("Couldn't retire this entry. Try again.");
    await expect(rows(page)).toHaveCount(2);
    await still(page, "seat-memory-retire-failed", section(page));
    const reads = Promise.withResolvers<void>();
    memory.hold = reads.promise;
    await first.getByRole("button", { name: "Retire entry" }).click();
    await expect(rows(page)).toHaveCount(1);
    await expect(section(page)).toContainText("1 of 100 entries");
    reads.resolve();
    const done = section(page).getByRole("status").filter({
      hasText: "Entry retired. Later runs won't get it.",
    });
    await expect(done).toBeVisible();
    await expect(page.locator("#seat-memory-retired")).toBeFocused();
    await expect(picker(page).locator("option").first()).toHaveText(
      "Writer (1)",
    );
    await still(page, "seat-memory-retired", section(page));
    await rows(page).first().getByRole("button", {
      name: "Retire",
      exact: true,
    }).click();
    await rows(page).first().getByRole("button", { name: "Retire entry" })
      .click();
    await expect(section(page)).toContainText(
      "No entries in use. When a run records something for this seat, it shows here.",
    );
    await still(page, "seat-memory-all-retired", section(page));
  });

  test("retiring a seat's last entry keeps that seat on screen", async ({ page }) => {
    await open(page, {
      writer: many(1),
      reviewer: [entry(9, { seat: "team.reviewer" })],
      asked: [],
    });
    await expect(picker(page)).toHaveValue("team.writer");
    await rows(page).first().getByRole("button", {
      name: "Retire",
      exact: true,
    }).click();
    await rows(page).first().getByRole("button", { name: "Retire entry" })
      .click();
    await expect(section(page)).toContainText("No entries in use.");
    await expect(page.locator("#seat-memory-retired")).toBeFocused();
    await expect(picker(page).locator("option").first()).toHaveText(
      "Writer (0)",
    );
    await expect(picker(page)).toHaveValue("team.writer");
  });

  test("a seat whose entries were all retired earlier says none are in use", async ({ page }) => {
    await open(page, { writer: [], retiredBefore: 3, asked: [] });
    await expect(section(page)).toContainText("No entries in use.");
  });

  test("someone who can't edit the workflow sees no Retire control", async ({ page }) => {
    await open(page, { writer: many(2), asked: [] }, PAGE, "developer");
    await expect(rows(page)).toHaveCount(2);
    await expect(section(page).getByRole("button", { name: "Retire" }))
      .toHaveCount(0);
    await expect(section(page)).not.toContainText("Action");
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
