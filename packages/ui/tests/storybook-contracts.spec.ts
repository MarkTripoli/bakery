import { expect, type Page, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  canonicalStories,
  catalog,
  openByTitle,
  openRuntimeFixture,
  renderedContainmentIssues,
  runtimeAssertions,
  storyPath,
  tokenManifest,
} from "./storybook-harness.ts";

async function expectCodeBlockFocus(page: Page) {
  await expect(
    page.locator('[data-ui-component="codeBlock"][data-state="overflowing"]'),
  ).toHaveAttribute("tabindex", "0");
  for (const state of ["default", "copied", "long-content"]) {
    const fixtures = page.locator(
      `[data-ui-component="codeBlock"][data-state="${state}"]`,
    );
    expect(await fixtures.count()).toBeGreaterThan(0);
    for (const fixture of await fixtures.all()) {
      await expect(fixture).not.toHaveAttribute("tabindex", "0");
    }
  }
}

test.describe("Storybook assertion contracts", () => {
  test("number TextInput preserves native bounds and keyboard stepping", async ({ page }) => {
    await openByTitle(page, "Bakery/Atoms/TextInput");
    const input = page.getByRole("spinbutton", {
      name: "Source line",
      exact: true,
    });
    await expect(input).toHaveAttribute("min", "1");
    await expect(input).toHaveAttribute("max", "100");
    await expect(input).toHaveAttribute("step", "1");
    await expect(input).toHaveValue("1");
    await input.press("ArrowUp");
    await expect(input).toHaveValue("2");
    await input.fill("101");
    expect(
      await input.evaluate((node: HTMLInputElement) =>
        node.validity.rangeOverflow
      ),
    ).toBe(true);
    await input.fill("0");
    expect(
      await input.evaluate((node: HTMLInputElement) =>
        node.validity.rangeUnderflow
      ),
    ).toBe(true);
    await input.fill("100");
    await input.press("ArrowUp");
    await expect(input).toHaveValue("100");
  });

  test("keeps the side navigation text whole in a narrow rail at 200% zoom", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await openByTitle(
      page,
      "Bakery/Organisms/SidebarNav",
      "viewportMode:zoom-200",
    );
    const rail = page.locator(".bakery-sidebar--labelled").first();
    await expect(rail.getByRole("button", { name: /New task/ })).toBeVisible();
    const title = rail.locator(".bakery-sidebar__recent-title").first();
    await expect(title).toHaveCSS("white-space", "nowrap");
    await expect(title).toHaveCSS("text-overflow", "ellipsis");
    await expect(title.locator("..")).toHaveAttribute(
      "title",
      await title.innerText(),
    );
    await expect(rail.locator(".bakery-application-rail__label").first())
      .toHaveCSS("hyphens", "auto");
    await expect(rail.getByRole("link", { name: "Automations", exact: true }))
      .toBeVisible();
    for (const block of ["user-menu", "workspace-switcher"]) {
      const trigger = rail.locator(`.bakery-${block}__trigger`);
      const name = rail.locator(`.bakery-${block}__name`);
      await expect(name).toHaveCSS("inline-size", "1px");
      await expect(trigger).toHaveAttribute("title", await name.innerText());
      await expect(rail.getByRole("button", { name: await name.innerText() }))
        .toBeVisible();
    }
    expect(
      await rail.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(0);
  });

  test("detects an accessibility defect outside the Button story", async ({ page }) => {
    await openByTitle(page, "Bakery/Atoms/Text");
    await page.locator(".storybook-story").evaluate((story) => {
      const image = document.createElement("img");
      image.src = "missing-accessibility-fixture.png";
      story.append(image);
    });
    const results = await new AxeBuilder({ page }).include("body").analyze();
    expect(results.violations.map((violation) => violation.id)).toContain(
      "image-alt",
    );
  });

  test("exposes named Icons and hides decorative Icons", async ({ page }) => {
    await openByTitle(page, "Bakery/Atoms/Icon");
    await expect(page.getByRole("img", { name: "Named small icon" }))
      .toBeVisible();
    await expect(page.getByRole("img", { name: "Named medium icon" }))
      .toBeVisible();
    const decorative = page.locator(".storybook-story svg[aria-hidden=true]");
    await expect(decorative).toHaveCount(1);
    await expect(decorative).not.toHaveAttribute("role", "img");
  });

  test("fails containment when a specimen overflows without an intentional annotation", async ({ page }) => {
    const fixture = await openRuntimeFixture(
      page,
      "bakery-atoms-text--contract",
      "desktop-light-fine",
      ["containment"],
    );
    await page.locator(".storybook-story").evaluate((story) => {
      story.innerHTML =
        '<div style="width: 10px"><span style="display: block; width: 100px">overflow fixture</span></div>';
    });
    await expect(runtimeAssertions(page, fixture.runtimeCase, fixture.context))
      .rejects.toMatchObject({ reason: "containment" });
  });

  test("does not report content that is not drawn as escaping its box", async ({ page }) => {
    await openByTitle(page, "Bakery/Atoms/Text");
    await page.locator(".storybook-story").evaluate((story) => {
      story.innerHTML =
        '<div style="position: relative; block-size: 20px"><span style="position: absolute; inset-block-start: 20px; block-size: 100px">open panel</span><span style="display: none">not drawn</span></div>';
    });
    expect(await page.evaluate(renderedContainmentIssues)).toEqual([]);
  });

  test("reports text that spills out through a wrapper with no box of its own", async ({ page }) => {
    await openByTitle(page, "Bakery/Atoms/Text");
    await page.locator(".storybook-story").evaluate((story) => {
      story.innerHTML =
        '<div style="inline-size: 10px; margin-inline-start: 40px"><span style="display: contents">unbrokenunbrokenunbroken</span></div>';
    });
    expect(
      (await page.evaluate(renderedContainmentIssues)).filter((issue) =>
        issue.includes("content escapes horizontally")
      ),
    ).not.toEqual([]);
  });

  test("rejects a truncation annotation without truncation CSS", async ({ page }) => {
    const fixture = await openRuntimeFixture(
      page,
      "bakery-atoms-text--contract",
      "desktop-light-fine",
      ["containment"],
    );
    await page.locator(".storybook-story").evaluate((story) => {
      story.innerHTML =
        '<div style="width: 10px"><span data-rail="truncation-allowed" style="display: block; width: 100px">overflow fixture</span></div>';
    });
    await expect(runtimeAssertions(page, fixture.runtimeCase, fixture.context))
      .rejects.toMatchObject({ reason: "containment" });
  });

  test("rejects semantic markers outside the owning component", async ({ page }) => {
    const fixture = await openRuntimeFixture(
      page,
      "bakery-atoms-button--contract",
      "desktop-light-fine",
      [],
    );
    const entry = catalog.entries.find((candidate) =>
      candidate.id === "ui.button"
    );
    if (!entry) throw new Error("missing Button catalog entry");
    await page.locator(".storybook-story").evaluate(
      (story, values) => {
        story.innerHTML = values.map((value) =>
          `<section data-state="${value}" data-variant="${value}">${value}</section>`
        ).join("");
      },
      [...(entry.states ?? []), ...(entry.variants ?? [])],
    );
    await expect(
      runtimeAssertions(page, fixture.runtimeCase, fixture.context, entry),
    ).rejects.toMatchObject({ reason: "semantic-coverage" });
  });

  test("rejects non-owner state classes and absent-state prose", async ({ page }) => {
    const fixture = await openRuntimeFixture(
      page,
      "bakery-molecules-tooltip--contract",
      "desktop-light-fine",
      [],
    );
    const entry = catalog.entries.find((candidate) =>
      candidate.id === "ui.tooltip"
    );
    if (!entry) throw new Error("missing Tooltip catalog entry");
    await page.locator(".storybook-story").evaluate((story, values) => {
      story.innerHTML = [
        ...values.map((value) =>
          `<section class="ui-tooltip--${value}" data-state="${value}" data-variant="${value}">${value}</section>`
        ),
        '<p data-semantic-absent-state="closed">Closed tooltip is absent.</p>',
      ].join("");
    }, [...(entry.states ?? []), ...(entry.variants ?? [])]);
    await expect(
      runtimeAssertions(page, fixture.runtimeCase, fixture.context, entry),
    ).rejects.toMatchObject({ reason: "semantic-coverage" });
  });

  test("prevents callers from overriding owner semantic metadata", async ({ page }) => {
    await openByTitle(page, "Bakery/Molecules/Tooltip");
    const owner = page.getByTestId("tooltip-owner-override");
    await expect(owner).toHaveAttribute("data-state", "closed");
    await expect(owner).toHaveAttribute("data-variant", "description");
  });

  test("ignores unexercised behavioral owner states", async ({ page }) => {
    const fixture = await openRuntimeFixture(
      page,
      "bakery-molecules-tooltip--contract",
      "desktop-light-fine",
      [],
    );
    const entry = catalog.entries.find((candidate) =>
      candidate.id === "ui.tooltip"
    );
    if (!entry) throw new Error("missing Tooltip catalog entry");
    const unexercisedStates = [
      "copied",
      "focus",
      "long-content",
      "overflowing",
      "pressed",
      "sorting",
      "truncated",
      "visited",
      "wrapped",
    ];
    await page.locator(".storybook-story").evaluate((story, states) => {
      story.innerHTML = states.map((state) =>
        `<span data-ui-component="tooltip" data-state="${state}">${state}</span>`
      ).join("");
    }, unexercisedStates);
    await expect(
      runtimeAssertions(page, fixture.runtimeCase, fixture.context, {
        ...entry,
        states: unexercisedStates,
        variants: [],
      }),
    ).rejects.toMatchObject({ reason: "semantic-coverage" });
  });

  test("ignores hidden owners for non-absence states", async ({ page }) => {
    const fixture = await openRuntimeFixture(
      page,
      "bakery-molecules-dialog--contract",
      "desktop-light-fine",
      [],
    );
    const entry = catalog.entries.find((candidate) =>
      candidate.id === "ui.dialog"
    );
    if (!entry) throw new Error("missing Dialog catalog entry");
    await page.locator(".storybook-story").evaluate((story) => {
      story.innerHTML =
        '<dialog data-ui-component="dialog" data-state="error" hidden>error</dialog>';
    });
    await expect(
      runtimeAssertions(page, fixture.runtimeCase, fixture.context, {
        ...entry,
        states: ["error"],
        variants: [],
      }),
    ).rejects.toMatchObject({ reason: "semantic-coverage" });
  });

  test("strips reserved owner metadata from nested native controls", async ({ page }) => {
    await openByTitle(page, "Bakery/Atoms/Checkbox");
    const input = page.getByTestId("checkbox-reserved-props");
    await expect(input).not.toHaveAttribute("data-ui-component");
    await expect(input).not.toHaveAttribute("data-state");
    await expect(input).not.toHaveAttribute("data-variant");
    const owner = input.locator("xpath=ancestor::label[1]");
    await expect(owner).toHaveAttribute("data-ui-component", "checkbox");
    await expect(owner).toHaveAttribute("data-state", "default");
    await expect(owner).toHaveAttribute("data-variant", "unchecked");
  });

  test("strips reserved owner metadata from Popover content", async ({ page }) => {
    await openByTitle(page, "Bakery/Molecules/Popover");
    const content = page.getByTestId("popover-reserved-props");
    await expect(content).not.toHaveAttribute("data-ui-component");
    await expect(content).not.toHaveAttribute("data-state");
    await expect(content).not.toHaveAttribute("data-variant");
    const owner = content.locator(
      'xpath=ancestor::*[@data-ui-component="popover"][1]',
    );
    await expect(owner).toHaveAttribute("data-state", "open");
    await expect(owner).toHaveAttribute("data-variant", "interactive");
  });

  test("ignores caller-forged nested component owners", async ({ page }) => {
    const fixture = await openRuntimeFixture(
      page,
      "bakery-molecules-popover--contract",
      "desktop-light-fine",
      [],
    );
    const entry = catalog.entries.find((candidate) =>
      candidate.id === "ui.popover"
    );
    if (!entry) throw new Error("missing Popover catalog entry");
    await page.locator('[data-ui-component="popover"]').first().evaluate(
      (owner) => {
        const forged = document.createElement("div");
        forged.dataset.state = "forged";
        forged.dataset.uiComponent = "popover";
        forged.dataset.variant = "forged";
        owner.append(forged);
      },
    );
    await expect(
      runtimeAssertions(page, fixture.runtimeCase, fixture.context, {
        ...entry,
        states: ["forged"],
        variants: ["forged"],
      }),
    ).rejects.toMatchObject({ reason: "semantic-coverage" });
  });

  test("focuses only the scrollable CodeBlock fixture", async ({ page }) => {
    await openByTitle(page, "Bakery/Organisms/CodeBlock");
    await expectCodeBlockFocus(page);
  });

  for (const variant of ["plain", "command"]) {
    test(`CodeBlock focus assertion rejects focusable ${variant} default`, async ({ page }) => {
      await openByTitle(page, "Bakery/Organisms/CodeBlock");
      const fixture = page.locator(
        `[data-ui-component="codeBlock"][data-state="default"][data-variant="${variant}"]`,
      );
      await expect(fixture).toHaveCount(1);
      await fixture.evaluate((element) =>
        element.setAttribute("tabindex", "0")
      );
      await expect(expectCodeBlockFocus(page)).rejects.toThrow();
    });
  }

  test("fails focus evidence when a focused element has no visible focus indicator", async ({ page }) => {
    const fixture = await openRuntimeFixture(
      page,
      "bakery-atoms-button--contract",
      "desktop-light-fine",
      ["focus"],
    );
    await page.addStyleTag({
      content:
        "*:focus, *:focus-visible { outline: none !important; box-shadow: none !important; }",
    });
    await expect(runtimeAssertions(page, fixture.runtimeCase, fixture.context))
      .rejects.toMatchObject({ reason: "focus-indicator" });
  });

  test("fails Axe evidence on an unnamed control", async ({ page }) => {
    const fixture = await openRuntimeFixture(
      page,
      "bakery-atoms-text--contract",
      "desktop-light-fine",
      ["axe"],
    );
    await page.locator(".storybook-story").evaluate((story) => {
      story.append(document.createElement("button"));
    });
    await expect(runtimeAssertions(page, fixture.runtimeCase, fixture.context))
      .rejects.toMatchObject({ reason: "axe", message: /button-name/ });
  });

  test("fails target-size evidence on an undersized control", async ({ page }) => {
    const fixture = await openRuntimeFixture(
      page,
      "bakery-atoms-text--contract",
      "desktop-light-fine",
      ["target-size"],
    );
    await page.locator(".storybook-story").evaluate((story) => {
      story.innerHTML = '<button style="width: 10px; height: 10px">x</button>';
    });
    await expect(runtimeAssertions(page, fixture.runtimeCase, fixture.context))
      .rejects.toMatchObject({ reason: "target-size" });
  });

  test("fails theme evidence when the observed theme is not the declared theme", async ({ page }) => {
    const fixture = await openRuntimeFixture(
      page,
      "bakery-atoms-text--contract",
      "desktop-light-fine",
      [],
    );
    await page.locator(".storybook-story").evaluate((story) => {
      story.closest("[data-theme]")?.setAttribute("data-theme", "dark");
    });
    await expect(runtimeAssertions(page, fixture.runtimeCase, fixture.context))
      .rejects.toMatchObject({ reason: "theme-mismatch" });
  });

  test("fails direction evidence when the declared direction is RTL but the story is LTR", async ({ page }) => {
    const fixture = await openRuntimeFixture(
      page,
      "bakery-atoms-text--contract",
      "rtl",
      [],
    );
    await page.locator(".storybook-story").evaluate((story) => {
      story.setAttribute("dir", "ltr");
    });
    await expect(runtimeAssertions(page, fixture.runtimeCase, fixture.context))
      .rejects.toMatchObject({ reason: "direction-mismatch" });
  });

  test("restores light tokens inside a dark theme", async ({ page }) => {
    const stories = await canonicalStories(page);
    const story = stories.find((entry) => entry.title === "Bakery/Atoms/Text");
    if (!story) throw new Error("missing Text Storybook story");
    await page.goto(
      `${storyPath(story.id)}&globals=${
        encodeURIComponent("theme:dark;direction:ltr;locale:en-US")
      }`,
    );
    await page.locator(".storybook-story").evaluate((specimen) => {
      for (const theme of ["dark", "light", "dark"]) {
        const scope = document.createElement("div");
        scope.dataset.theme = theme;
        const card = document.createElement("div");
        card.className = "theme-token-probe";
        scope.append(card);
        specimen.append(scope);
      }
    });
    const canvasRole = tokenManifest.roles.find((role) =>
      role.cssVariable === "--color-canvas"
    );
    if (!canvasRole) throw new Error("missing --color-canvas token role");
    const expected = canvasRole.values;
    const cardLocator = page.locator(".theme-token-probe");
    await expect(cardLocator).toHaveCount(3);
    const cards = await cardLocator.evaluateAll(
      (elements) =>
        elements.map((element) => ({
          theme: element.closest("[data-theme]")?.getAttribute("data-theme"),
          canvas: getComputedStyle(element).getPropertyValue("--color-canvas")
            .trim(),
        })),
    );
    if (!expected.light || !expected.dark) {
      throw new Error("canvas token role is missing a light or dark value");
    }
    const themeCss = await readFile(
      join(import.meta.dirname, "..", "src", "foundations", "theme.css"),
      "utf8",
    );
    const declared = (theme: "light" | "dark", value: string): string => {
      const alias = /^var\(--([\w-]+)\)$/.exec(value.trim());
      if (!alias) return value;
      const marker = theme === "light"
        ? ':root,\n[data-theme="light"] {'
        : '\n[data-theme="dark"] {';
      const start = themeCss.indexOf(marker);
      const block = themeCss.slice(start, themeCss.indexOf("\n}\n", start));
      const match = new RegExp(`--${alias[1]}:\\s*([^;]+);`).exec(block);
      if (!match) {
        throw new Error(`${theme} theme does not declare --${alias[1]}`);
      }
      return declared(theme, match[1]!);
    };
    expect(cards.find((card) => card.theme === "light")?.canvas.toLowerCase())
      .toBe(declared("light", expected.light).toLowerCase());
    expect(cards.find((card) => card.theme === "dark")?.canvas.toLowerCase())
      .toBe(declared("dark", expected.dark).toLowerCase());
  });
});

test("the five wrapping surfaces hyphenate only in narrow columns", async ({ page }) => {
  const surfaces = [
    ["Bakery/Molecules/StepList", ".ui-step-list"],
    ["Bakery/Molecules/AccessCard", ".ui-access-card"],
    ["Bakery/Organisms/QuestionCard", ".ui-question-card"],
    ["Bakery/Organisms/AccessOffer", ".ui-access-offer"],
    [
      "Bakery/Templates/IntegrationAppRegistration",
      ".ui-integration-app-registration",
    ],
  ] as const;
  for (
    const [width, globals, hyphens] of [
      [320, "viewportMode:zoom-200", "auto"],
      [1440, "viewportMode:desktop", "manual"],
    ] as const
  ) {
    await page.setViewportSize({ width, height: 900 });
    for (const [title, surface] of surfaces) {
      await openByTitle(page, title, globals);
      await expect(
        page.locator(`${surface} > *`).first(),
        `${title} at ${width}`,
      ).toHaveCSS("hyphens", hyphens);
    }
  }
});

test("the app registration title stays whole at 200% zoom", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await openByTitle(
    page,
    "Bakery/Templates/IntegrationAppRegistration",
    "viewportMode:zoom-200",
  );
  const title = page
    .locator(".ui-integration-app-registration__heading .ui-heading")
    .first();
  await expect(title).toHaveText("Integrations");
  expect(
    await title.evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getClientRects().length;
    }),
  ).toBe(1);
});
