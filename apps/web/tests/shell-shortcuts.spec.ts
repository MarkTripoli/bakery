import { expect, type Page, test } from "@playwright/test";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";

async function openWork(page: Page, colorScheme: "light" | "dark" = "light") {
  await page.emulateMedia({ colorScheme });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route(
    "**/v1/**",
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await mockAuthenticatedSession(page);
  await page.goto("/tasks");
  await page.locator("main#bakery-main").waitFor();
}

const commandInput = (page: Page) => page.getByRole("combobox");

test("Ctrl+K opens the command menu with the search focused and Escape closes it", async ({ page }) => {
  await openWork(page);
  await expect(commandInput(page)).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await expect(commandInput(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(commandInput(page)).toHaveCount(0);
});

test("the command menu goes to a screen the person picks", async ({ page }) => {
  await openWork(page);
  await page.keyboard.press("Control+k");
  await page.keyboard.type("machines");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/machines/);
  await expect(commandInput(page)).toHaveCount(0);
});

test("C opens a new task, but not while typing in the command menu", async ({ page }) => {
  await openWork(page);
  await page.keyboard.press("Control+k");
  await page.keyboard.type("c");
  await expect(page).toHaveURL(/\/tasks$/);
  await expect(commandInput(page)).toHaveValue("c");
  await page.keyboard.press("Escape");
  await page.keyboard.press("c");
  await expect(page).toHaveURL(/\/tasks\/new/);
});

test("L switches the theme outside text fields", async ({ page }) => {
  await openWork(page);
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-theme", "light");
  await page.keyboard.press("l");
  await expect(html).toHaveAttribute("data-theme", "dark");
  await page.keyboard.press("l");
  await expect(html).toHaveAttribute("data-theme", "light");
});

test("the collapsed sidebar is remembered after a reload", async ({ page }) => {
  await openWork(page);
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(page.getByRole("button", { name: "Expand sidebar" }))
    .toBeVisible();
  await page.reload();
  await page.locator("main#bakery-main").waitFor();
  await expect(page.getByRole("button", { name: "Expand sidebar" }))
    .toBeVisible();
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await page.reload();
  await page.locator("main#bakery-main").waitFor();
  await expect(page.getByRole("button", { name: "Collapse sidebar" }))
    .toBeVisible();
});

const veilBrightness = (element: Element, pseudo: string) => {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, 1, 1);
  const veil = getComputedStyle(element, pseudo);
  context.globalAlpha = Number(veil.opacity);
  context.fillStyle = veil.backgroundColor;
  context.fillRect(0, 0, 1, 1);
  return Math.max(
    ...Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3),
  );
};

for (const scheme of ["light", "dark"] as const) {
  test(`the command menu scrim darkens the page in ${scheme}`, async ({ page }) => {
    await openWork(page, scheme);
    await page.keyboard.press("Control+k");
    const scrim = page.locator(".ui-command-overlay");
    await expect(scrim).toBeVisible();
    expect(await scrim.evaluate(veilBrightness, "::before")).toBeLessThan(200);
  });

  test(`the phone navigation sheet scrim darkens the page in ${scheme}`, async ({ page }) => {
    await openWork(page, scheme);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "More", exact: true }).click();
    const sheet = page.locator("dialog[open]");
    await expect(sheet).toBeVisible();
    expect(await sheet.evaluate(veilBrightness, "::backdrop")).toBeLessThan(
      200,
    );
  });
}

test("command rows are 34 px tall", async ({ page }) => {
  await openWork(page);
  await page.keyboard.press("Control+k");
  const row = page.locator(".ui-command ul button").first();
  await expect(row).toBeVisible();
  const box = (await row.boundingBox())!;
  expect(Math.round(box.height)).toBe(34);
});

test("the collapsed rail is 56 px wide and every icon names itself", async ({ page }) => {
  await openWork(page);
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  const rail = page.locator(".bakery-sidebar--compact");
  await expect(rail).toBeVisible();
  await expect.poll(async () => Math.round((await rail.boundingBox())!.width))
    .toBe(56);
  const titles = await page.locator(".bakery-application-rail__link")
    .evaluateAll(
      (links) => links.map((link) => link.getAttribute("title")),
    );
  expect(titles).toContain("Issues");
  expect(titles.every((title) => title !== null && title !== "")).toBe(true);
  const overflow = await rail.evaluate((element) =>
    element.scrollWidth - element.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
