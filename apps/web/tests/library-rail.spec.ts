import { expect, type Page, test } from "@playwright/test";
import {
  definition,
  libraryFixture,
  type Options,
} from "./helpers/library-fixture.ts";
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

    test("lists the models with their badge and the skills, each linking to its page", async ({ page }) => {
      await open(page);
      const agents = await panel(page, "Models");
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

    test("Manage models and View all switch to their tabs", async ({ page }) => {
      await open(page);
      await (await panel(page, "Models")).getByRole("link", {
        name: "Manage models",
      }).click();
      await expect(page).toHaveURL(/tab=agents/);
      await expect(page.getByRole("tab", { name: "Models" })).toHaveAttribute(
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
      for (const tab of ["Models", "Skills", "Memory", "Evaluations"]) {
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
      await expect(await panel(page, "Models")).toContainText(
        "No models yet. They come with workflows.",
      );
      await expect(await panel(page, "Skills")).toContainText("No skills yet.");
    });

    test("each panel shows loading while its read is out", async ({ page }) => {
      await open(page, { ...WORLD, agentReads: "hold", catalog: "hold" });
      await expect((await panel(page, "Models")).getByLabel("Loading"))
        .toBeVisible();
      await expect((await panel(page, "Skills")).getByLabel("Loading"))
        .toBeVisible();
    });

    test("a failed panel says so and offers to try again", async ({ page }) => {
      await open(page, { ...WORLD, agentReads: "fail", catalog: "fail" });
      const agents = await panel(page, "Models");
      await expect(agents).toContainText("Bakery couldn't load this.");
      await expect(agents.getByRole("button", { name: "Try again: Models" }))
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
      await expect(await panel(page, "Models")).toContainText(
        "You don't have access to this.",
      );
      await expect(await panel(page, "Skills")).toContainText(
        "You don't have access to this.",
      );
    });
  });
}
