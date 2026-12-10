import { expect, type Locator, type Page } from "@playwright/test";

const SECTION_IDS: Readonly<Record<string, string>> = {
  Overview: "overview",
  Work: "work",
  "Checks and software": "checks",
  Accounts: "accounts",
  Models: "models",
};

const PHONE_WIDTH = 744;

export const onPhone = (page: Page): boolean =>
  (page.viewportSize()?.width ?? PHONE_WIDTH) < PHONE_WIDTH;

export const sectionPicker = (page: Page): Locator =>
  page.getByRole("combobox", { name: "Machine sections" });

export function sectionEntry(page: Page, label: string): Locator {
  return onPhone(page)
    ? sectionPicker(page).locator("option", { hasText: label })
    : page.getByRole("tab", { name: new RegExp(`^${label}`) });
}

export async function openMachineSection(
  page: Page,
  label: string,
): Promise<void> {
  const id = SECTION_IDS[label];
  if (id === undefined) throw new Error(`No machine section named ${label}`);
  if (onPhone(page)) {
    await sectionPicker(page).selectOption(id);
  } else {
    await page.getByRole("tab", { name: new RegExp(`^${label}`) }).click();
  }
  await expect(page).toHaveURL(
    new RegExp(
      id === "overview" ? "/machines/[^/]+/?$" : `/machines/[^/]+/${id}`,
    ),
  );
}

export async function expectSectionOpen(
  page: Page,
  label: string,
): Promise<void> {
  const id = SECTION_IDS[label];
  if (onPhone(page)) {
    await expect(sectionPicker(page)).toHaveValue(id ?? "");
  } else {
    await expect(sectionEntry(page, label)).toHaveAttribute(
      "aria-selected",
      "true",
    );
  }
}
