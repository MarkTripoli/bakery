import { onlineManager } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { type ReactNode, useSyncExternalStore } from "react";
import {
  LoadFailedState,
  type LoadFailedStateProps,
} from "@/components/load-failed";
import { isNetworkFailure } from "../app/async-state.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { useTheme } from "../app/theme-provider.tsx";

export const waitsForConnection = (
  read: Readonly<{ isPending: boolean; isPaused: boolean }>,
) => read.isPending && read.isPaused;

const subscribeToConnection = (notify: () => void) =>
  onlineManager.subscribe(notify);

export function useOffline(): boolean {
  return useSyncExternalStore(
    subscribeToConnection,
    () => !onlineManager.isOnline(),
  );
}

export function OfflineRead(
  { message, page = false }: {
    readonly message?: string;
    readonly page?: boolean;
  },
) {
  const { resolvedTheme } = useTheme();
  const { translate } = useI18n();
  const line = (
    <UI.Inline
      data-line="status"
      data-testid="offline-read"
      data-tone="muted"
      gap="compact"
    >
      <UI.IconGlyph name="offline" />
      <UI.Text role="status" variant="muted">
        {message ?? translate("shell.states.areaOffline")}
      </UI.Text>
    </UI.Inline>
  );
  return page
    ? (
      <UI.Stack gap="standard">
        <UI.Scene scene="offline" theme={resolvedTheme} />
        {line}
      </UI.Stack>
    )
    : line;
}

export function LoadFailed(
  { error, page = true, ...state }:
    & Omit<LoadFailedStateProps, "scene" | "size">
    & { readonly error?: unknown; readonly page?: boolean },
) {
  const offline = useOffline() || isNetworkFailure(error);
  const scene = offline ? "offline" : "server-error";
  return (
    <LoadFailedState
      scene={page ? scene : undefined}
      size={page ? "page" : "panel"}
      {...state}
    />
  );
}

export function LoadingArea(
  { children, offlineMessage, page }: {
    readonly children: ReactNode;
    readonly offlineMessage?: string;
    readonly page?: boolean;
  },
) {
  return useOffline()
    ? <OfflineRead message={offlineMessage} page={page} />
    : <>{children}</>;
}
