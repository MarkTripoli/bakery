import { expect, type Page, test } from "@playwright/test";
import { definition, libraryFixture, uuid } from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

const WORKFLOW = definition(10, "Draft and review", { activeVersionId: null });
const NOTICE =
  "Runs can't start this team yet. Make each seat an agent or a person.";
const CANNOT_RUN = "Can't run in a team yet. Make it an agent or a person.";
const onCanvas = (page: Page) => page.viewportSize()!.width > 700;
const WRITER = {
  id: "writer",
  name: "Writer",
  uses: "agent.freeform",
  handsTo: ["reviewer"],
};
const REVIEWER = {
  id: "reviewer",
  name: "Reviewer",
  handsTo: ["writer", "done"],
};

const GATES = [
  { to: "done", after: ["reviewer"] },
  { to: "reviewer", after: ["writer"] },
];

const capacityOf = (id: string, capacities: Readonly<Record<string, number>>) =>
  capacities[id] === undefined ? {} : { capacity: capacities[id] };

async function editor(
  page: Page,
  reviewerUses: string,
  gates: typeof GATES | undefined = undefined,
  capacities: Readonly<Record<string, number>> = {},
  limits: Readonly<Record<string, unknown>> = {},
) {
  await libraryFixture(page, {
    workflows: [{ ...WORKFLOW }],
    versions: [{
      id: uuid(1001),
      workflowId: WORKFLOW.id,
      revision: 1,
      status: "draft",
      steps: [{
        id: "team",
        name: "Draft and review",
        route: {
          entry: "writer",
          maxHops: 4,
          exits: ["done"],
          ...(gates === undefined ? {} : { gates }),
          ...limits,
          seats: [
            { ...WRITER, ...capacityOf("writer", capacities) },
            {
              ...REVIEWER,
              uses: reviewerUses,
              ...capacityOf("reviewer", capacities),
            },
          ],
        },
      }],
    }],
  });
  await page.route(
    (url) => url.pathname.endsWith("/memberships"),
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: [], nextCursor: null }),
      }),
  );
  await page.goto(`/library/workflows/${WORKFLOW.id}/edit`);
  await expect(page.getByText("Team: Draft and review").first()).toBeVisible();
}

async function selectTeam(page: Page) {
  await page.getByText("Team: Draft and review").first().click();
  if (page.viewportSize()!.width < 744) {
    await page.getByTestId("editor-step-bar").click();
  }
}

async function expectClearOfPanel(page: Page, holds: string) {
  const canvas = page.locator("[data-ui-region='workflow-canvas']");
  const box = canvas.locator(".react-flow__node").filter({ hasText: holds });
  await expect(async () => {
    const room = (await canvas.boundingBox())!;
    const shown = (await box.boundingBox())!;
    expect(shown.x - room.x).toBeGreaterThanOrEqual(23.5);
    expect(room.x + room.width - shown.x - shown.width).toBeGreaterThanOrEqual(
      23.5,
    );
  }).toPass();
}

test("a team's side panel says how many handoffs two seats get, and covers none of the team", async ({ page }) => {
  await editor(page, "agent.freeform");
  await selectTeam(page);
  await expect(
    page.getByText(
      "Up to 3 handoffs between the same two seats.",
    ).locator("visible=true"),
  ).toBeVisible();
  if (page.viewportSize()!.width > 700) {
    await expectClearOfPanel(page, "Up to 4 handoffs, then Writer decides.");
  }
  await still(page, "team-panel-limits");
});

async function zoomOf(page: Page) {
  const transform = await page.locator(".react-flow__viewport").evaluate((
    one,
  ) => (one as HTMLElement).style.transform);
  return Number(/scale\(([\d.]+)\)/.exec(transform)![1]);
}

async function settledZoom(page: Page) {
  let last = Number.NaN;
  await expect.poll(async () => {
    const now = await zoomOf(page);
    const still = now === last;
    last = now;
    return still;
  }, { intervals: [250] }).toBe(true);
  return last;
}

for (const width of [820, 1024, 1440]) {
  test(`at ${width} wide the team never shrinks under the floor and the zoom comes back`, async ({ page }) => {
    test.skip(page.viewportSize()!.width <= 700, "a phone shows the outline");
    await page.setViewportSize({ width, height: 900 });
    await editor(page, "agent.freeform");
    await expect(page.locator(".react-flow__node").first()).toBeVisible();
    const resting = await settledZoom(page);
    await selectTeam(page);
    if (width === 820) {
      await expect.poll(() => zoomOf(page)).toBeLessThan(resting);
    }
    const box = page.locator(".react-flow__node").filter({
      hasText: "Up to 4 handoffs, then Writer decides.",
    });
    const canvas = page.locator("[data-ui-region='workflow-canvas']");
    await expect(async () => {
      expect(await zoomOf(page)).toBeGreaterThanOrEqual(0.6);
      const room = (await canvas.boundingBox())!;
      const shown = (await box.boundingBox())!;
      expect(shown.x - room.x).toBeGreaterThanOrEqual(23.5);
    }).toPass();
    await still(page, `team-selected-${width}`);
    await page.keyboard.press("Escape");
    await expect(box).toBeVisible();
    await canvas.click({ position: { x: 12, y: 12 } });
    await expect.poll(() => zoomOf(page)).toBe(resting);
    await still(page, `team-panel-closed-${width}`);
  });
}

test("a team of agent seats carries no notice", async ({ page }) => {
  await editor(page, "agent.freeform");
  await expect(page.getByText(NOTICE)).toHaveCount(0);
  await expect(page.getByText(CANNOT_RUN)).toHaveCount(0);
  await still(page, "team-box-agents");
});

test("a team with a person seat carries no notice", async ({ page }) => {
  await editor(page, "human.approval");
  await expect(page.getByText(NOTICE)).toHaveCount(0);
  await expect(page.getByText(CANNOT_RUN)).toHaveCount(0);
  await still(page, "team-box-person");
});

test("a team with a seat that is neither an agent nor a person says runs cannot start it", async ({ page }) => {
  await editor(page, "task.brief");
  await expect(page.getByText(NOTICE).first()).toBeVisible();
  await expect(page.getByText(/Step: Write the task brief/).first())
    .toBeVisible();
  if (onCanvas(page)) {
    const reviewer = page.locator("[data-seat='reviewer']").locator(
      "visible=true",
    ).first();
    await expect(reviewer).toContainText(CANNOT_RUN);
    await expect(page.locator("[data-seat='writer']").first()).not
      .toContainText(CANNOT_RUN);
  }
  await still(page, "team-box-other-seat");
});

async function showOutline(page: Page) {
  if (onCanvas(page)) {
    await page.getByText("Outline", { exact: true }).click();
  }
  const outline = page.locator("[data-ui-region='workflow-outline']");
  await expect(outline).toBeVisible();
  return outline;
}

test("the outline says a seat that is neither an agent nor a person can't run in a team", async ({ page }) => {
  await editor(page, "task.brief");
  const outline = await showOutline(page);
  const reviewer = outline.locator("[data-seat='reviewer']");
  await expect(reviewer).toContainText("Step: Write the task brief");
  await expect(reviewer.getByText(CANNOT_RUN)).toBeVisible();
  await expect(outline.locator("[data-seat='writer']")).not.toContainText(
    CANNOT_RUN,
  );
});

for (const uses of ["agent.freeform", "human.approval"]) {
  test(`the outline adds no can't-run line for a ${uses} seat`, async ({ page }) => {
    await editor(page, uses);
    const outline = await showOutline(page);
    await expect(outline.locator("[data-seat='reviewer']")).toBeVisible();
    await expect(outline.getByText(CANNOT_RUN)).toHaveCount(0);
  });
}

test("a gated exit and seat read only after, on the box and in the side panel", async ({ page }) => {
  await editor(page, "agent.freeform", GATES);
  const outline = page.viewportSize()!.width <= 700;
  await expect(
    page.getByText("Ends when: done (only after Reviewer)").locator(
      "visible=true",
    ).first(),
  ).toBeVisible();
  if (!outline) {
    await expect(
      page.getByText("Gets work only after Writer.").first(),
    ).toBeVisible();
  }
  await selectTeam(page);
  await expect(
    page.getByText(
      "If a seat hands work on too early, Bakery sends it to the first seat still owed a turn.",
    ).locator("visible=true"),
  ).toBeVisible();
  await expect(
    page.locator("tr[data-seat='reviewer']"),
  ).toContainText("Gets work only after Writer.");
  await expect(
    page.getByRole("columnheader", { name: "Only after" }).locator(
      "visible=true",
    ).first(),
  ).toBeVisible();
  await still(page, "team-gates");
});

test("a team without gates adds no Only after column", async ({ page }) => {
  await editor(page, "agent.freeform");
  await selectTeam(page);
  await expect(
    page.getByText("Up to 3 handoffs between the same two seats.").locator(
      "visible=true",
    ),
  ).toBeVisible();
  await expect(
    page.getByText("sends it to the first seat still owed a turn"),
  ).toHaveCount(0);
});

test("a seat limit reads up to n at once on the box, the panel and the outline", async ({ page }) => {
  await editor(page, "agent.freeform", GATES, { writer: 3, reviewer: 2 });
  const outline = page.viewportSize()!.width <= 700;
  if (outline) {
    await expect(
      page.getByText("· up to 3 at once").locator("visible=true").first(),
    ).toBeVisible();
    await expect(
      page.getByText("only after Writer · up to 2 at once").locator(
        "visible=true",
      ).first(),
    ).toBeVisible();
  } else {
    await expect(
      page.getByText("Up to 3 at once", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.getByText("Up to 2 at once · only after Writer", { exact: true })
        .first(),
    ).toBeVisible();
  }
  await selectTeam(page);
  await expect(page.locator("tr[data-seat='writer']")).toContainText(
    "Up to 3 at once",
  );
  await expect(page.locator("tr[data-seat='reviewer']")).toContainText(
    "Up to 2 at once",
  );
  await expect(
    page.getByRole("button", { name: "About seat limits" }).locator(
      "visible=true",
    ).first(),
  ).toBeVisible();
  await still(page, "team-seat-limits");
});

test("team limits and counter waits read on the panel and on the seats they hold", async ({ page }) => {
  await editor(page, "agent.freeform", undefined, { writer: 3 }, {
    maxActiveItems: 12,
    maxSessions: 8,
    counterLimits: [{
      counter: "open_pull_requests",
      max: 5,
      seats: ["writer", "reviewer"],
    }],
  });
  const outline = page.viewportSize()!.width <= 700;
  await expect(
    page.getByText(
      outline
        ? "waits at 5 open pull requests"
        : "Waits at 5 open pull requests",
    ).locator("visible=true").first(),
  ).toBeVisible();
  await selectTeam(page);
  await expect(page.locator("tr[data-seat='writer']")).toContainText(
    "Up to 3 at once · waits at 5 open pull requests",
  );
  await expect(
    page.locator("tr[data-seat]").getByRole("button", {
      name: "About seat limits",
    }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "About seat limits" }).locator(
      "visible=true",
    ),
  ).toHaveCount(1);
  await expect(page.locator("tr[data-seat='reviewer']")).toContainText(
    "Waits at 5 open pull requests",
  );
  for (
    const line of [
      "At most 12 runs at once.",
      "At most 8 seats working at once, across the team.",
      "Writer and Reviewer wait while 5 or more pull requests are open.",
    ]
  ) {
    await expect(page.getByText(line).locator("visible=true").first())
      .toBeVisible();
  }
  await still(page, "team-counter-limits");
});

test("a team with no seat limit says nothing about places", async ({ page }) => {
  await editor(page, "agent.freeform", GATES);
  await selectTeam(page);
  await expect(page.getByText("at once")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "About seat limits" }),
  ).toHaveCount(0);
});
