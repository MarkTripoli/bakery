import { expect, type Page, test } from "@playwright/test";
import { BLANK_WORKFLOW_DEFINITION } from "@bakery/contracts/blank-workflow-template";
import { compileWorkflowDocumentDetailed } from "@bakery/contracts/workflow-compiler";
import { defaultWorkflowCompilerCatalog } from "@bakery/contracts/workflow-compiler/default-catalog";
import { libraryFixture, type Options } from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";

registerPageHealth(test);

const WORLD: Options = { workflows: [], fullPresets: true };

const TEMPLATE_GLYPHS: readonly (readonly [string, string])[] = [
  ["Fixed coding", "code"],
  ["Coding with independent review", "shield"],
  ["Deliver: small change", "plan"],
  ["Deliver: outlined change", "scroll"],
  ["Deliver: designed change", "lanes"],
  ["Deliver: from requirements", "document"],
  ["Written content", "compose"],
  ["Video", "film"],
];

test.describe("new workflow dialog", () => {
  const open = async (page: Page, options: Options = WORLD) => {
    const seen = await libraryFixture(page, options);
    await page.goto("/library");
    await page.getByRole("button", { name: "New workflow" }).first().click();
    return seen;
  };
  const dialog = (page: Page) =>
    page.getByRole("dialog", { name: "New workflow" });
  const name = (page: Page) =>
    dialog(page).getByRole("textbox", { name: "Name" });

  test("while the steps are saved the dialog does not flash a retry state", async ({ page }) => {
    let letStepsThrough: () => void = () => {};
    const stepsHeld = new Promise<void>((resolve) => {
      letStepsThrough = resolve;
    });
    await open(page);
    await page.route(/\/v1\/workflows\/[^/]+\/versions$/, async (route) => {
      if (route.request().method() === "POST") await stepsHeld;
      await route.fallback();
    });
    await name(page).fill("Release notes");
    const submit = dialog(page).getByRole("button", {
      name: "Create blank workflow",
    });
    await submit.click();
    await expect(submit).toBeDisabled();
    await expect(dialog(page)).not.toContainText(
      "The copy already has this name.",
    );
    await expect(dialog(page).getByRole("button", { name: "Try again" }))
      .toHaveCount(0);
    letStepsThrough();
    await expect(page).toHaveURL(/\/library\/workflows\/[0-9a-f-]{36}$/);
  });

  test("a blank workflow is offered first, selected, and creates a draft that compiles", async ({ page }) => {
    const seen = await open(page);
    const cards = dialog(page).getByRole("radio");
    await expect(cards).toHaveCount(9);
    await expect(cards.first()).toHaveAccessibleName("Blank workflow");
    await expect(cards.first()).toBeChecked();
    await expect(dialog(page)).toContainText(
      "It starts as a draft with one agent step. Nothing runs until you publish it.",
    );
    await name(page).fill("Fix flaky tests");
    await dialog(page).getByRole("button", { name: "Create blank workflow" })
      .click();
    await expect(page).toHaveURL(/\/library\/workflows\/[0-9a-f-]{36}$/);
    expect(seen.created.map((row) => row.slug)).toEqual(["fix-flaky-tests"]);
    expect(seen.versionsCreated).toHaveLength(1);
    const posted = seen.versionsCreated[0]?.definition;
    expect(posted).toEqual(BLANK_WORKFLOW_DEFINITION);
    expect(posted?.steps?.map((step) => step.uses)).toEqual([
      "harness.implement",
    ]);
    const { result } = await compileWorkflowDocumentDetailed(posted, {
      catalog: defaultWorkflowCompilerCatalog(),
    });
    expect(result.ok).toBe(true);
  });

  test("a template card creates the draft from that template", async ({ page }) => {
    const seen = await open(page);
    await dialog(page).getByRole("radio", {
      name: "Coding with independent review",
    })
      .click();
    await expect(
      dialog(page).getByRole("radio", {
        name: "Coding with independent review",
      }),
    ).toBeChecked();
    await expect(dialog(page).getByRole("radio").first()).not.toBeChecked();
    await expect(dialog(page)).toContainText(
      "It starts as a draft copy of “Coding with independent review”. Nothing runs until you publish it.",
    );
    await name(page).fill("Reviewed coding");
    await dialog(page).getByRole("button", { name: "Create from template" })
      .click();
    await expect(page).toHaveURL(/\/library\/workflows\/[0-9a-f-]{36}$/);
    expect(seen.versionsCreated[0]?.definition).toMatchObject({
      name: "fixed-coding-reviewed",
    });
  });

  test("arrow keys, Home and End move the choice, and Enter creates", async ({ page, isMobile }) => {
    const seen = await open(page);
    const cards = dialog(page).getByRole("radio");
    await name(page).fill("Keyboard made");
    await name(page).press("Tab");
    await expect(cards.first()).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(cards.nth(1)).toBeFocused();
    await expect(cards.nth(1)).toBeChecked();
    await expect(cards.first()).not.toBeChecked();
    await page.keyboard.press("ArrowDown");
    await expect(cards.nth(1 + (isMobile ? 1 : 3))).toBeChecked();
    await page.keyboard.press("ArrowUp");
    await expect(cards.nth(1)).toBeChecked();
    await page.keyboard.press("ArrowLeft");
    await expect(cards.first()).toBeChecked();
    await page.keyboard.press("End");
    await expect(cards.last()).toBeFocused();
    await expect(cards.last()).toBeChecked();
    await page.keyboard.press("Home");
    await expect(cards.first()).toBeChecked();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Tab");
    await expect(dialog(page).getByRole("button", { name: "Cancel" }))
      .toBeFocused();
    await cards.nth(1).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/library\/workflows\/[0-9a-f-]{36}$/);
    expect(seen.versionsCreated[0]?.definition).toMatchObject({
      name: "fixed-coding",
    });
  });

  test("an empty name is refused where it is typed and nothing is sent", async ({ page }) => {
    const seen = await open(page);
    await dialog(page).getByRole("radio", { name: "Fixed coding" }).click();
    await dialog(page).getByRole("button", { name: "Create from template" })
      .click();
    await expect(dialog(page)).toContainText(
      "Enter a name for the workflow.",
    );
    await expect(name(page)).toHaveAttribute("aria-invalid", "true");
    expect(seen.created).toHaveLength(0);
    await expect(dialog(page).getByRole("radio", { name: "Fixed coding" }))
      .toBeChecked();
  });

  test("the dialog is a card grid on desktop and a full-screen sheet on a phone", async ({ page, isMobile }) => {
    await open(page);
    const box = await dialog(page).boundingBox();
    const cards = dialog(page).getByRole("radio");
    const first = await cards.nth(0).boundingBox();
    const second = await cards.nth(1).boundingBox();
    expect(box).not.toBeNull();
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    if (isMobile) {
      expect(box).toMatchObject({
        x: 0,
        y: 0,
        width: page.viewportSize()!.width,
        height: page.viewportSize()!.height,
      });
      expect(second!.x).toBe(first!.x);
      expect(second!.y).toBeGreaterThan(first!.y);
      await expect(
        dialog(page).getByRole("button", { name: "Create blank workflow" }),
      )
        .toBeInViewport();
    } else {
      expect(box!.width).toBeCloseTo(900, 0);
      expect(second!.y).toBe(first!.y);
      expect(second!.x).toBeGreaterThan(first!.x);
      const third = await cards.nth(2).boundingBox();
      expect(third!.y).toBe(first!.y);
      const fourth = await cards.nth(3).boundingBox();
      expect(fourth!.y).toBeGreaterThan(first!.y);
    }
    await expect(name(page)).toBeInViewport();
  });

  test("templates that are still loading show placeholder cards while Blank is ready", async ({ page }) => {
    const seen = await open(page, { ...WORLD, heldPresets: true });
    const group = dialog(page).getByRole("radiogroup", {
      name: "Start with",
    });
    await expect(group).toHaveAttribute("aria-busy", "true");
    await expect(dialog(page).getByRole("radio")).toHaveCount(1);
    await expect(dialog(page).getByRole("radio").first()).toBeChecked();
    await expect(
      dialog(page).getByRole("button", { name: "Create blank workflow" }),
    )
      .toBeEnabled();
    seen.releasePresets();
    await expect(dialog(page).getByRole("radio")).toHaveCount(9);
    await expect(group).not.toHaveAttribute("aria-busy", "true");
  });

  test("templates that fail to load say so, offer Try again, and keep Blank usable", async ({ page }) => {
    const seen = await open(page, { ...WORLD, failing: "presets" });
    await expect(dialog(page)).toContainText(
      "The templates could not be loaded. You can still create a blank workflow.",
    );
    await expect(dialog(page).getByRole("radio")).toHaveCount(1);
    const card = await dialog(page).getByRole("radio").boundingBox();
    const notice = await dialog(page).getByText(
      "The templates could not be loaded",
    )
      .boundingBox();
    expect(notice!.y - (card!.y + card!.height)).toBeLessThan(48);
    seen.failing = null;
    await dialog(page).getByRole("button", { name: "Try again" }).click();
    await expect(dialog(page).getByRole("radio")).toHaveCount(9);
    await expect(dialog(page)).not.toContainText("could not be loaded");
  });

  test("each template has its own glyph, the same one on its Library tile", async ({ page }) => {
    await libraryFixture(page, WORLD);
    await page.goto("/library");
    const builtIn = page.getByTestId("library-built-in");
    for (const [title, glyph] of TEMPLATE_GLYPHS) {
      await expect(
        builtIn.getByRole("link", { name: new RegExp(title) }).locator(
          `[data-ui-component="iconGlyph"][data-variant="${glyph}"]`,
        ),
      ).toHaveCount(1);
    }
    await page.getByRole("button", { name: "New workflow" }).first().click();
    for (const [title, glyph] of TEMPLATE_GLYPHS) {
      await expect(
        dialog(page).getByRole("radio", { name: title }).locator(
          `[data-ui-component="iconGlyph"][data-variant="${glyph}"]`,
        ),
      ).toHaveCount(1);
    }
  });
});

test.describe("desktop: a short window", () => {
  test.use({ viewport: { width: 1280, height: 620 } });

  test("only the cards scroll; the name and the buttons stay in view", async ({ page }) => {
    await libraryFixture(page, WORLD);
    await page.goto("/library");
    await page.getByRole("button", { name: "New workflow" }).first().click();
    const dialog = page.getByRole("dialog", { name: "New workflow" });
    const box = await dialog.boundingBox();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(620);
    await expect(dialog.getByRole("textbox", { name: "Name" }))
      .toBeInViewport();
    await expect(dialog.getByRole("button", { name: "Create blank workflow" }))
      .toBeInViewport();
    const scrolls = await dialog.getByRole("radiogroup").evaluate((group) =>
      group.scrollHeight > group.clientHeight
    );
    expect(scrolls).toBe(true);
  });
});
