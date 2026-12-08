export const paneLimits = {
  nav: {
    initial: 15,
    min: 12,
    max: 20,
    startsMinimized: true,
    besideFrom: "(min-width: 1024px)",
  },
  rail: {
    initial: 29.9375,
    min: 22,
    max: 38,
    startsMinimized: false,
    besideFrom: "(min-width: 1500px)",
  },
  panels: {
    initial: 23,
    min: 18,
    max: 32,
    startsMinimized: false,
    besideFrom: "(min-width: 1280px)",
  },
} as const;

export type PaneName = keyof typeof paneLimits;
export type PaneSize = { width: number; minimized: boolean };

export function initialPaneSize(pane: PaneName): PaneSize {
  const { initial, startsMinimized } = paneLimits[pane];
  return { width: initial, minimized: startsMinimized };
}

export function resizedPane(pane: PaneName, width: number): PaneSize {
  const { min, max } = paneLimits[pane];
  const quarter = Math.round(width * 4) / 4;
  return { width: Math.min(max, Math.max(min, quarter)), minimized: false };
}

export function paneAfterKey(
  pane: PaneName,
  size: PaneSize,
  key: string,
  growth: 1 | -1,
): PaneSize | undefined {
  if (key === "Enter") return { ...size, minimized: !size.minimized };
  const width = {
    ArrowLeft: size.width - growth,
    ArrowRight: size.width + growth,
    Home: paneLimits[pane].min,
    End: paneLimits[pane].max,
  }[key];
  return width === undefined ? undefined : resizedPane(pane, width);
}
