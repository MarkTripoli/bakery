import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { VisuallyHidden } from "radix-ui";
import { useBakeryApi } from "../api/context.tsx";
import {
  invalidateNotificationQueries,
  notificationCountQueryOptions,
} from "../api/query.ts";
import { useLiveEvents } from "../api/use-live-events.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useSession } from "../app/session-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { arrivalsBeyondOwnRestores } from "./ownUnreadRestores.ts";

const ARRIVAL_QUIET_MS = 800;

export function InboxLiveUpdates({ enabled }: { readonly enabled: boolean }) {
  const client = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const principalId = useSession().identity?.principalId ?? null;
  useLiveEvents(
    principalId === null ? [] : [{ type: "inbox", id: principalId }],
    () => void invalidateNotificationQueries(queryClient),
  );
  const count = useQuery({
    ...notificationCountQueryOptions(client, scope),
    enabled,
  });
  const arrival = useArrivalAnnouncement(
    scope.organizationId ?? "",
    count.data?.unread ?? null,
  );
  return (
    <VisuallyHidden.Root aria-live="polite" role="status">
      {arrival}
    </VisuallyHidden.Root>
  );
}

function useArrivalAnnouncement(
  scopeKey: string,
  unread: number | null,
): string | null {
  const { translate } = useI18n();
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const previous = useRef<{ scopeKey: string; unread: number | null }>({
    scopeKey,
    unread: null,
  });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const before = previous.current.scopeKey === scopeKey
      ? previous.current.unread
      : null;
    previous.current = { scopeKey, unread };
    if (unread === null || before === null || unread <= before) return;
    const arrived = arrivalsBeyondOwnRestores(
      scopeKey,
      unread - before,
    );
    if (arrived === 0) return;
    if (timer.current !== null) globalThis.clearTimeout(timer.current);
    timer.current = globalThis.setTimeout(() => {
      setAnnouncement(
        translate("notifications.inbox.newArrivals", { count: arrived }),
      );
      timer.current = null;
    }, ARRIVAL_QUIET_MS);
    return () => {
      if (timer.current !== null) {
        globalThis.clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, [scopeKey, translate, unread]);

  return announcement;
}
