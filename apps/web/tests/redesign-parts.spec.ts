import { expect, type Page, test } from "@playwright/test";

const GALLERY = "/__fixtures__/components";

async function openGallery(page: Page, scheme: "light" | "dark") {
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto(GALLERY);
  await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
  await expect(page.locator("[data-slot='redesign-parts']")).toBeVisible();
}

function backgroundOf(page: Page, selector: string) {
  return page.locator(selector).first().evaluate((element) =>
    getComputedStyle(element).backgroundColor
  );
}

test("dark ground is near black and panels are translucent without a card blur", async ({ page }) => {
  await openGallery(page, "dark");
  expect(await backgroundOf(page, "[data-slot='component-gallery']"))
    .toBe("oklch(0.139 0.003 246.3)");
  const panel = page.locator("[data-slot='panel']").first();
  const glass = await panel.evaluate((element) => {
    const style = getComputedStyle(element);
    return { fill: style.backgroundColor, blur: style.backdropFilter };
  });
  expect(glass.fill).toContain("/ 0.043");
  expect(glass.blur).toBe("none");
});

test("reduced transparency makes panels solid", async ({ page }) => {
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-transparency", value: "reduce" }],
  });
  await openGallery(page, "dark");
  const panel = page.locator("[data-slot='panel']").first();
  const solid = await panel.evaluate((element) => {
    const style = getComputedStyle(element);
    return { fill: style.backgroundColor, blur: style.backdropFilter };
  });
  expect(solid.fill).not.toContain("/");
  expect(solid.blur).toBe("none");
});

test("fonts load from this origin only", async ({ page }) => {
  const fontOrigins: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "font") {
      fontOrigins.push(new URL(request.url()).origin);
    }
  });
  await openGallery(page, "light");
  const loaded = await page.evaluate(async () =>
    (await document.fonts.load("500 16px Inter")).length
  );
  expect(loaded).toBeGreaterThan(0);
  const origin = new URL(page.url()).origin;
  expect(fontOrigins.length).toBeGreaterThan(0);
  expect(fontOrigins.every((each) => each === origin)).toBe(true);
});

test("list states and controls say what they are", async ({ page }) => {
  await openGallery(page, "light");
  const parts = page.locator("[data-slot='redesign-parts']");
  await expect(parts.getByRole("alert")).toContainText("Tasks did not load");
  await expect(parts.getByRole("status", { name: "Loading tasks" }))
    .toHaveAttribute("aria-busy", "true");
  await expect(parts.getByText("You do not have access")).toBeVisible();
  await expect(parts.getByRole("searchbox", { name: "Search tasks" }))
    .toBeVisible();
  const period = parts.getByRole("radiogroup", { name: "Period" });
  await period.getByRole("radio", { name: "30 days" }).click();
  await expect(period.getByRole("radio", { name: "30 days" })).toBeChecked();
  await expect(parts.getByRole("progressbar", { name: "Agent time used" }))
    .toHaveAttribute("aria-valuenow", "48");
});

for (const scheme of ["light", "dark"] as const) {
  test(`shared parts pass text contrast in ${scheme}`, async ({ page }) => {
    await openGallery(page, scheme);
    const failures = await page.locator("[data-slot='redesign-parts']")
      .evaluate((root) => {
        const canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        const context = canvas.getContext("2d", { willReadFrequently: true })!;
        const rgba = (color: string) => {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
          return [r, g, b, a / 255] as const;
        };
        const over = (
          top: readonly [number, number, number, number],
          under: readonly [number, number, number],
        ) =>
          [0, 1, 2].map((index) =>
            top[index] * top[3] + under[index] * (1 - top[3])
          ) as [number, number, number];
        const luminance = (rgb: readonly number[]) => {
          const [r, g, b] = rgb.map((value) => {
            const channel = value / 255;
            return channel <= 0.03928
              ? channel / 12.92
              : ((channel + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const ground = rgba(
          getComputedStyle(
            document.querySelector("[data-slot='component-gallery']")!,
          ).backgroundColor,
        );
        const backdropOf = (element: Element) => {
          const chain: Element[] = [];
          for (
            let node: Element | null = element;
            node && node.getAttribute("data-slot") !== "component-gallery";
            node = node.parentElement
          ) chain.unshift(node);
          let color: [number, number, number] = [
            ground[0],
            ground[1],
            ground[2],
          ];
          for (const node of chain) {
            color = over(rgba(getComputedStyle(node).backgroundColor), color);
          }
          return color;
        };
        const problems: string[] = [];
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const element = node.parentElement;
          if (!element || !node.textContent?.trim()) continue;
          const style = getComputedStyle(element);
          if (
            style.visibility === "hidden" ||
            element.closest("[aria-hidden='true']")
          ) continue;
          const back = backdropOf(element);
          const text = over(rgba(style.color), back);
          const [light, dark] = [luminance(text), luminance(back)].sort((
            a,
            b,
          ) => b - a);
          const ratio = (light + 0.05) / (dark + 0.05);
          if (ratio < 4.5) {
            problems.push(`${node.textContent.trim()}: ${ratio.toFixed(2)}`);
          }
        }
        return problems;
      });
    expect(failures).toEqual([]);
  });
}
