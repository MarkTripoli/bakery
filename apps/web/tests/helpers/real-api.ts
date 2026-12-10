import { type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  expect as baseExpect,
  type Locator,
  type Page,
  type Route,
} from "@playwright/test";
import { canvasSettled } from "./canvas-settled.ts";
import { settleForShot } from "./stills.ts";
import { spawnServerScript } from "./script-runner.ts";

/**
 * Every page in these journeys is a hard load of the unbundled Vite dev server
 * followed by reads through the real API, which takes several seconds on a
 * shared, loaded host and exceeds the default 5 s `expect` timeout. The
 * assertions are unchanged; they wait longer, and a holding one returns at once.
 */
export const expect = baseExpect.configure({ timeout: 20_000 });

export type AdminChildServer = {
  readonly apiUrl: string;
  readonly controlUrl: string;
  readonly publicOrigin: string;
  readonly adminCookie: string;
  readonly organizationId: string;
};

export type ChildServer = AdminChildServer & {
  readonly developerCookie: string;
};

export async function startChild<T extends AdminChildServer>(
  script: string,
): Promise<{ readonly child: ChildProcess; readonly server: T }> {
  const root = new URL("../../../../", import.meta.url);
  const child = spawnServerScript(fileURLToPath(new URL(script, root)));
  const lines = createInterface({ input: child.stdout! });
  const server = await new Promise<T>((resolve, reject) => {
    child.once("exit", (code) => reject(new Error(`child exited ${code}`)));
    lines.on("line", (line) => {
      if (line.startsWith("{")) resolve(JSON.parse(line) as T);
    });
  });
  return { child, server };
}

/** Closes the child's stdin so it cleans up what it seeded, and waits for it. */
export async function stopChild(child: ChildProcess | undefined) {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.stdin?.end();
  await exited;
}

/** Calls the child's control URL: GET without a body, POST with one. */
export async function control<T>(
  server: AdminChildServer,
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(
    `${server.controlUrl}${path}`,
    body === undefined
      ? undefined
      : { method: "POST", body: JSON.stringify(body) },
  );
  baseExpect(response.ok, path).toBe(true);
  return await response.json() as T;
}

/** Bakery's API through the child, as the person owning `cookie`; never mocked. */
export async function forwardToApi(
  page: Page,
  baseURL: string,
  server: AdminChildServer,
  cookie: string,
) {
  const forward = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const response = await route.fetch({
      url: `${server.apiUrl}${url.pathname}${url.search}`,
      // The API's CSRF check expects its own public origin.
      headers: {
        ...request.headers(),
        cookie,
        ...(request.headers().origin ? { origin: server.publicOrigin } : {}),
      },
      maxRedirects: 0,
    });
    await route.fulfill({ response });
  };
  await page.route(`${baseURL}/v1/**`, forward);
  await page.route(`${baseURL}/api/**`, forward);
}

const evidenceDirectory = process.env.BAKERY_EVIDENCE_DIR;
/** `dark` or `light`: capture the stills under that color scheme (default: the browser's). */
const evidenceScheme = process.env.BAKERY_EVIDENCE_SCHEME === "dark"
  ? "dark"
  : process.env.BAKERY_EVIDENCE_SCHEME === "light"
  ? "light"
  : null;
const EVIDENCE_VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
] as const;

/**
 * Saves `<name>--desktop.png` and `<name>--mobile.png` of the page as it is
 * (full page) when `BAKERY_EVIDENCE_DIR` is set; otherwise does nothing.
 * `mask` hides what must not be published. `windowOnly` saves what the window
 * shows instead of the whole page, for something that closes when the page
 * scrolls (a full-page capture scrolls it); `only` limits it to one viewport.
 */
export async function shot(
  page: Page,
  name: string,
  mask: Locator[] = [],
  options: {
    windowOnly?: boolean;
    only?: "desktop" | "mobile";
    /** A scrolling container (a dialog) to scroll to its end before each capture. */
    scrollToEnd?: Locator;
  } = {},
) {
  if (!evidenceDirectory) return;
  if (evidenceScheme) {
    await page.emulateMedia({ colorScheme: evidenceScheme });
    // The logo picks its art after a theme change (observer, render, image
    // load); a shot taken before then shows the other theme's art.
    await page.waitForFunction(
      (expected) =>
        Array.from(document.querySelectorAll("img[data-logo-variant]")).every(
          (image) =>
            image instanceof HTMLImageElement && image.complete &&
            image.dataset.logoVariant?.endsWith(expected),
        ),
      evidenceScheme,
    );
  }
  const original = page.viewportSize();
  for (const { name: viewport, ...size } of EVIDENCE_VIEWPORTS) {
    if (options.only && options.only !== viewport) continue;
    await page.setViewportSize(size);
    // One frame, so the responsive layout has settled at the new size.
    await page.evaluate(() =>
      new Promise((resolve) => requestAnimationFrame(resolve))
    );
    await page.evaluate(() => {
      for (const element of document.querySelectorAll("*")) {
        if (
          element.scrollTop > 0 &&
          !element.closest("[role=alertdialog],[role=dialog]")
        ) {
          element.scrollTop = 0;
        }
      }
      globalThis.scrollTo(0, 0);
    });
    if (options.scrollToEnd) {
      // The end of the dialog, so the last button is in the picture.
      await options.scrollToEnd.evaluate((element) => {
        const scrollers = [
          element,
          ...Array.from(element.querySelectorAll("*")),
        ];
        for (const candidate of scrollers) {
          if (
            candidate.scrollHeight > candidate.clientHeight &&
            getComputedStyle(candidate).overflowY !== "visible"
          ) candidate.scrollTop = candidate.scrollHeight;
        }
      });
    }
    if (!options.windowOnly) await settleForShot(page);
    else await page.mouse.move(size.width - 1, 0);
    await canvasSettled(page);
    const wholePage = !options.windowOnly &&
      (viewport === "mobile" || process.env.BAKERY_STILLS_WINDOW !== "1");
    await page.screenshot({
      path: join(evidenceDirectory, `${name}--${viewport}.png`),
      fullPage: wholePage,
      mask,
      maskColor: "#9ca3af",
    });
    if (
      !options.windowOnly && viewport === "desktop" &&
      process.env.BAKERY_STILLS_WINDOW === "1"
    ) {
      const scrolled = await page.evaluate(() => {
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
      if (scrolled) {
        await canvasSettled(page);
        await page.screenshot({
          path: join(evidenceDirectory, `${name}-scrolled--desktop.png`),
          mask,
          maskColor: "#9ca3af",
        });
      }
    }
  }
  if (original) await page.setViewportSize(original);
}
