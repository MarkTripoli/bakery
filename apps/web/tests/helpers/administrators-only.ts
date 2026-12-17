import { expect, type Page } from "@playwright/test";

export async function expectAdministratorsOnly(
  page: Page,
  { title, body, pageName, phone }: {
    readonly title: string;
    readonly body: string;
    readonly pageName: string;
    readonly phone: boolean;
  },
) {
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.getByText(body, { exact: true })).toBeVisible();
  const back = page.getByRole("link", {
    name: "Back to installation settings",
  });
  await expect(back).toBeVisible();
  await expect(back).toHaveAttribute("href", "/installation/settings");
  await expect(back).toHaveAttribute("data-variant", "button");
  if (phone) {
    await expect(page.locator("[data-slot=section-navigation-summary]"))
      .toContainText(pageName);
  } else {
    await expect(
      page.getByRole("navigation", { name: "Server" }).locator(
        'a[aria-current="page"]',
      ),
    ).toHaveText(pageName);
  }
}
