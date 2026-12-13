import { expect, type Locator, type Page } from "@playwright/test";

const TRANSPARENT = "rgba(0, 0, 0, 0)";

async function resolveToken(page: Page, token: string): Promise<string> {
  return await page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.background = `var(${name})`;
    document.body.append(probe);
    const resolved = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return resolved;
  }, token);
}

export async function expectQuietButtonInTableCell(
  button: Locator,
): Promise<void> {
  await expect(button).toHaveCSS("background-color", TRANSPARENT);
}

async function textStartX(target: Locator): Promise<number> {
  return await target.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node !== null && (node.textContent ?? "").trim() === "") {
      node = walker.nextNode();
    }
    if (node === null) throw new Error("no text in target");
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect().left;
  });
}

export async function expectLabelOnTextLine(
  button: Locator,
  text: Locator,
): Promise<void> {
  const label = await textStartX(button);
  const line = await textStartX(text);
  expect(Math.abs(label - line)).toBeLessThanOrEqual(1);
}

export async function expectQuietHoverStandsOutInHoveredRow(
  button: Locator,
  row: Locator,
): Promise<void> {
  const page = button.page();
  const rowHover = await resolveToken(page, "--muted");
  const buttonHover = await resolveToken(page, "--accent-wash");
  expect(buttonHover).not.toBe(rowHover);
  expect(buttonHover).not.toBe(TRANSPARENT);
  await button.hover();
  await expect(row).toHaveCSS("background-color", rowHover);
  await expect(button).toHaveCSS("background-color", buttonHover);
}
