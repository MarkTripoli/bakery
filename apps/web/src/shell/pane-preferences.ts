import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../api/context.tsx";
import { userPreferencesQueryOptions } from "../api/query.ts";
import {
  usePreferenceSaver,
  usePresentationScope,
} from "../app/server-presentation.tsx";
import { useSession } from "../app/session-context.tsx";

const SAVE_AFTER_MS = 400;

function cacheKey(pane: UI.PaneName): string {
  return `bakery.pane.${pane}`;
}

function cachedPane(pane: UI.PaneName): UI.PaneSize {
  try {
    const stored = JSON.parse(
      globalThis.localStorage.getItem(cacheKey(pane)) ?? "null",
    );
    if (
      typeof stored?.width === "number" &&
      typeof stored.minimized === "boolean"
    ) {
      return {
        width: UI.resizedPane(pane, stored.width).width,
        minimized: stored.minimized,
      };
    }
  } catch {
    return UI.initialPaneSize(pane);
  }
  return UI.initialPaneSize(pane);
}

function cachePane(pane: UI.PaneName, size: UI.PaneSize): boolean {
  try {
    globalThis.localStorage.setItem(cacheKey(pane), JSON.stringify(size));
  } catch {
    return false;
  }
  return true;
}

export function usePaneSize(
  pane: UI.PaneName,
): readonly [UI.PaneSize, (size: UI.PaneSize) => void] {
  const api = useBakeryApi();
  const session = useSession();
  const scope = usePresentationScope();
  const save = usePreferenceSaver();
  const preferences = useQuery({
    ...userPreferencesQueryOptions(api, scope),
    enabled: session.status === "authenticated" &&
      scope.organizationId !== null,
  });
  const loaded = preferences.data !== undefined;
  const saved = preferences.data?.panes?.find((entry) => entry.pane === pane);
  const savedWidth = saved?.width;
  const savedMinimized = saved?.minimized;
  const [size, setSize] = useState(() => cachedPane(pane));
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!loaded || pending.current !== null) return;
    const next = savedWidth === undefined || savedMinimized === undefined
      ? UI.initialPaneSize(pane)
      : { width: savedWidth, minimized: savedMinimized };
    cachePane(pane, next);
    setSize(next);
  }, [loaded, pane, savedMinimized, savedWidth]);

  const change = useCallback((next: UI.PaneSize) => {
    const delay = next.minimized === size.minimized ? SAVE_AFTER_MS : 0;
    setSize(next);
    cachePane(pane, next);
    if (pending.current !== null) clearTimeout(pending.current);
    pending.current = setTimeout(() => {
      pending.current = null;
      void save({ panes: [{ pane, ...next }] });
    }, delay);
  }, [pane, save, size.minimized]);

  return [size, change];
}
