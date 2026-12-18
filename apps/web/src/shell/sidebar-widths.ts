import { useSyncExternalStore } from "react";

export const SIDEBARS_STORAGE_KEY = "bakery.sidebars.v1";
export const MENU_MIN = 200;
export const MENU_MAX = 360;
export const MENU_DEFAULT = 244;
export const MENU_RAIL = 56;
export const MENU_COLLAPSE_BELOW = 60;
export const TOOLS_MIN = 320;
export const TOOLS_MAX = 720;
export const TOOLS_DEFAULT = 544;
export const CENTRE_MIN = 480;
export const WINDOW_SHARE = 0.6;
export const SHEET_GUTTER = 48;
export const SIDE_GUTTER = 10;
export const PHONE_BELOW = 768;
export const MENU_DRAWER_BELOW = 1024;
export const MENU_RAIL_BELOW = 1100;
export const SIDE_BY_SIDE_FROM = 1280;

export type SavedSidebars = Readonly<{
  menu: number;
  menuCollapsed: boolean;
  tools: number;
  toolsMinimized: boolean;
}>;

export type ServerPane = Readonly<{
  pane: "nav" | "rail" | "panels";
  width: number;
  minimized: boolean;
}>;

const PX_PER_REM = 16;

export type SideWidth = Readonly<{
  width: number;
  min: number;
  max: number;
  resizable: boolean;
}>;

export type AppliedSidebars = Readonly<{
  menu: SideWidth & { collapsed: boolean };
  tools: SideWidth & { minimized: boolean };
}>;

export const DEFAULT_SIDEBARS: SavedSidebars = {
  menu: MENU_DEFAULT,
  menuCollapsed: false,
  tools: TOOLS_DEFAULT,
  toolsMinimized: false,
};

export function sidebarsFromPanes(
  panes: readonly ServerPane[],
  base: SavedSidebars,
): SavedSidebars {
  return panes.reduce<SavedSidebars>((next, pane) =>
    pane.pane === "nav"
      ? {
        ...next,
        menu: Math.round(pane.width * PX_PER_REM),
        menuCollapsed: pane.minimized,
      }
      : pane.pane === "panels"
      ? {
        ...next,
        tools: Math.round(pane.width * PX_PER_REM),
        toolsMinimized: pane.minimized,
      }
      : next, base);
}

const remWidth = (px: number) =>
  Math.min(64, Math.max(8, Math.round((px / PX_PER_REM) * 100) / 100));

export function panesFromSidebars(saved: SavedSidebars): ServerPane[] {
  return [
    {
      pane: "nav",
      width: remWidth(saved.menu),
      minimized: saved.menuCollapsed,
    },
    {
      pane: "panels",
      width: remWidth(saved.tools),
      minimized: saved.toolsMinimized,
    },
  ];
}

const clamp = (value: number, min: number, max: number) =>
  Math.round(Math.min(Math.max(min, max), Math.max(min, value)));

export function parseSidebars(raw: string | null): SavedSidebars {
  if (raw === null) return DEFAULT_SIDEBARS;
  try {
    const value = JSON.parse(raw) as Partial<
      Record<keyof SavedSidebars, unknown>
    >;
    return {
      menu: typeof value.menu === "number" && Number.isFinite(value.menu)
        ? value.menu
        : MENU_DEFAULT,
      menuCollapsed: value.menuCollapsed === true,
      tools: typeof value.tools === "number" && Number.isFinite(value.tools)
        ? value.tools
        : TOOLS_DEFAULT,
      toolsMinimized: value.toolsMinimized === true,
    };
  } catch {
    return DEFAULT_SIDEBARS;
  }
}

export function applySidebars(
  saved: SavedSidebars,
  windowWidth: number,
): AppliedSidebars {
  const sheetMax = Math.min(
    TOOLS_MAX,
    Math.floor(windowWidth * WINDOW_SHARE),
    windowWidth - SHEET_GUTTER,
  );
  if (windowWidth < PHONE_BELOW) {
    return {
      menu: {
        width: 0,
        min: MENU_MIN,
        max: MENU_MAX,
        resizable: false,
        collapsed: false,
      },
      tools: {
        width: windowWidth,
        min: TOOLS_MIN,
        max: windowWidth,
        resizable: false,
        minimized: false,
      },
    };
  }
  const sheetTools = {
    width: clamp(saved.tools, TOOLS_MIN, sheetMax),
    min: TOOLS_MIN,
    max: Math.max(TOOLS_MIN, sheetMax),
    resizable: true,
    minimized: false,
  };
  if (windowWidth < MENU_DRAWER_BELOW) {
    return {
      menu: {
        width: 0,
        min: MENU_MIN,
        max: MENU_MAX,
        resizable: false,
        collapsed: false,
      },
      tools: sheetTools,
    };
  }
  if (windowWidth < MENU_RAIL_BELOW) {
    return {
      menu: {
        width: MENU_RAIL,
        min: MENU_MIN,
        max: MENU_MAX,
        resizable: false,
        collapsed: true,
      },
      tools: sheetTools,
    };
  }
  const menuMax = windowWidth < SIDE_BY_SIDE_FROM
    ? MENU_MAX
    : Math.min(MENU_MAX, windowWidth - CENTRE_MIN - SIDE_GUTTER - TOOLS_MIN);
  const menu = saved.menuCollapsed
    ? MENU_RAIL
    : clamp(saved.menu, MENU_MIN, menuMax);
  const appliedMenu = {
    width: menu,
    min: MENU_MIN,
    max: Math.max(MENU_MIN, menuMax),
    resizable: true,
    collapsed: saved.menuCollapsed,
  };
  if (windowWidth < SIDE_BY_SIDE_FROM) {
    return { menu: appliedMenu, tools: sheetTools };
  }
  const toolsMax = Math.min(
    TOOLS_MAX,
    Math.floor(windowWidth * WINDOW_SHARE),
    windowWidth - CENTRE_MIN - SIDE_GUTTER - menu,
  );
  return {
    menu: appliedMenu,
    tools: {
      width: clamp(saved.tools, TOOLS_MIN, toolsMax),
      min: TOOLS_MIN,
      max: Math.max(TOOLS_MIN, toolsMax),
      resizable: true,
      minimized: saved.toolsMinimized,
    },
  };
}

function readStorage(): SavedSidebars {
  try {
    return parseSidebars(
      globalThis.localStorage?.getItem(SIDEBARS_STORAGE_KEY) ?? null,
    );
  } catch {
    return DEFAULT_SIDEBARS;
  }
}

let saved: SavedSidebars = readStorage();
let windowWidth = globalThis.innerWidth ?? SIDE_BY_SIDE_FROM;
let snapshot = { saved, windowWidth };
const listeners = new Set<() => void>();
const changeListeners = new Set<(next: SavedSidebars) => void>();

export function onSidebarsChanged(
  listener: (next: SavedSidebars) => void,
): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

export function currentSidebars(): SavedSidebars {
  return saved;
}

export function sidebarsForOrganization(
  panes: readonly ServerPane[],
  current: SavedSidebars,
  switched: boolean,
): SavedSidebars {
  return sidebarsFromPanes(panes, switched ? DEFAULT_SIDEBARS : current);
}

export function adoptSidebars(next: SavedSidebars) {
  store(next);
}

function publish(next: SavedSidebars) {
  store(next);
  changeListeners.forEach((listener) => listener(next));
}

function store(next: SavedSidebars) {
  saved = next;
  snapshot = { saved, windowWidth };
  listeners.forEach((listener) => listener());
  try {
    globalThis.localStorage?.setItem(
      SIDEBARS_STORAGE_KEY,
      JSON.stringify(next),
    );
  } catch {
    return;
  }
}

function onWindowResize() {
  windowWidth = globalThis.innerWidth;
  snapshot = { saved, windowWidth };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    globalThis.addEventListener?.("resize", onWindowResize);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      globalThis.removeEventListener?.("resize", onWindowResize);
    }
  };
}

export function useSidebars() {
  const current = useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  );
  const applied = applySidebars(current.saved, current.windowWidth);
  return {
    ...applied,
    resizeMenu: (width: number) =>
      publish({ ...saved, menu: width, menuCollapsed: false }),
    toggleMenu: () =>
      publish({ ...saved, menuCollapsed: !saved.menuCollapsed }),
    resetMenu: () =>
      publish({ ...saved, menu: MENU_DEFAULT, menuCollapsed: false }),
    resizeTools: (width: number) =>
      publish({ ...saved, tools: width, toolsMinimized: false }),
    resetTools: () => publish({ ...saved, tools: TOOLS_DEFAULT }),
    toggleTools: () =>
      publish({ ...saved, toolsMinimized: !saved.toolsMinimized }),
  };
}
