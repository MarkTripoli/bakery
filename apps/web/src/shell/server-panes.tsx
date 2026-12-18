import { useEffect, useRef } from "react";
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
  sidebarsForOrganization,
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

  const adoptedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!active || savedPanes === undefined) return;
    const organization = scope.organizationId;
    const switched = adoptedFor.current !== null &&
      adoptedFor.current !== organization;
    adoptedFor.current = organization;
    if (savedPanes.length === 0 && !switched) return;
    adoptSidebars(
      sidebarsForOrganization(savedPanes, currentSidebars(), switched),
    );
  }, [active, savedPanes, scope.organizationId]);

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
