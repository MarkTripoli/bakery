import type { Locator } from "@playwright/test";

export const chevronOffCentre = (select: Locator) =>
  select.evaluate((control) => {
    const centre = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.top + box.height / 2;
    };
    return Math.abs(
      centre(control.closest("label")!.querySelector("svg")!) - centre(control),
    );
  });
