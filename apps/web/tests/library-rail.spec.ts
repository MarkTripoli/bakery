import { expect, type Page, test } from "@playwright/test";
import {
  definition,
  libraryFixture,
  type Options,
} from "./helpers/library-fixture.ts";
import { reportOf, SCORERS } from "./helpers/evaluations-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";

registerPageHealth(test);

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const catalogSkill = (n: number, name: string) => ({
  id: uuid(8000 + n),
  sourceId: null,
  slug: name.toLowerCase().replaceAll(" ", "-"),
  name,
  activeVersionId: uuid(8100 + n),
  activeRevision: 1,
  enabled: true,
  scope: "organization",
  ownerPrincipalId: null,
  copiedFromSkillId: null,
  copiedFromVersionId: null,
  description: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: 1,
});

const evaluationRun = (
  n: number,
  version: number,
  passed: number,
  over: Record<string, unknown> = {},
) => {
  const counts = {
    passed,
    failed: 10 - passed,
    error: 0,
    unscored: 0,
    canceled: 0,
    skipped: 0,
    missing: 0,
  };
  return {
    id: uuid(9000 + n),
    datasetId: uuid(9900),
    datasetName: "Support questions",
    caseCount: 10,
    datasetDigest: "sha256:aaaa",
    candidate: { kind: "workflowVersion", id: uuid(9901), version },
    candidateDefinition: {
      definitionId: uuid(9901),
      name: "Reviewed coding",
      catalogKey: null,
    },
    baseline: null,
    baselineDefinition: null,
    scorers: SCORERS,
    repetitions: 1,
    minPassRate: 0.8,
    pinDigest: "b".repeat(64),
    state: "completed",
    requiredCount: 10,
    measuredCount: 10,
    counts,
    report: reportOf(counts, 10),
    gate: { decision: "met", rule: "at least 80%", blockers: [] },
    hiddenCount: 0,
    canceledAt: null,
    canceledBy: null,
    runId: null,
    completedAt: "2026-11-20T12:02:30.000Z",
    createdAt: "2026-11-20T12:00:00.000Z",
    updatedAt: "2026-11-20T12:02:30.000Z",
    version: 2,
    optionalReport: null,
    budget: {
      limitUsd: null,
      settledUsd: "1.50",
      estimatedUsd: "0",
      unknownCount: 0,
      status: "none",
      blocksNewAttempts: false,
      oldestUnknownAt: null,
    },
    ...over,
  };
};

const OLDER = evaluationRun(1, 3, 6, {
  createdAt: "2026-11-19T12:00:00.000Z",
  completedAt: "2026-11-19T12:01:00.000Z",
  budget: {
    limitUsd: null,
    settledUsd: "0.80",
    estimatedUsd: "0",
    unknownCount: 0,
    status: "none",
    blocksNewAttempts: false,
    oldestUnknownAt: null,
  },
});
const NEWER = evaluationRun(2, 4, 9);

const WORLD: Options = {
  workflows: [definition(10, "Release train")],
  agents: [
    definition(20, "Planner"),
    definition(21, "Reviewer", { enabled: false }),
  ],
  catalog: [catalogSkill(1, "Checkout conventions")],
};

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900, phone: false },
    { name: "phone", width: 390, height: 844, phone: true },
  ]
) {
  test.describe(`${viewport.name}: library rail`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    const open = async (
      page: Page,
      options: Options = WORLD,
      path = "/library",
    ) => {
      await libraryFixture(page, options);
      await page.goto(path);
      await expect(page.getByRole("heading", { name: "Library", level: 1 }))
        .toBeVisible({ timeout: 20_000 });
    };
    const panel = async (page: Page, name: string) => {
      const region = page.getByRole("region", { name });
      if (viewport.phone) await region.getByRole("button", { name }).click();
      return region;
    };

    test("lists the agents with their badge and the skills, each linking to its page", async ({ page }) => {
      await open(page);
      const agents = await panel(page, "Agents");
      await expect(agents.getByRole("link", { name: "Planner" }))
        .toHaveAttribute(
          "href",
          `/library/agents/${definition(20, "Planner").id}`,
        );
      await expect(agents.getByText("In use")).toBeVisible();
      await expect(agents.getByText("Turned off")).toBeVisible();
      const skills = await panel(page, "Skills");
      await expect(skills.getByRole("link", { name: "Checkout conventions" }))
        .toHaveAttribute("href", `/library/skills/${uuid(8001)}`);
    });

    test("the latest evaluation shows both versions and links to the comparison", async ({ page }) => {
      await open(page, { ...WORLD, evaluations: [NEWER, OLDER] });
      const region = await panel(page, "Latest evaluation");
      await expect(region.getByRole("link")).toHaveText(
        "Reviewed coding: version 3 and version 4",
      );
      await expect(region.getByRole("link")).toHaveAttribute(
        "href",
        `/library/evaluations/${OLDER.id}/compare?other=${NEWER.id}`,
      );
      const cards = region.getByTestId("library-rail-evaluation-card");
      await expect(cards).toHaveCount(2);
      await expect(cards.nth(0)).toContainText("6 of 10 passed");
      await expect(cards.nth(0)).toContainText("$0.80");
      await expect(cards.nth(0)).toContainText("1 min");
      await expect(cards.nth(0)).toHaveAttribute("data-tone", "neutral");
      await expect(cards.nth(1)).toContainText("9 of 10 passed");
      await expect(cards.nth(1)).toContainText("$1.50");
      await expect(cards.nth(1)).toContainText("3 min");
      await expect(cards.nth(1)).toHaveAttribute("data-tone", "success");
      await expect(region.getByRole("button", { name: /Keep|Go back/ }))
        .toHaveCount(0);
    });

    test("the latest evaluation says when there are none", async ({ page }) => {
      await open(page, { ...WORLD, evaluations: [] });
      await expect(await panel(page, "Latest evaluation")).toContainText(
        "No evaluations yet.",
      );
    });

    test("the latest evaluation says so when it cannot load, and offers to try again", async ({ page }) => {
      await open(page, { ...WORLD, evaluations: "fail" });
      const region = await panel(page, "Latest evaluation");
      await expect(region).toContainText("Bakery couldn't load this.");
      await expect(
        region.getByRole("button", { name: "Try again: Latest evaluation" }),
      ).toBeVisible();
    });

    test("the latest evaluation says the person has no access when refused", async ({ page }) => {
      await open(page, { ...WORLD, evaluations: "forbidden" });
      await expect(await panel(page, "Latest evaluation")).toContainText(
        "You don't have access to this.",
      );
    });

    test("the latest evaluation shows loading while its read is out", async ({ page }) => {
      await open(page, { ...WORLD, evaluations: "hold" });
      await expect(
        (await panel(page, "Latest evaluation")).getByLabel("Loading"),
      )
        .toBeVisible();
    });

    test("Manage agents and View all switch to their tabs", async ({ page }) => {
      await open(page);
      await (await panel(page, "Agents")).getByRole("link", {
        name: "Manage agents",
      }).click();
      await expect(page).toHaveURL(/tab=agents/);
      await expect(page.getByRole("tab", { name: "Agents" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await page.getByRole("tab", { name: "Workflows" }).click();
      await (await panel(page, "Skills")).getByRole("link", {
        name: "View all",
      })
        .click();
      await expect(page).toHaveURL(/tab=skills/);
    });

    test("shows only on the Workflows tab", async ({ page }) => {
      await open(page);
      const rail = page.locator("[data-slot=page-rail]");
      await expect(rail).toHaveCount(1);
      for (const tab of ["Agents", "Skills", "Memory", "Evaluations"]) {
        await page.getByRole("tab", { name: tab }).click();
        await expect(page.getByRole("tab", { name: tab })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        await expect(rail).toHaveCount(0);
      }
      await page.getByRole("tab", { name: "Workflows" }).click();
      await expect(rail).toHaveCount(1);
    });

    test("each panel says when it is empty", async ({ page }) => {
      await open(page, { ...WORLD, agents: [], catalog: [] });
      await expect(await panel(page, "Agents")).toContainText(
        "No agents yet. They come with workflows.",
      );
      await expect(await panel(page, "Skills")).toContainText("No skills yet.");
    });

    test("each panel shows loading while its read is out", async ({ page }) => {
      await open(page, { ...WORLD, agentReads: "hold", catalog: "hold" });
      await expect((await panel(page, "Agents")).getByLabel("Loading"))
        .toBeVisible();
      await expect((await panel(page, "Skills")).getByLabel("Loading"))
        .toBeVisible();
    });

    test("a failed panel says so and offers to try again", async ({ page }) => {
      await open(page, { ...WORLD, agentReads: "fail", catalog: "fail" });
      const agents = await panel(page, "Agents");
      await expect(agents).toContainText("Bakery couldn't load this.");
      await expect(agents.getByRole("button", { name: "Try again: Agents" }))
        .toBeVisible();
      const skills = await panel(page, "Skills");
      await expect(skills.getByRole("button", { name: "Try again: Skills" }))
        .toBeVisible();
    });

    test("a refused panel says the person has no access", async ({ page }) => {
      await open(page, {
        ...WORLD,
        agentReads: "forbidden",
        catalog: "forbidden",
      });
      await expect(await panel(page, "Agents")).toContainText(
        "You don't have access to this.",
      );
      await expect(await panel(page, "Skills")).toContainText(
        "You don't have access to this.",
      );
    });
  });
}
