import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useBakeryApi } from "../api/context.tsx";
import { userPreferencesQueryOptions } from "../api/query.ts";
import {
  usePreferenceSaver,
  usePresentationScope,
} from "../app/server-presentation.tsx";
import {
  adoptSidebars,
  currentSidebars,
  onSidebarsChanged,
  panesFromSidebars,
  sidebarsFromPanes,
} from "./sidebar-widths.ts";

const SAVE_AFTER_MS = 600;

export function ServerPanes({ enabled }: { readonly enabled: boolean }) {
  const api = useBakeryApi();
  const scope = usePresentationScope();
  const save = usePreferenceSaver();
  const active = enabled && scope.organizationId !== null;
  const preferences = useQuery({
    ...userPreferencesQueryOptions(api, scope),
    enabled: active,
  });
  const savedPanes = preferences.data?.panes;

  useEffect(() => {
    if (!active || savedPanes === undefined || savedPanes.length === 0) return;
    adoptSidebars(sidebarsFromPanes(savedPanes, currentSidebars()));
  }, [active, savedPanes]);

  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = onSidebarsChanged((next) => {
      clearTimeout(timer);
      timer = setTimeout(
        () => void save({ panes: panesFromSidebars(next) }),
        SAVE_AFTER_MS,
      );
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [active, save]);

  return null;
}
