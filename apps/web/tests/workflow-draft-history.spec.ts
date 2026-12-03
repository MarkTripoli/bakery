import { expect, type Page, test } from "@playwright/test";
import { MOCK_ORGANIZATION_ID } from "./helpers/mock-session.ts";
import {
  definition,
  type DraftRevisionRow,
  libraryFixture,
  type Options,
  uuid,
} from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";
import { goOffline } from "./helpers/go-offline.ts";

registerPageHealth(test);

const WORKFLOW = definition(10, "Release train", { activeVersionId: null });
const EDIT = `/library/workflows/${WORKFLOW.id}/edit`;
const DANA = uuid(2000);
const RESEARCH = { id: "research", uses: "rpi.research" };
const IMPLEMENT = { id: "implement", uses: "harness.implement" };
const REVIEW = { id: "review", uses: "review.independent" };
const STEPS = [RESEARCH, IMPLEMENT, REVIEW];
const REVISIONS: DraftRevisionRow[] = [
  {
    id: uuid(3002),
    steps: [RESEARCH, IMPLEMENT],
    replacedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    replacedBy: DANA,
  },
  {
    id: uuid(3001),
    steps: [RESEARCH],
    replacedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    replacedBy: DANA,
  },
];

async function open(
  page: Page,
  options: Pick<Options, "revisions" | "undo" | "versions"> = {
    revisions: REVISIONS,
  },
) {
  const seen = await libraryFixture(page, {
    workflows: [{ ...WORKFLOW }],
    versions: [{
      id: uuid(1001),
      workflowId: WORKFLOW.id,
      revision: 1,
      status: "draft",
      steps: STEPS,
    }],
    ...options,
  });
  await page.route(
    (url) => url.pathname.endsWith("/memberships"),
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: [{
            id: DANA.replace(/^./, "a"),
            organizationId: MOCK_ORGANIZATION_ID,
            principalId: DANA,
            displayName: "Dana Okafor",
            role: "developer",
            status: "active",
            joinedAt: "2026-01-01T00:00:00.000Z",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            version: 1,
          }],
          nextCursor: null,
        }),
      }),
  );
  await page.goto(EDIT);
  await expect(page.locator("[data-card='research']")).toBeVisible();
  return seen;
}

const panel = (page: Page) =>
  page.getByRole("complementary", { name: "Draft history" });
const history = {
  click: async (page: Page) => {
    if ((page.viewportSize()?.width ?? 0) < 600) {
      await page.getByRole("button", { name: "More", exact: true }).click();
    }
    await page.getByRole("button", { name: "History", exact: true }).click();
  },
};

test("on a phone the panel runs the full page width", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 600, "phone only");
  await open(page);
  await history.click(page);
  const heading = await page.getByRole("heading", {
    name: "Release train",
    level: 1,
  }).boundingBox();
  const box = await panel(page).boundingBox();
  const width = page.viewportSize()?.width ?? 0;
  expect(heading).not.toBeNull();
  expect(box).not.toBeNull();
  expect(Math.abs((box?.x ?? 0) - (heading?.x ?? 99))).toBeLessThanOrEqual(1);
  expect(
    Math.abs((box?.x ?? 0) + (box?.width ?? 0) - (width - (heading?.x ?? 0))),
  )
    .toBeLessThanOrEqual(1);
});

test("History lists each change with when, who and what, and says what Undo takes back", async ({ page }) => {
  await open(page);
  await history.click(page);
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByText("Last change: Added “Review”."))
    .toBeVisible();
  const rows = panel(page).getByRole("row");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toContainText("Dana Okafor");
  await expect(rows.nth(1)).toContainText("Added “Review”");
  await expect(rows.nth(2)).toContainText("Added “Implement”");
  await expect(rows.nth(1)).toContainText("minutes ago");
  await still(page, "draft-history");
});

test("Undo this change sends the draft's version, then the draft and the list show the step gone", async ({ page }) => {
  const seen = await open(page);
  await history.click(page);
  await panel(page).getByRole("button", { name: "Undo this change" }).click();
  await expect.poll(() => seen.undos.length).toBe(1);
  expect(seen.undos[0]).toEqual({ versionId: uuid(1001), ifMatch: '"v1"' });
  await expect(page.locator("[data-card='review']")).toHaveCount(0);
  await expect(page.locator("[data-card='implement']")).toBeVisible();
  await expect(panel(page).getByRole("row")).toHaveCount(4);
  const rows = panel(page).getByRole("row");
  await expect(rows.nth(1)).toContainText("Undid: Added “Review”");
  await expect(rows.nth(2)).toContainText("Added “Review”");
  await expect(rows.nth(3)).toContainText("Added “Implement”");
  await expect(panel(page).getByText("Last change: undid adding “Review”."))
    .toBeVisible();
  await still(page, "draft-history-undone");
});

test("a change a proposal wrote reads as Bakery's, accepted by the person, and links to the conversation", async ({ page }) => {
  const conversationId = uuid(4001);
  const proposed: DraftRevisionRow[] = [
    {
      ...REVISIONS[0]!,
      origin: {
        kind: "edit_proposal",
        proposalId: uuid(5001),
        conversationId,
      },
    },
    { ...REVISIONS[1]! },
  ];
  await open(page, { revisions: proposed });
  await history.click(page);
  const rows = panel(page).locator("[data-revision]");
  await expect(rows.nth(0)).toContainText("Dana Okafor");
  await expect(rows.nth(0)).not.toContainText("Bakery");
  await expect(rows.nth(1)).toContainText("Bakery, accepted by Dana Okafor");
  await expect(
    rows.nth(1).getByRole("link", { name: "Bakery, accepted by Dana Okafor" }),
  ).toHaveAttribute("href", `/shared/conversations/${conversationId}`);
  const brokenWords = await rows.locator("td:first-child").evaluateAll((
    cells,
  ) =>
    cells.flatMap((cell) => {
      const node = cell.querySelector("p")?.firstChild;
      if (!(node instanceof Text)) return ["no text"];
      const text = node.data;
      return [...text.matchAll(/\S+/g)].filter((word) => {
        const range = document.createRange();
        range.setStart(node, word.index!);
        range.setEnd(node, word.index! + word[0].length);
        return range.getClientRects().length > 1;
      }).map((word) => word[0]);
    })
  );
  expect(brokenWords).toEqual([]);
  await still(page, "draft-history-bakery");
  await page.evaluate(() => {
    document.addEventListener("click", (event) => {
      (window as unknown as { clickWasHandled: boolean }).clickWasHandled =
        event.defaultPrevented;
    });
  });
  await rows.nth(1).getByRole("link").click();
  await expect(page).toHaveURL(
    new RegExp(`/shared/conversations/${conversationId}`),
  );
  expect(
    await page.evaluate(() =>
      (window as unknown as { clickWasHandled: boolean }).clickWasHandled
    ),
  ).toBe(true);
});

test("the newest row reads as Bakery's when the draft itself came from a proposal", async ({ page }) => {
  const conversationId = uuid(4002);
  await open(page, {
    revisions: REVISIONS,
    versions: [{
      id: uuid(1001),
      workflowId: WORKFLOW.id,
      revision: 1,
      status: "draft",
      steps: STEPS,
      origin: {
        kind: "edit_proposal",
        proposalId: uuid(5003),
        conversationId,
      },
    }],
  });
  await history.click(page);
  const rows = panel(page).locator("[data-revision]");
  await expect(rows.nth(0)).toContainText("Bakery, accepted by Dana Okafor");
  await expect(
    rows.nth(0).getByRole("link", { name: "Bakery, accepted by Dana Okafor" }),
  ).toHaveAttribute("href", `/shared/conversations/${conversationId}`);
  await expect(rows.nth(1)).not.toContainText("Bakery");
});

test("a proposal whose conversation is gone reads as Bakery's without a link", async ({ page }) => {
  const proposed: DraftRevisionRow[] = [
    {
      ...REVISIONS[0]!,
      origin: {
        kind: "definition_proposal",
        proposalId: uuid(5002),
        conversationId: null,
      },
    },
    { ...REVISIONS[1]! },
  ];
  await open(page, { revisions: proposed });
  await history.click(page);
  const row = panel(page).locator("[data-revision]").nth(1);
  await expect(row).toContainText("Bakery, accepted by Dana Okafor");
  await expect(row.getByRole("link")).toHaveCount(0);
});

test("a draft changed elsewhere refuses the undo and Reload reads the history again", async ({ page }) => {
  const seen = await open(page, { revisions: REVISIONS, undo: "stale" });
  await history.click(page);
  await panel(page).getByRole("button", { name: "Undo this change" }).click();
  await expect(
    panel(page).getByText(
      "The draft changed since this list loaded. Reload the history, then try again.",
    ),
  ).toBeVisible();
  await still(page, "draft-history-stale");
  const reads = seen.revisionReads;
  await panel(page).getByRole("button", { name: "Reload" }).click();
  await expect.poll(() => seen.revisionReads).toBeGreaterThan(reads);
  await expect(panel(page).getByText("The draft changed since")).toHaveCount(0);
});

test("a draft with no changes says so and offers no Undo", async ({ page }) => {
  await open(page, { revisions: [] });
  await history.click(page);
  await expect(panel(page).getByText("No changes yet. Each save shows here."))
    .toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Undo this change" }))
    .toHaveCount(0);
  await still(page, "draft-history-empty");
});

test("a history that fails to load says so and Try again reads it", async ({ page }) => {
  const seen = await open(page, {
    revisions: REVISIONS,
    revisionReads: "fail",
  });
  await history.click(page);
  await expect(panel(page).getByRole("button", { name: "Try again" }))
    .toBeVisible();
  await still(page, "draft-history-failed");
  const reads = seen.revisionReads;
  await panel(page).getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => seen.revisionReads).toBeGreaterThan(reads);
});

test("the history shows loading rows until the list answers", async ({ page }) => {
  const seen = await open(page, {
    revisions: REVISIONS,
    revisionReads: "hold",
  });
  await history.click(page);
  await expect(panel(page).getByRole("status")).toBeVisible();
  await still(page, "draft-history-loading");
  seen.releaseRevisions();
  await expect(panel(page).getByRole("row")).toHaveCount(3);
});

test("History first opened offline says so with no loading rows, and loads when back", async ({ page, context }) => {
  await open(page);
  await goOffline(page);
  await history.click(page);
  await expect(panel(page).getByRole("status")).toHaveText(
    "You’re offline. The history loads when the connection is back.",
  );
  await expect(panel(page).locator(".ui-skeleton")).toHaveCount(0);
  await context.setOffline(false);
  await expect(panel(page).getByRole("row")).toHaveCount(3);
});

test("History opened offline stays open while a queued check goes first on reconnect", async ({ page, context }) => {
  await open(page);
  let asked = () => {};
  const checkAsked = new Promise<void>((resolve) => asked = resolve);
  let release = () => {};
  const held = new Promise<void>((resolve) => release = resolve);
  await page.route(
    (url) => url.pathname === "/v1/workflow-validations",
    async (route) => {
      asked();
      await held;
      await route.fallback();
    },
  );
  await goOffline(page);
  await page.locator("[data-card='implement']").getByRole("button").first()
    .focus();
  await page.keyboard.press("Delete");
  await expect(page.locator("[data-card='implement']")).toHaveCount(0);
  await page.waitForTimeout(1_000);
  await history.click(page);
  await expect(panel(page).getByRole("status")).toHaveText(
    "You’re offline. The history loads when the connection is back.",
  );
  await context.setOffline(false);
  await checkAsked;
  await page.waitForTimeout(500);
  await expect(panel(page)).toBeVisible();
  release();
  await expect(panel(page).getByRole("row").first()).toBeVisible();
});

test("Show older loads the next page and goes when there is no more", async ({ page }) => {
  const many: DraftRevisionRow[] = Array.from({ length: 12 }, (_, index) => ({
    id: uuid(4000 + index),
    steps: [RESEARCH],
    replacedAt: new Date(Date.now() - (index + 1) * 3_600_000).toISOString(),
    replacedBy: DANA,
  }));
  await open(page, { revisions: many });
  await history.click(page);
  await expect(panel(page).getByRole("row")).toHaveCount(11);
  await still(page, "draft-history-show-older");
  await panel(page).getByRole("button", { name: "Show older" }).click();
  await expect(panel(page).getByRole("row")).toHaveCount(13);
  await expect(panel(page).getByRole("button", { name: "Show older" }))
    .toHaveCount(0);
});

test("selecting a step puts the step panel back and Escape closes History", async ({ page }) => {
  await open(page);
  await history.click(page);
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await history.click(page);
  await page.locator("[data-card='implement']").getByRole("button").first()
    .click();
  await expect(panel(page)).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "The selected step" }))
    .toBeVisible();
});
