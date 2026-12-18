import type { Page } from "@playwright/test";

export type Violation = {
  readonly rule: "unreachable" | "covered" | "tall-panel" | "under-top-bar";
  readonly target: string;
  readonly detail: string;
};

type Direction = "above" | "below" | "left" | "right" | "covered" | "reached";

type ControlState = {
  readonly index: number;
  readonly label: string;
  readonly direction: Direction;
  readonly top: number;
  readonly left: number;
  readonly coveredBy: string;
  readonly scrolled: number;
  readonly clipHeight: number;
  readonly clipWidth: number;
  readonly point: readonly [number, number];
};

const WHEEL_BUDGET = 120;
const SCROLL_FRACTION = 0.7;
const MIN_STEP = 40;

function installProbe(): number {
  const selector = [
    "a[href]",
    "button",
    "input:not([type=hidden])",
    "select",
    "textarea",
    "summary",
    "[role=button]",
    "[role=link]",
    "[role=tab]",
    "[role=menuitem]",
    "[role=checkbox]",
    "[role=switch]",
    "[role=radio]",
    "[role=combobox]",
    "[contenteditable=true]",
    "[tabindex]:not([tabindex='-1'])",
  ].join(",");

  const CENTRE_MARGIN = 2;

  const isVisible = (element: Element): boolean =>
    element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });

  const describe = (element: Element): string => {
    const text = (element.getAttribute("aria-label") ??
      element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 48);
    const id = element.getAttribute("data-testid") ?? element.id;
    return element.tagName.toLowerCase() + (id ? "#" + id : "") +
      (text ? " " + JSON.stringify(text) : "");
  };

  const positioned = (): {
    element: Element;
    rect: DOMRect;
    sticky: boolean;
  }[] => {
    const found: { element: Element; rect: DOMRect; sticky: boolean }[] = [];
    for (const element of document.body.querySelectorAll("*")) {
      const position = getComputedStyle(element).position;
      if (position !== "fixed" && position !== "sticky") continue;
      if (!isVisible(element)) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      found.push({ element, rect, sticky: position === "sticky" });
    }
    return found;
  };

  const bars = () => {
    const wide = positioned().filter(({ rect }) =>
      rect.width >= innerWidth * 0.5 && rect.height <= innerHeight * 0.4
    );
    const top = wide.filter(({ rect }) => rect.top <= 1 && rect.bottom > 0);
    const bottom = wide.filter(({ rect }) =>
      rect.bottom >= innerHeight - 1 && rect.top < innerHeight
    );
    return {
      top,
      bottom,
      topEdge: Math.max(0, ...top.map(({ rect }) => rect.bottom)),
      bottomEdge: Math.min(innerHeight, ...bottom.map(({ rect }) => rect.top)),
    };
  };

  const clipRegion = (element: Element) => {
    let left = 0;
    let top = 0;
    let right = innerWidth;
    let bottom = innerHeight;
    for (
      let parent = element.parentElement;
      parent && parent !== document.documentElement;
      parent = parent.parentElement
    ) {
      const style = getComputedStyle(parent);
      const clipsX = style.overflowX !== "visible";
      const clipsY = style.overflowY !== "visible";
      if (clipsX || clipsY) {
        const box = parent.getBoundingClientRect();
        if (clipsX) {
          left = Math.max(left, box.left);
          right = Math.min(right, box.right);
        }
        if (clipsY) {
          top = Math.max(top, box.top);
          bottom = Math.min(bottom, box.bottom);
        }
      }
      if (style.position === "fixed") break;
    }
    return { left, top, right, bottom };
  };

  const modalRoot = [
    ...document.querySelectorAll(
      "[aria-modal=true], dialog[open], [role=dialog]",
    ),
  ].find((candidate) => {
    if (!isVisible(candidate)) return false;
    if (candidate.matches("[aria-modal=true], dialog[open]")) return true;
    const box = candidate.getBoundingClientRect();
    return box.width >= window.innerWidth * 0.9 && box.height >= 2;
  });

  const controls: Element[] = [];
  for (const element of document.body.querySelectorAll(selector)) {
    if (modalRoot && !modalRoot.contains(element)) continue;
    if (element.matches(":disabled") || element.closest("[inert]")) continue;
    if (element.closest("[aria-hidden=true]")) continue;
    if (!isVisible(element)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    const absoluteRight = rect.right + scrollX;
    const absoluteBottom = rect.bottom + scrollY;
    if (absoluteRight <= 0 || absoluteBottom <= 0) continue;
    controls.push(element);
  }

  const state = (index: number): ControlState => {
    const element = controls[index]!;
    const rect = element.getBoundingClientRect();
    const edges = bars();
    const clip = clipRegion(element);
    const centreX = rect.left + rect.width / 2;
    const centreY = rect.top + rect.height / 2;
    const fitsHeight = rect.height <= clip.bottom - clip.top;
    const fitsWidth = rect.width <= clip.right - clip.left;
    const belowClip = fitsHeight
      ? rect.bottom > clip.bottom + 1
      : centreY > clip.bottom - CENTRE_MARGIN;
    const aboveClip = fitsHeight
      ? rect.top < clip.top - 1
      : centreY < clip.top + CENTRE_MARGIN;
    const rightOfClip = fitsWidth
      ? rect.right > clip.right + 1
      : centreX > clip.right - CENTRE_MARGIN;
    const leftOfClip = fitsWidth
      ? rect.left < clip.left - 1
      : centreX < clip.left + CENTRE_MARGIN;
    let direction: Direction = "reached";
    let coveredBy = "";
    if (belowClip) direction = "below";
    else if (aboveClip) direction = "above";
    else if (rightOfClip) direction = "right";
    else if (leftOfClip) direction = "left";
    else {
      const hit = document.elementFromPoint(centreX, centreY);
      const labelled = element instanceof HTMLInputElement &&
        [...(element.labels ?? [])].some((label) => hit && label.contains(hit));
      if (!hit || !(element.contains(hit) || labelled)) {
        direction = centreY <= edges.topEdge + 1
          ? "above"
          : centreY >= edges.bottomEdge - 1
          ? "below"
          : "covered";
        coveredBy = hit ? describe(hit) : "nothing";
      }
    }
    const seen = {
      left: Math.max(rect.left, clip.left),
      right: Math.min(rect.right, clip.right),
      top: Math.max(rect.top, clip.top),
      bottom: Math.min(rect.bottom, clip.bottom),
    };
    const visible = seen.right > seen.left && seen.bottom > seen.top;
    const aim = visible ? seen : clip;
    return {
      index,
      label: describe(element),
      direction,
      coveredBy,
      scrolled: scrollY,
      top: rect.top,
      left: rect.left,
      clipHeight: clip.bottom - clip.top,
      clipWidth: clip.right - clip.left,
      point: [
        Math.min(Math.max((aim.left + aim.right) / 2, 1), innerWidth - 1),
        Math.min(Math.max((aim.top + aim.bottom) / 2, 1), innerHeight - 1),
      ],
    };
  };

  (window as unknown as { __reach: unknown }).__reach = {
    state,
    all: () => controls.map((_, index) => state(index)),
    describe,
    tallPanels: () =>
      positioned()
        .filter(({ rect }) => rect.height > innerHeight + 0.5)
        .map(({ element, rect }) => ({
          target: describe(element),
          detail: "is " + Math.round(rect.height) + "px tall in a " +
            innerHeight + "px viewport",
        })),
    underTopBar: () => {
      const edges = bars();
      if (edges.top.length === 0) return [];
      const covered: { target: string; detail: string }[] = [];
      const candidates = [
        ...controls,
        ...document.querySelectorAll("main h1, main h2, main h3"),
      ];
      for (const element of candidates) {
        if (edges.top.some(({ element: bar }) => bar.contains(element))) {
          continue;
        }
        if (!isVisible(element)) continue;
        const rect = element.getBoundingClientRect();
        if (rect.bottom <= 0 || rect.top >= innerHeight) continue;
        for (const { element: bar, rect: barRect } of edges.top) {
          const overlapTop = Math.max(rect.top, barRect.top);
          const overlapBottom = Math.min(rect.bottom, barRect.bottom);
          const overlapLeft = Math.max(rect.left, barRect.left);
          const overlapRight = Math.min(rect.right, barRect.right);
          if (
            overlapBottom - overlapTop < 1 || overlapRight - overlapLeft < 1
          ) continue;
          const hit = document.elementFromPoint(
            (overlapLeft + overlapRight) / 2,
            (overlapTop + overlapBottom) / 2,
          );
          if (hit && bar.contains(hit)) {
            covered.push({
              target: describe(element),
              detail: "sits " + Math.round(overlapBottom - overlapTop) +
                "px under the top bar " + describe(bar),
            });
            break;
          }
        }
      }
      return covered;
    },
  };
  return controls.length;
}

type Probe = {
  state(index: number): ControlState;
  all(): ControlState[];
  describe(element: Element): string;
  tallPanels(): { target: string; detail: string }[];
  underTopBar(): { target: string; detail: string }[];
};

declare global {
  interface Window {
    __reach: Probe;
  }
}

async function settleFrames(page: Page): Promise<void> {
  await page.evaluate(() =>
    new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    )
  );
}

async function settleLayout(page: Page): Promise<void> {
  await page.evaluate(() =>
    new Promise<void>((resolve) => {
      const started = performance.now();
      let last = "";
      let stable = 0;
      const tick = () => {
        const here = [
          ...document.querySelectorAll(
            "a, button, input, select, textarea, h1, h2",
          ),
        ]
          .map((element) => {
            const box = element.getBoundingClientRect();
            return Math.round(box.top) + ":" + Math.round(box.left);
          })
          .join("|") + "@" + document.documentElement.scrollHeight;
        stable = here === last ? stable + 1 : 0;
        last = here;
        if (stable >= 30 || performance.now() - started > 4000) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    })
  );
}

async function settleScroll(page: Page): Promise<void> {
  await page.evaluate(() =>
    new Promise<void>((resolve) => {
      let last = "";
      let stable = 0;
      const tick = () => {
        const here = String(scrollX) + "," + String(scrollY) + "," +
          [...document.querySelectorAll("*")]
            .filter((element) => element.scrollTop || element.scrollLeft)
            .map((element) => element.scrollTop + ":" + element.scrollLeft)
            .join("|");
        stable = here === last ? stable + 1 : 0;
        last = here;
        if (stable >= 3) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    })
  );
}

async function readState(page: Page, index: number): Promise<ControlState> {
  return await page.evaluate((at) => window.__reach.state(at), index);
}

export async function sweepReachability(page: Page): Promise<Violation[]> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settleFrames(page);
  await settleLayout(page);
  const count = await page.evaluate(installProbe);
  const violations: Violation[] = [];

  for (const issue of await page.evaluate(() => window.__reach.underTopBar())) {
    violations.push({ rule: "under-top-bar", ...issue });
  }
  for (const issue of await page.evaluate(() => window.__reach.tallPanels())) {
    violations.push({ rule: "tall-panel", ...issue });
  }

  const resting = count > 0
    ? await page.evaluate(() => window.__reach.all())
    : [];
  const pending = resting
    .filter((control) => control.direction !== "reached")
    .map((control) => control.index);
  let wheels = 0;
  const lastSign = new Map<number, number>();
  const scale = new Map<number, number>();
  while (pending.length > 0) {
    const index = pending[0]!;
    const here = await readState(page, index);
    if (here.direction === "reached") {
      pending.shift();
      continue;
    }
    if (here.direction === "covered") {
      violations.push({
        rule: "covered",
        target: here.label,
        detail: "is covered at its centre by " + here.coveredBy +
          " (top " + Math.round(here.top) + "px, scrolled " +
          Math.round(here.scrolled) + "px)",
      });
      pending.shift();
      continue;
    }
    if (wheels >= WHEEL_BUDGET) {
      violations.push({
        rule: "unreachable",
        target: here.label,
        detail: "still out of reach after " + WHEEL_BUDGET + " wheel steps",
      });
      pending.shift();
      continue;
    }
    const sign = here.direction === "below" || here.direction === "right"
      ? 1
      : -1;
    const horizontal = here.direction === "left" || here.direction === "right";
    const viewport = page.viewportSize();
    const pageSpan = (horizontal ? viewport?.width : viewport?.height) ?? 720;
    const clipSpan = horizontal ? here.clipWidth : here.clipHeight;
    const span = clipSpan > 0 ? Math.min(pageSpan, clipSpan) : pageSpan;
    const previous = lastSign.get(index);
    if (previous !== undefined && previous !== sign) {
      scale.set(index, (scale.get(index) ?? 1) / 2);
    }
    lastSign.set(index, sign);
    const step = Math.max(
      MIN_STEP,
      Math.round(span * SCROLL_FRACTION * (scale.get(index) ?? 1)),
    ) * sign;
    const width = viewport?.width ?? 1280;
    const height = viewport?.height ?? 720;
    const fallbacks = [
      [0.5, 0.5],
      [0.25, 0.5],
      [0.75, 0.5],
      [0.5, 0.25],
      [0.5, 0.75],
    ].map(([x, y]) =>
      [Math.round(width * x!), Math.round(height * y!)] as const
    );
    let moved = false;
    for (const point of [here.point, ...fallbacks]) {
      await page.mouse.move(point[0], point[1]);
      await page.mouse.wheel(horizontal ? step : 0, horizontal ? 0 : step);
      wheels += 1;
      await settleScroll(page);
      const after = await readState(page, index);
      moved = Math.abs(after.top - here.top) > 0.5 ||
        Math.abs(after.left - here.left) > 0.5;
      if (moved) break;
    }
    if (!moved) {
      violations.push({
        rule: "unreachable",
        target: here.label,
        detail: "wheel scrolling over its region and over the page moved it " +
          "nowhere; it stays " + here.direction + " its visible area",
      });
      pending.shift();
    }
  }
  return violations;
}

export function formatViolations(violations: readonly Violation[]): string {
  return violations
    .map((violation) =>
      violation.rule + ": " + violation.target + " " + violation.detail
    )
    .join("\n");
}
