import type { Locator, Page } from "@playwright/test";
import { canvasSettled } from "./canvas-settled.ts";

async function transitionsFinished(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document.getAnimations()
        .filter((animation) => animation instanceof CSSTransition)
        .map((animation) => animation.finished.catch(() => undefined)),
    )
  );
}

export async function settleForShot(page: Page): Promise<void> {
  const width = page.viewportSize()?.width ?? 1280;
  await page.mouse.move(width - 1, 0);
  if (width > 743) return;
  const size = page.viewportSize();
  if (size === null) return;
  const height = await page.evaluate(() =>
    Math.max(
      document.documentElement.scrollHeight,
      document.body.scrollHeight,
      ...Array.from(document.querySelectorAll("*")).map((element) =>
        getComputedStyle(element).overflowY === "auto" ||
          getComputedStyle(element).overflowY === "scroll"
          ? element.scrollHeight + element.getBoundingClientRect().top
          : 0
      ),
    )
  );
  if (height > size.height) {
    await page.setViewportSize({
      width: size.width,
      height: Math.min(Math.ceil(height), 6000),
    });
  }
}

export async function fitWindow(page: Page): Promise<void> {
  const hidden = await page.evaluate(() => {
    let extra = document.documentElement.scrollHeight -
      document.documentElement.clientHeight;
    for (const element of document.querySelectorAll("*")) {
      const overflow = getComputedStyle(element).overflowY;
      if (overflow !== "auto" && overflow !== "scroll") continue;
      extra = Math.max(extra, element.scrollHeight - element.clientHeight);
    }
    return extra;
  });
  const size = page.viewportSize();
  if (hidden > 0 && size !== null) {
    await page.setViewportSize({
      width: size.width,
      height: Math.min(size.height + hidden, 6000),
    });
  }
}

export async function wideWindow(page: Page): Promise<void> {
  const width = page.viewportSize()?.width ?? 0;
  if (width > 743) await page.setViewportSize({ width: 1440, height: 1500 });
}

export async function scrollTallestPane(page: Page): Promise<boolean> {
  return await page.evaluate(() => {
    let tallest: Element | null = null;
    let hidden = 0;
    for (const element of document.querySelectorAll("*")) {
      const overflow = getComputedStyle(element).overflowY;
      if (overflow !== "auto" && overflow !== "scroll") continue;
      const extra = element.scrollHeight - element.clientHeight;
      if (extra > hidden) {
        hidden = extra;
        tallest = element;
      }
    }
    if (tallest === null) return false;
    tallest.scrollTop = tallest.scrollHeight;
    return true;
  });
}

/**
 * Evidence stills for a pull request: when BAKERY_STILLS_DIR is set, the page
 * (or `target`, when the change is one card) is written there twice, as
 * `<name>-<desktop|phone>-light.png` and `<name>-<desktop|phone>-dark.png`. It
 * does nothing otherwise, so a normal run never writes a file.
 *
 * The app shell is as tall as the window and scrolls inside, so on a wide
 * screen the window is made tall first and every pane is scrolled to its top,
 * which shows each whole.
 */
export async function still(
  page: Page,
  name: string,
  target?: Locator,
  /** `scrollTo` frames the shot on one region instead of the whole window. */
  options: { scrollTo?: Locator } = {},
): Promise<void> {
  // The evidence pass names the directory BAKERY_EVIDENCE_DIR; the longer
  // standing name stays supported so older runs and habits keep working.
  const directory = process.env.BAKERY_EVIDENCE_DIR ??
    process.env.BAKERY_STILLS_DIR;
  if (directory === undefined || directory === "") return;
  const width = page.viewportSize()?.width ?? 1280;
  const phone = width <= 743;
  // A card can be taller than a window-high pane that scrolls it, so a target
  // gets a window tall enough for the longest card.
  const windowed = !phone && process.env.BAKERY_STILLS_WINDOW === "1";
  if (!phone && !windowed) {
    await page.setViewportSize({ width, height: target ? 3200 : 1500 });
  }
  const cardOpen = await page.getByRole("dialog").count() > 0;
  if (
    target === undefined && options.scrollTo === undefined && !windowed &&
    !cardOpen
  ) {
    await fitWindow(page);
  }
  if (options.scrollTo === undefined) {
    await page.evaluate(() => {
      for (const element of document.querySelectorAll("*")) {
        if (element.scrollTop > 0) element.scrollTop = 0;
      }
      globalThis.scrollTo(0, 0);
    });
  } else {
    // A card below the fold is only in the shot once its heading is in view;
    // the window is not scrolled as a whole, the app shell is.
    await options.scrollTo.scrollIntoViewIfNeeded();
  }
  await settleForShot(page);
  await canvasSettled(page);
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    // The logo picks its art after a theme change (observer, render, image
    // load); a shot taken before then shows the other theme's art.
    await page.waitForFunction(
      (expected) =>
        Array.from(document.querySelectorAll("img[data-logo-variant]")).every(
          (image) =>
            image instanceof HTMLImageElement && image.complete &&
            image.dataset.logoVariant?.endsWith(expected),
        ),
      scheme,
    );
    await transitionsFinished(page);
    await canvasSettled(page);
    const path = `${directory}/${name}-${
      phone ? "phone" : "desktop"
    }-${scheme}.png`;
    if (target) await target.screenshot({ path });
    else {
      await page.screenshot({
        fullPage: options.scrollTo === undefined && !windowed,
        path,
      });
      if (windowed) {
        const scrolled = await scrollTallestPane(page);
        if (scrolled) {
          await canvasSettled(page);
          await page.screenshot({
            path: path.replace(".png", "-scrolled.png"),
          });
          await page.evaluate(() => {
            for (const element of document.querySelectorAll("*")) {
              if (element.scrollTop > 0) element.scrollTop = 0;
            }
          });
        }
      }
    }
  }
}

export async function transitionsFinished(page: Page): Promise<void> {
  await page.evaluate(() => {
    const finiteRunning = document.getAnimations().filter((animation) =>
      animation.playState === "running" &&
      Number.isFinite(animation.effect?.getComputedTiming().endTime)
    );
    const cap = new Promise<void>((resolve) => setTimeout(resolve, 2000));
    const finished = Promise.all(
      finiteRunning.map((animation) =>
        animation.finished.then(() => undefined, () => undefined)
      ),
    ).then(() => undefined);
    return Promise.race([finished, cap]);
  });
}

export async function windowStill(
  page: Page,
  name: string,
  options: { readonly settle?: boolean } = {},
): Promise<void> {
  const settle = options.settle ?? true;
  const directory = process.env.BAKERY_EVIDENCE_DIR ??
    process.env.BAKERY_STILLS_DIR;
  if (directory === undefined || directory === "") return;
  const phone = (page.viewportSize()?.width ?? 1280) <= 743;
  if (settle) await canvasSettled(page);
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForFunction(
      (expected) =>
        Array.from(document.querySelectorAll("img[data-logo-variant]")).every(
          (image) =>
            image instanceof HTMLImageElement && image.complete &&
            image.dataset.logoVariant?.endsWith(expected),
        ),
      scheme,
    );
    await transitionsFinished(page);
    if (settle) await canvasSettled(page);
    await page.screenshot({
      path: `${directory}/${name}-${phone ? "phone" : "desktop"}-${scheme}.png`,
    });
  }
}
