import { expect, type Page, test } from "@playwright/test";
import { libraryFixture, type Options } from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

const PATH = "/library/workflows/templates";
const cards = (page: Page) =>
  page.getByTestId("workflow-templates").getByRole("listitem");

async function open(page: Page, options: Options = {}) {
  const seen = await libraryFixture(page, options);
  await page.goto(PATH);
  await expect(
    page.getByRole("heading", { name: "Start from a template", level: 1 }),
  ).toBeVisible();
  return seen;
}

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: workflow templates`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("every team's templates show their steps and whether they ask a person", async ({ page }) => {
      await open(page);
      await expect(cards(page)).toHaveCount(8);
      await expect(page.getByRole("status").filter({ hasText: "templates" }))
        .toHaveText("8 templates");
      const leads = page.getByTestId("template-qualify-inbound-leads");
      await expect(leads).toContainText("Qualify inbound leads");
      await expect(leads).toContainText("Sales");
      await expect(leads).toContainText("4 steps · Asks a person");
      await still(page, "templates-all");
    });

    test("a team and a search narrow the list, and an empty result offers a way back", async ({ page }) => {
      await open(page);
      await page.getByRole("radio", { name: "Finance" }).click();
      await expect(cards(page)).toHaveCount(2);
      await expect(cards(page).first()).toContainText("Approve an expense");
      await still(page, "templates-finance");
      await page.getByRole("searchbox", { name: "Search templates" }).fill(
        "refund",
      );
      await expect(page.getByText("No templates match")).toBeVisible();
      await still(page, "templates-none");
      await page.getByRole("button", { name: "Show every template" }).click();
      await expect(cards(page)).toHaveCount(8);
    });

    test("using a template makes a draft workflow with its steps", async ({ page }) => {
      const seen = await open(page);
      await page.getByRole("button", {
        name: "Use the Triage new tickets template",
      }).click();
      const dialog = page.getByRole("dialog", { name: "Use this template" });
      await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue(
        "Triage new tickets",
      );
      await expect(dialog).toContainText(
        "Your workflow starts as a draft. Nothing runs until you publish it.",
      );
      await still(page, "templates-use");
      await dialog.getByRole("button", { name: "Make my workflow" }).click();
      await expect(page).toHaveURL(
        /\/library\/workflows\/[0-9a-f-]{36}\/edit$/,
      );
      expect(seen.created.map((row) => row.name)).toEqual([
        "Triage new tickets",
      ]);
      const made = seen.versionsCreated[0]?.definition as {
        name: string;
        steps: { id: string }[];
      };
      expect(made.name).toBe("triage-new-tickets");
      expect(made.steps.map((step) => step.id)).toEqual([
        "triage",
        "route",
        "routed",
      ]);
      await expect(
        page.locator("[data-card]").filter({
          hasText: "Read and sort the ticket",
        }),
      ).toBeVisible();
      await still(page, "templates-made-editor");
    });

    test("while access loads, no member notice or disabled buttons flash", async ({ page }) => {
      await libraryFixture(page);
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route("**/effective-access", async (route) => {
        await held;
        await route.fallback();
      });
      await page.goto(PATH);
      await expect(cards(page)).toHaveCount(8);
      await expect(
        page.getByText(
          "An organization administrator can turn a template into a workflow.",
        ),
      ).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^Use the / }))
        .toHaveCount(0);
      release();
      await expect(
        page.getByRole("button", {
          name: "Use the Triage new tickets template",
        }),
      ).toBeEnabled();
      await expect(
        page.getByText(
          "An organization administrator can turn a template into a workflow.",
        ),
      ).toHaveCount(0);
    });

    test("a member sees the templates but cannot use one, and is told why", async ({ page }) => {
      await open(page, { role: "developer" });
      await expect(
        page.getByText(
          "An organization administrator can turn a template into a workflow.",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Use the Approve a refund template" }),
      ).toBeDisabled();
    });
  });
}
