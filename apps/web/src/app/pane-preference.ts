import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { PaneName, PaneSize } from "@bakery/ui";
import { useBakeryApi } from "../api/context.tsx";
import { userPreferencesQueryOptions } from "../api/query.ts";
import {
  usePreferenceSaver,
  usePresentationScope,
} from "./server-presentation.tsx";

const SAVE_AFTER_QUIET_MS = 500;

export function usePanePreference(
  pane: PaneName,
): [PaneSize | undefined, (size: PaneSize) => void] {
  const api = useBakeryApi();
  const scope = usePresentationScope();
  const preferences = useQuery(userPreferencesQueryOptions(api, scope));
  const save = usePreferenceSaver();
  const [chosen, setChosen] = useState<PaneSize>();
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(pending.current), []);
  const stored = preferences.data?.panes?.find((entry) => entry.pane === pane);
  const size = chosen ??
    (stored && { width: stored.width, minimized: stored.minimized });
  const change = (next: PaneSize) => {
    setChosen(next);
    clearTimeout(pending.current);
    pending.current = setTimeout(
      () => void save({ panes: [{ pane, ...next }] }),
      SAVE_AFTER_QUIET_MS,
    );
  };
  return [size, change];
}
