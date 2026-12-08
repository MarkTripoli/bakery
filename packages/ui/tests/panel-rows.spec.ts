import { expect, type Locator, test } from "@playwright/test";
import { openRuntimeFixture } from "./storybook-harness.ts";

function rowLayout(card: Locator) {
  return card.evaluate((panel) => {
    const style = (element: Element) => getComputedStyle(element);
    const rows = [...panel.querySelectorAll(".ui-list-row")];
    const head = panel.querySelector(".ui-panel-head");
    return {
      textStarts: [
        ...new Set(
          [
            ...panel.querySelectorAll(
              ".ui-panel-head__title, .ui-list-row__title",
            ),
          ].map((text) => Math.round(text.getBoundingClientRect().left)),
        ),
      ].length,
      linesAboveFirst: (head ? parseFloat(style(head).borderBottomWidth) : 0) +
        parseFloat(style(rows[0]!).borderTopWidth),
      lineBetween: parseFloat(style(rows[1]!).borderTopWidth),
      lineUnderLast: parseFloat(style(rows.at(-1)!).borderBottomWidth),
      dividerColorMatchesHead: head
        ? style(rows[1]!).borderTopColor === style(head).borderBottomColor
        : true,
    };
  });
}

test("card rows line up and draw one divider, wrapped in a list or not", async ({ page }) => {
  await openRuntimeFixture(
    page,
    "bakery-molecules-panel--contract",
    "desktop-light-fine",
    [],
  );
  for (const name of ["Recent runs", "Audit events", "Machines"]) {
    expect(await rowLayout(page.getByRole("region", { name })), name).toEqual({
      textStarts: 1,
      linesAboveFirst: name === "Machines" ? 0 : 1,
      lineBetween: 1,
      lineUnderLast: 0,
      dividerColorMatchesHead: true,
    });
  }
  const last = page.getByRole("button", { name: "northwind/storefront" });
  await last.focus();
  expect(
    await last.evaluate((control) => [
      getComputedStyle(control).borderEndStartRadius,
      getComputedStyle(control).borderEndEndRadius,
    ]),
  ).not.toContain("0px");
});
