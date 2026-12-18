import { expect, type Page, test } from "@playwright/test";
import {
  definition,
  libraryFixture,
  type Options,
} from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { shot } from "./helpers/real-api.ts";

registerPageHealth(test);

/**
 * The Library list (design-ux, #66, slice 1): the built-in workflows and the
 * organization's own, each with one badge, and the same for agents. Read-only
 * until the workflow and agent pages arrive.
 */
const WORLD: Options = {
  workflows: [
    definition(10, "Release train"),
    definition(11, "Nightly audit", { description: null }),
    definition(12, "Docs refresh", { enabled: false }),
    definition(13, "Hotfix", { activeVersionId: null }),
  ],
  agents: [
    definition(20, "Code writer"),
    definition(21, "Reviewer", { enabled: false }),
  ],
};

for (
  const viewport of [
    { name: "desktop", width: 1280, height: 800 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: library list`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    const open = async (
      page: Page,
      options: Options = WORLD,
      path = "/library",
    ) => {
      const seen = await libraryFixture(page, options);
      await page.goto(path);
      return seen;
    };
    const section = (page: Page, id: string) => page.getByTestId(id);

    test("Your workflows comes before the built-in tiles", async ({ page }) => {
      await open(page, { ...WORLD, fullPresets: true });
      const own = await section(page, "library-organization").boundingBox();
      const builtIn = await section(page, "library-built-in").boundingBox();
      expect(own).not.toBeNull();
      expect(builtIn).not.toBeNull();
      expect(own!.y).toBeLessThan(builtIn!.y);
    });

    test("the New workflow dialog keeps its title and buttons in view with every starting point", async ({ page }) => {
      await open(page, { ...WORLD, fullPresets: true });
      await page.getByRole("button", { name: "New workflow" }).first().click();
      const dialog = page.getByRole("dialog", { name: "New workflow" });
      await expect(dialog.getByRole("radio")).toHaveCount(9);
      const box = await dialog.boundingBox();
      const size = page.viewportSize();
      expect(box).not.toBeNull();
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.height).toBeLessThanOrEqual(size!.height);
      await expect(
        dialog.getByRole("button", { name: "Create blank workflow" }),
      )
        .toBeInViewport();
      await expect(dialog.getByRole("button", { name: "Cancel" }))
        .toBeInViewport();
      await expect(dialog.getByRole("textbox", { name: "Name" }))
        .toBeInViewport();
    });

    test("Workflows lists what is built in and what the organization has, one badge each", async ({ page }) => {
      await open(page);
      await expect(page.getByRole("heading", { name: "Library", level: 1 }))
        .toBeVisible();
      await expect(page.getByText(
        "Workflows, skills and agents your tasks use.",
      )).toBeVisible();
      const builtIn = section(page, "library-built-in");
      await expect(builtIn).toContainText("Built in");
      await expect(builtIn).toContainText(
        "Maintained by Bakery. Make a copy to change one.",
      );
      const fixed = builtIn.getByRole("link", { name: /Fixed coding/ });
      await expect(fixed).toHaveAttribute(
        "href",
        "/library/built-in/fixed-coding",
      );
      await expect(fixed).toContainText("Locked");
      await expect(builtIn.getByRole("link", { name: /independent review/ }))
        .toBeVisible();
      const own = section(page, "library-organization");
      await expect(own).toContainText("Your workflows");
      const row = (id: number) =>
        own.locator(
          `[data-library-id="00000000-0000-4000-8000-${
            String(id).padStart(12, "0")
          }"]`,
        );
      await expect(row(10)).toContainText("Release train");
      await expect(row(10)).toContainText("In use");
      await expect(row(11)).toContainText("No description.");
      await expect(row(12)).toContainText("Turned off");
      await expect(row(13)).toContainText("No version in use");
      await page.mouse.move(700, 700);
      await shot(page, "library-workflows");
    });

    test("the title, the section headings and the rows share one left edge, and a list ends in one rule", async ({ page }) => {
      await open(page);
      await expect(page.getByTestId("library-built-in")).toBeVisible();
      const left = async (locator: ReturnType<Page["locator"]>) =>
        Math.round((await locator.boundingBox())!.x);
      const title = await left(page.getByRole("heading", {
        name: "Library",
        level: 1,
      }));
      const heading = await left(
        page.getByRole("heading", { name: "Built in" }),
      );
      const rowTitle = await left(
        page.getByTestId("library-organization").locator("[data-slot=panel]"),
      );
      const own = await left(page.getByRole("heading", {
        name: "Your workflows",
      }));
      expect([heading, rowTitle, own]).toEqual([title, title, title]);
      expect(
        await page.locator("[data-slot=tabs]").evaluate((element) =>
          getComputedStyle(element).borderBlockEndWidth
        ),
      ).toBe("0px");
    });

    test("an organization with no workflows of its own says so, and the built-in ones stay", async ({ page }) => {
      await open(page, { workflows: [], agents: [] });
      await expect(page.getByText("No workflows of your own yet"))
        .toBeVisible();
      await expect(section(page, "library-built-in")).toContainText(
        "Fixed coding",
      );
      await page.mouse.move(700, 700);
      await shot(page, "library-empty");
    });

    test("a built-in workflow the server saved is listed once, and a copy of it stays (#442)", async ({ page }) => {
      await open(page, {
        workflows: [
          definition(14, "fixed-coding", { originKind: "catalog" }),
          definition(15, "Our fixed coding", { originKind: "copy" }),
        ],
      });
      const own = section(page, "library-organization");
      await expect(own).toContainText("Our fixed coding");
      await expect(own.locator("[data-library-id]")).toHaveCount(1);
      await expect(section(page, "library-built-in")).toContainText(
        "Fixed coding",
      );
      await page.mouse.move(700, 700);
      await shot(page, "library-saved-built-in-hidden");
    });

    test("an organization whose only saved workflow is a built-in one has none of its own (#442)", async ({ page }) => {
      await open(page, {
        workflows: [
          definition(14, "fixed-coding", { originKind: "catalog" }),
        ],
      });
      await expect(page.getByText("No workflows of your own yet"))
        .toBeVisible();
      await expect(
        section(page, "library-organization").locator("[data-library-id]"),
      ).toHaveCount(0);
    });

    test("the Agents tab lists the organization's agents, and says so when there are none", async ({ page }) => {
      await open(page);
      await page.getByRole("tab", { name: "Agents" }).click();
      await expect(page).toHaveURL(/\/library\?tab=agents$/);
      const own = section(page, "library-organization");
      await expect(own).toContainText("Code writer");
      await expect(own).toContainText("In use");
      await expect(own).toContainText("Reviewer");
      await expect(own).toContainText("Turned off");
      await expect(section(page, "library-built-in")).toHaveCount(0);
      await page.mouse.move(700, 700);
      await shot(page, "library-agents");
      // Back to Workflows drops the query.
      await page.getByRole("tab", { name: "Workflows" }).click();
      await expect(page).toHaveURL(/\/library$/);
      await expect(section(page, "library-built-in")).toBeVisible();
    });

    test("an agent with a blank name reads Unnamed agent and still opens", async ({ page }) => {
      await open(
        page,
        { agents: [definition(22, "   ", { description: null })] },
        "/library?tab=agents",
      );
      const name = page.getByRole("tabpanel").getByText("Unnamed agent");
      await expect(name).toBeVisible();
      await expect(name).toHaveClass(/text-subtle/);
      await shot(page, "library-agents-unnamed");
      await expect(
        page.getByRole("link", { name: "Open Unnamed agent" }),
      ).toBeVisible();
    });

    test("a deep link to ?tab=agents opens the Agents tab, and an empty list says so", async ({ page }) => {
      await open(page, { agents: [] }, "/library?tab=agents");
      await expect(page.getByRole("tab", { name: "Agents", selected: true }))
        .toBeVisible();
      await expect(page.getByText("No agents yet")).toBeVisible();
      await expect(page.getByText("Add a workflow and the agents it uses"))
        .toBeVisible();
      await shot(page, "library-agents-empty");
      await page.getByRole("button", { name: "Go to Workflows" }).click();
      await expect(page).toHaveURL(/\/library$/);
      await expect(page.getByRole("tab", { name: "Workflows", selected: true }))
        .toBeVisible();
    });

    test("an empty Agents tab tells a member who can add a workflow", async ({ page }) => {
      await open(
        page,
        { agents: [], role: "developer" },
        "/library?tab=agents",
      );
      await expect(
        page.getByText("Ask an organization admin to add a workflow"),
      )
        .toBeVisible();
      await shot(page, "library-agents-empty-member");
      await expect(page.getByRole("button", { name: "Go to Workflows" }))
        .toBeVisible();
    });

    test("a failed read is an error with Try again, and Try again recovers", async ({ page }) => {
      const seen = await open(page, { ...WORLD, failing: "workflows" });
      await expect(section(page, "library-organization")).toContainText(
        "The library could not be loaded.",
      );
      await expect(
        section(page, "library-organization").locator("[data-library-id]"),
      ).toHaveCount(0);
      await expect(
        section(page, "library-built-in").getByRole("link").first(),
      ).toBeVisible();
      await expect(
        section(page, "library-organization").locator(
          '[data-ui-component="scene"], [data-slot="scene"]',
        ),
      ).toHaveCount(0);
      await page.mouse.move(700, 700);
      await shot(page, "library-error");
      seen.failing = null;
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByText("The library could not be loaded."))
        .toHaveCount(0);
      await expect(section(page, "library-organization")).toContainText(
        "Release train",
      );
    });

    test("while the library is read, a status line and placeholders stand in, with no rows", async ({ page }) => {
      const seen = await libraryFixture(page, { ...WORLD, hold: true });
      await page.goto("/library");
      await expect(
        section(page, "library-organization").getByRole("status", {
          name: "Loading the library.",
        }),
      ).toBeVisible();
      await expect(
        section(page, "library-organization").locator(
          "[data-slot=skeleton]",
        ).first(),
      ).toBeVisible();
      await expect(
        section(page, "library-organization").locator("[data-library-id]"),
      ).toHaveCount(0);
      await expect(
        section(page, "library-built-in").getByRole("link").first(),
      ).toBeVisible();
      seen.release();
      await expect(section(page, "library-organization")).toContainText(
        "Release train",
      );
      await expect(page.getByRole("status", { name: "Loading the library." }))
        .toHaveCount(0);
    });

    test("an unreachable read says the device is offline, with Try again and no rows", async ({ page }) => {
      await libraryFixture(page, { ...WORLD, offline: true });
      await page.goto("/library");
      const region = section(page, "library-organization");
      await expect(region).toContainText("You are offline");
      await expect(region).toContainText(
        "Bakery will load the library when you are back online.",
      );
      await expect(region.getByRole("button", { name: "Try again" }))
        .toBeVisible();
      await expect(region.locator("[data-library-id]")).toHaveCount(0);
    });

    test("a list longer than five pages says it was cut short; one that ends early does not", async ({ page }) => {
      const seen = await libraryFixture(page, { ...WORLD, endless: true });
      await page.goto("/library");
      await expect(page.getByText("Only the first 500 are shown."))
        .toBeVisible();
      // Five pages of 100 are read, no more.
      await expect.poll(() => seen.workflowReads).toBeGreaterThanOrEqual(5);
      expect(seen.workflowReads).toBeLessThanOrEqual(10);
      await expect(page.getByText("Page 5", { exact: true })).toBeVisible();
    });

    test("a list that ends early has no cut-short warning", async ({ page }) => {
      await open(page);
      await expect(section(page, "library-organization")).toContainText(
        "Release train",
      );
      await expect(page.getByText("Only the first 500 are shown."))
        .toHaveCount(0);
    });

    test("a member who cannot see the library is told so", async ({ page }) => {
      await open(page, { ...WORLD, forbidden: true });
      await expect(page.getByText("You don’t have access to Library"))
        .toBeVisible();
      await expect(page.locator("[data-library-id]")).toHaveCount(0);
    });

    test("Library is in the main navigation and names the page", async ({ page }) => {
      await open(page);
      if (viewport.name === "phone") {
        await expect(
          page.getByRole("banner").getByText("Library", {
            exact: true,
          }),
        ).toBeVisible();
      } else {
        await expect(page.getByRole("link", { name: "Library", exact: true }))
          .toHaveAttribute("aria-current", "page");
      }
      await expect(page.getByText("Library · Soon")).toHaveCount(0);
    });
  });
}
