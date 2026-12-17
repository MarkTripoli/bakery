import { onlineManager } from "@tanstack/react-query";
import { Scene } from "@/components/brand/scene";
import { WifiOffIcon } from "lucide-react";
import { type ReactNode, useSyncExternalStore } from "react";
import {
  LoadFailedState,
  type LoadFailedStateProps,
} from "@/components/load-failed";
import { isNetworkFailure } from "../app/async-state.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";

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
  const { translate } = useI18n();
  const line = (
    <div
      className="flex flex-wrap items-center gap-2 font-sans text-sm text-muted-foreground"
      data-line="status"
      data-testid="offline-read"
      data-tone="muted"
    >
      <WifiOffIcon aria-hidden="true" className="size-4 shrink-0" />
      <p className="m-0" role="status">
        {message ?? translate("shell.states.areaOffline")}
      </p>
    </div>
  );
  return page
    ? (
      <div className="flex flex-col gap-4">
        <Scene scene="offline" />
        {line}
      </div>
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
