import type { Page } from "@playwright/test";

/**
 * On the phone profile the app shell keeps its sidebar in a navigation
 * drawer; open it so sidebar destinations are reachable. Wider profiles show
 * the sidebar inline and need nothing.
 */
export async function revealShellNavigation(page: Page): Promise<void> {
  await page.locator("main#bakery-main").waitFor();
  const opener = page.getByRole("button", {
    name: /^(Open navigation|Menu)$/,
  });
  if (await opener.isVisible()) await opener.click();
}

export async function switchOrganization(page: Page, name: string) {
  await revealShellNavigation(page);
  await page.getByRole("button", { name: /Switch organization$/ }).click();
  await page.getByRole("menu", { name: "Switch organization" })
    .getByRole("menuitem", { name }).click();
}

export async function collapseSidebar(page: Page) {
  await (await openAccountMenu(page, "Fixture Admin"))
    .getByRole("menuitem", { name: "Collapse sidebar" }).click();
}

export async function openAccountMenu(page: Page, name: string) {
  await revealShellNavigation(page);
  await page.getByRole("button", { name, exact: true }).click();
  return page.getByRole("menu", { name });
}
