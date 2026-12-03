import { onlineManager } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { type ReactNode, useSyncExternalStore } from "react";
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

export function OfflineRead({ message }: { readonly message?: string }) {
  const { translate } = useI18n();
  return (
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
}

export function LoadingArea(
  { children, offlineMessage }: {
    readonly children: ReactNode;
    readonly offlineMessage?: string;
  },
) {
  return useOffline()
    ? <OfflineRead message={offlineMessage} />
    : <>{children}</>;
}
