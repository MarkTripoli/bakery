import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

async function open(page: Page) {
  await page.goto(
    "/iframe.html?id=bakery-organisms-codeeditor--contract&viewMode=story",
  );
  const yaml = page.getByTestId("code-yaml");
  await expect(yaml.locator(".ui-syntax-key").first()).toBeVisible();
  return yaml;
}

test("colours each language and numbers its lines", async ({ page }) => {
  const yaml = await open(page);
  await expect(yaml.locator(".ui-syntax-comment")).toHaveText("# every push");
  await expect(yaml.locator(".ui-syntax-key").first()).toHaveText("name");
  await expect(yaml.locator(".ui-syntax-string").first()).toBeVisible();
  await expect(yaml.locator(".ui-syntax-literal")).toHaveText(["2", "true"]);
  await expect(yaml.locator(".cm-lineNumbers")).toContainText("5");
  const markdown = page.getByTestId("code-markdown");
  await expect(
    markdown.locator(".ui-syntax-heading", { hasText: "Review a change" }),
  ).toHaveCSS("font-weight", "600");
  const marker = markdown.locator(".ui-syntax-marker").first();
  await expect(marker).toHaveText("#");
  await expect(marker).toHaveCSS("color", "rgb(93, 102, 117)");
  await expect(markdown.locator(".ui-syntax-key").first()).toHaveText("name");
  await expect(page.getByTestId("code-shell").locator(".ui-syntax-comment"))
    .toBeVisible();
  await expect(yaml.locator(".cm-editor"))
    .toHaveCSS("font-variant-ligatures", "none");
  const axe = await new AxeBuilder({ page }).include("#storybook-root")
    .analyze();
  expect(axe.violations).toEqual([]);
});

test("Tab indents by two spaces until Escape lets it leave", async ({ page }) => {
  await open(page);
  const field = page.getByRole("textbox", {
    name: "Workflow file",
    exact: true,
  });
  await field.click();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.press("Tab");
  await expect(field).toBeFocused();
  await expect(field.locator(".cm-line").first())
    .toHaveText("  # every push", { useInnerText: true });
  await page.keyboard.press("Shift+Tab");
  await expect(field.locator(".cm-line").first())
    .toHaveText("# every push", { useInnerText: true });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  await expect(field).not.toBeFocused();
});

test("a read-only file takes no typing and Tab moves past it", async ({ page }) => {
  await open(page);
  const field = page.getByRole("textbox", { name: "Script, read only" });
  await expect(field).toHaveAttribute("aria-readonly", "true");
  await field.click();
  const before = await field.innerText();
  await page.keyboard.type("x");
  await expect(field).toHaveText(before, { useInnerText: true });
  await page.keyboard.press("Tab");
  await expect(field).not.toBeFocused();
});

test("F8 and Shift+F8 walk the problems and read each one out", async ({ page }) => {
  await page.goto(
    "/iframe.html?id=bakery-organisms-codeeditor--contract&viewMode=story",
  );
  const field = page.getByRole("textbox", {
    name: "Workflow file with problems",
  });
  await expect(page.locator(".ui-code-editor__problem").first()).toBeVisible();
  await field.click();
  await page.keyboard.press("ControlOrMeta+Home");
  const editor = page.getByTestId("code-problems");
  const current = editor.locator(".cm-lineNumbers .cm-activeLineGutter");
  const announced = editor.locator(".cm-announced");
  await page.keyboard.press("F8");
  await expect(current).toHaveText("3");
  await expect(announced).toHaveText(
    "Line 3, column 10. Retries must be a whole number of at least 3.",
  );
  await page.keyboard.press("F8");
  await expect(current).toHaveText("5");
  await expect(announced).toHaveText(
    "Line 5, column 9. This branch is not in the repository.",
  );
  await page.keyboard.press("F8");
  await expect(current).toHaveText("3");
  await page.keyboard.press("Shift+F8");
  await expect(current).toHaveText("5");
  await page.keyboard.press("Shift+F8");
  await expect(current).toHaveText("3");
  await expect(field).toBeFocused();
});
