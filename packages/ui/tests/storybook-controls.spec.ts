import { expect, test } from "@playwright/test";
import {
  baseURL,
  canonicalStories,
  openByTitle,
  storyPath,
  sweepTimeoutMs,
  waitForSpecimen,
} from "./storybook-harness.ts";

test.describe("Storybook coarse controls", () => {
  test("keeps every canonical coarse interaction at least 44px", async ({ browser }) => {
    test.setTimeout(sweepTimeoutMs());
    const context = await browser.newContext({
      baseURL,
      hasTouch: true,
      isMobile: true,
      viewport: { width: 1280, height: 960 },
    });
    const page = await context.newPage();
    try {
      expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches))
        .toBe(true);
      for (const story of await canonicalStories(page)) {
        await page.goto(
          `${storyPath(story.id)}&globals=${
            encodeURIComponent("pointer:coarse")
          }`,
        );
        await waitForSpecimen(page);
        const undersized = await page.locator(
          "a, button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], label:has(input:not([type=hidden]))",
        ).evaluateAll((elements) =>
          elements.flatMap((element) => {
            const style = getComputedStyle(element);
            const rectangle = element.getBoundingClientRect();
            // A skip link is clipped to nothing until it has focus: it is not
            // a target at rest, so it is measured as the target it becomes.
            if (
              element instanceof HTMLElement &&
              element.classList.contains("bakery-app-shell__skip-link")
            ) {
              element.focus();
              // A specimen that cannot hold focus has no target to measure.
              if (document.activeElement !== element) return [];
              const focused = element.getBoundingClientRect();
              element.blur();
              return focused.width >= 44 && focused.height >= 44 ? [] : [{
                role: "skip-link-focused",
                text: element.textContent?.trim().slice(0, 80),
                width: focused.width,
                height: focused.height,
              }];
            }
            if (
              element instanceof HTMLInputElement &&
              ["checkbox", "radio"].includes(element.type) &&
              element.closest("label")
            ) return [];
            if (
              style.display === "none" || style.visibility === "hidden" ||
              rectangle.width === 0 || rectangle.height === 0 ||
              Number(style.opacity) === 0
            ) return [];
            return rectangle.width >= 44 && rectangle.height >= 44 ? [] : [{
              role: element.getAttribute("role"),
              text: element.textContent?.trim().slice(0, 80),
              width: rectangle.width,
              height: rectangle.height,
            }];
          })
        );
        expect(undersized, story.title).toEqual([]);
      }
    } finally {
      await context.close();
    }
  });

  test("keeps two Tabs instances isolated with unique IDs", async ({ page }) => {
    await openByTitle(page, "Bakery/Molecules/Tabs");
    const taskTabs = page.getByRole("tablist", { name: "Task views" });
    const projectTabs = page.getByRole("tablist", { name: "Project views" });
    await expect(taskTabs).toBeVisible();
    await expect(projectTabs).toBeVisible();
    const projectBefore = await projectTabs.getByRole("tab").evaluateAll(
      (tabs) => tabs.map((tab) => tab.getAttribute("aria-selected")),
    );
    const ids = await page.locator('[role="tab"], [role="tabpanel"]')
      .evaluateAll((elements) => elements.map((element) => element.id));
    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    const taskTab = taskTabs.getByRole("tab").first();
    await taskTab.focus();
    await taskTab.press("ArrowRight");
    await expect(taskTabs.getByRole("tab").nth(1)).toBeFocused();
    await expect(taskTabs.getByRole("tab").nth(1)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      await projectTabs.getByRole("tab").evaluateAll((tabs) =>
        tabs.map((tab) => tab.getAttribute("aria-selected"))
      ),
    ).toEqual(projectBefore);
  });

  test("skips disabled Tabs for arrows, Home, and End", async ({ page }) => {
    await openByTitle(page, "Bakery/Molecules/Tabs");
    const tabs = page.getByRole("tablist", { name: "Disabled views" })
      .getByRole("tab");
    await tabs.first().focus();
    await tabs.first().press("ArrowRight");
    await expect(tabs.nth(2)).toBeFocused();
    await expect(tabs.nth(2)).toHaveAttribute("aria-selected", "true");
    await tabs.nth(2).press("ArrowLeft");
    await expect(tabs.first()).toBeFocused();
    await tabs.first().press("End");
    await expect(tabs.nth(2)).toBeFocused();
    await tabs.nth(2).press("Home");
    await expect(tabs.first()).toBeFocused();
  });

  test("associates and announces SearchField result updates", async ({ page }) => {
    await openByTitle(page, "Bakery/Molecules/SearchField");
    const search = page.getByTestId("results-search");
    await expect(search).toHaveAccessibleDescription("2 matching tasks");
    await search.fill("");
    await expect(search).toBeFocused();
    await expect(search).toHaveAccessibleDescription("No matching tasks");
    await search.fill("work");
    await expect(search).toBeFocused();
    await expect(search).toHaveAccessibleDescription("2 matching tasks");
    await expect(
      page.getByRole("status").filter({ hasText: "2 matching tasks" }),
    ).toBeVisible();
  });

  test("preserves caller-provided SearchField ARIA state", async ({ page }) => {
    await openByTitle(page, "Bakery/Molecules/SearchField");
    const search = page.getByTestId("external-search-state");
    await expect(search).toHaveAttribute("aria-busy", "true");
    await expect(search).toHaveAttribute("aria-invalid", "true");
  });

  test("never lets the PasswordInput value render under the reveal toggle", async ({ page }) => {
    for (const direction of ["ltr", "rtl"] as const) {
      await openByTitle(
        page,
        "Bakery/Molecules/PasswordInput",
        `direction:${direction}`,
      );
      const overlaps = await page.locator(".ui-password-input").evaluateAll(
        (wrappers) =>
          wrappers.map((wrapper) => {
            const field = wrapper.querySelector("input")!;
            const toggle = wrapper.querySelector(".ui-icon-button")!;
            const fieldStyle = getComputedStyle(field);
            const fieldRect = field.getBoundingClientRect();
            const toggleRect = toggle.getBoundingClientRect();
            // Positive = the padded text area extends past the toggle (overlap); negative/zero =
            // a real gap. The reserved padding sits on the toggle's side regardless of direction,
            // so the same sign convention holds whichever inline edge the toggle mirrors to.
            return fieldStyle.direction === "rtl"
              ? toggleRect.right -
                (fieldRect.left + parseFloat(fieldStyle.paddingLeft))
              : (fieldRect.right - parseFloat(fieldStyle.paddingRight)) -
                toggleRect.left;
          }),
      );
      expect(overlaps.length, direction).toBeGreaterThan(0);
      for (const overlap of overlaps) {
        expect(overlap, direction).toBeLessThanOrEqual(0);
      }
    }
  });

  test("keeps the OneTimeCodeInput field monospaced", async ({ page }) => {
    await openByTitle(page, "Bakery/Molecules/OneTimeCodeInput");
    const fontFamily = await page.locator(".ui-one-time-code-input").first()
      .evaluate((field) => getComputedStyle(field).fontFamily);
    expect(fontFamily).toContain("Geist Mono");
  });

  test("keeps one centred card under a header row across breakpoints", async ({ page }) => {
    for (const direction of ["ltr", "rtl"] as const) {
      await openByTitle(
        page,
        "Bakery/Templates/AuthEntry",
        `direction:${direction}`,
      );
      for (const width of [390, 900, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const entries = await page.locator(".ui-auth-entry").evaluateAll((
          nodes,
        ) =>
          nodes.map((entry) => {
            const rect = entry.getBoundingClientRect();
            const header = entry.querySelector(".ui-auth-entry__header")!;
            const column = entry.querySelector(".ui-auth-entry__column")!;
            const columnRect = column.getBoundingClientRect();
            const headerRect = header.getBoundingClientRect();
            const columnStyle = getComputedStyle(column);
            const brand = column.querySelector(".ui-auth-entry__brand")!;
            const card = column.querySelector(".ui-panel")!;
            const brandRect = brand.getBoundingClientRect();
            const cardRect = card.getBoundingClientRect();
            const columnContentWidth = columnRect.width -
              parseFloat(columnStyle.paddingLeft) -
              parseFloat(columnStyle.paddingRight);
            return {
              brandPanes: entry.querySelectorAll(
                ".ui-auth-entry__brand-pane, .ui-auth-entry__steps",
              ).length,
              columnWidth: columnContentWidth,
              gutter: parseFloat(columnStyle.paddingLeft),
              entryWidth: rect.width,
              columnCentred: Math.abs(
                (columnRect.left + columnRect.right) / 2 -
                  (rect.left + rect.right) / 2,
              ),
              columnBelowHeader: columnRect.top >= headerRect.bottom,
              headerBorder: getComputedStyle(header).borderBottomWidth,
              brandAboveCard: brandRect.bottom <= cardRect.top,
              cardWidth: cardRect.width,
            };
          })
        );
        const label = `${direction}/${width}`;
        expect(entries.length, label).toBe(2);
        for (const entry of entries) {
          expect(entry.brandPanes, label).toBe(0);
          expect(entry.brandAboveCard, label).toBe(true);
          expect(entry.headerBorder, label).toBe("0px");
          expect(entry.columnBelowHeader, label).toBe(true);
          expect(entry.columnWidth, label).toBeLessThanOrEqual(416);
          expect(entry.columnWidth, label).toBeGreaterThanOrEqual(
            Math.min(entry.entryWidth - 2 * entry.gutter, 416) - 1,
          );
          expect(Math.abs(entry.cardWidth - entry.columnWidth), label)
            .toBeLessThanOrEqual(1);
          expect(entry.columnCentred, label).toBeLessThan(1);
        }
      }
    }
  });
});
