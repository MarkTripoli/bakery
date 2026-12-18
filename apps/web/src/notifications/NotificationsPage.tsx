import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { AppToast } from "@/components/app-toast";
import { useBakeryApi } from "../api/context.tsx";
import {
  invalidateNotificationQueries,
  notificationCountQueryOptions,
  notificationsInfiniteQueryOptions,
} from "../api/query.ts";
import { useConnectivity } from "../app/connectivity.ts";
import type { NotificationResponse } from "../api/client.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { MarkAllReadToast } from "./MarkAllReadToast.tsx";
import { NotificationsList } from "./NotificationsList.tsx";
import { noteOwnUnreadRestore } from "./ownUnreadRestores.ts";
import { useMarkAllRead } from "./useMarkAllRead.ts";
import { isNotificationView, type NotificationView } from "./presentation.ts";
import { LoadingArea, useOffline } from "../shell/offline-read.tsx";
import { LoaderCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  InboxEmpty,
  InboxFrame,
  InboxHeader,
  InboxLoading,
  InboxMore,
  InboxPage,
} from "../components/inbox/inbox.tsx";
import { PageWithRail } from "@/components/page-rail/page-rail";
import { InboxRail } from "../pages/page-rails.tsx";
import { Notice } from "../pages/task-conversation/Notice.tsx";

export type NotificationsPageProps = {
  readonly view: NotificationView;
  readonly onViewChange: (view: NotificationView) => void;
  readonly onOpenRow?: (row: NotificationResponse) => void;
  readonly item?: string | null;
  readonly missing?: boolean;
  readonly onMissingShown?: () => void;
};

const SCROLL_MEMORY_KEY = "bakery.notifications.scroll";
const PAGE_SIZE = 30;

export function NotificationsPage(
  {
    item = null,
    missing = false,
    onMissingShown,
    onOpenRow,
    onViewChange,
    view,
  }: NotificationsPageProps,
) {
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const client = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();

  const offline = useConnectivity() === "offline";
  const disconnected = useOffline();
  const entryKey = useRouterState({
    select: (state) => state.location.state.__TSR_key,
  });
  const {
    failed: markAllFailed,
    markAllRead,
    markMany,
    marking,
    toast: markAllToast,
  } = useMarkAllRead();
  const [pendingReadIds, setPendingReadIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [toast, setToast] = useState<
    { tone: "success" | "error"; message: string } | null
  >(null);

  const list = useInfiniteQuery(
    notificationsInfiniteQueryOptions(client, scope, {
      filter: view,
      limit: PAGE_SIZE,
    }),
  );
  const count = useQuery(notificationCountQueryOptions(client, scope));

  const rows = useMemo(
    () => list.data?.pages.flatMap((page) => page.items) ?? [],
    [list.data],
  );
  const unreadCount = count.data?.unread ?? null;
  const hasUnread = unreadCount !== null && unreadCount > 0;

  const clearSelection = useCallback(() => setSelected(new Set()), []);

  useEffect(() => {
    clearSelection();
  }, [clearSelection, view]);

  useEffect(() => {
    if (list.isPending) return;
    setSelected((current) => {
      const present = new Set(rows.map((row) => row.id));
      const kept = [...current].filter((id) => present.has(id));
      return kept.length === current.size ? current : new Set(kept);
    });
  }, [list.isPending, rows]);

  useEffect(() => {
    if (selected.size === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") clearSelection();
    };
    globalThis.addEventListener("keydown", onKeyDown);
    return () => globalThis.removeEventListener("keydown", onKeyDown);
  }, [clearSelection, selected.size]);

  const markSelected = useCallback(async (read: boolean) => {
    if (await markMany([...selected], read)) clearSelection();
  }, [clearSelection, markMany, selected]);

  const refresh = useCallback(
    () => invalidateNotificationQueries(queryClient),
    [queryClient],
  );

  const openRow = useCallback((row: NotificationResponse) => {
    globalThis.sessionStorage.setItem(
      SCROLL_MEMORY_KEY,
      JSON.stringify({ entry: entryKey, y: globalThis.scrollY }),
    );
    onOpenRow?.(row);
    if (row.read || scope.organizationId === null) return;
    void client.setNotificationRead({
      organizationId: scope.organizationId,
      id: row.id,
      read: true,
      expectedCasVersion: row.revision,
      idempotencyKey: `read-${row.id}-${row.revision}-true`,
    }).then((result) => result.ok ? refresh() : undefined, () => undefined);
  }, [client, entryKey, onOpenRow, refresh, scope.organizationId]);

  const scrollRestored = useRef(false);
  useEffect(() => {
    if (scrollRestored.current || rows.length === 0) return;
    scrollRestored.current = true;
    const remembered = globalThis.sessionStorage.getItem(SCROLL_MEMORY_KEY);
    globalThis.sessionStorage.removeItem(SCROLL_MEMORY_KEY);
    if (remembered === null || item !== null) return;
    const saved: unknown = JSON.parse(remembered);
    if (
      typeof saved !== "object" || saved === null || !("entry" in saved) ||
      !("y" in saved) || saved.entry !== entryKey || typeof saved.y !== "number"
    ) return;
    const y = saved.y;
    globalThis.requestAnimationFrame(() =>
      globalThis.requestAnimationFrame(() => globalThis.scrollTo(0, y))
    );
  }, [entryKey, item, rows]);

  const scrolled = useRef<string | null>(null);
  const [missingNotice] = useState(missing);
  useEffect(() => {
    if (missing) onMissingShown?.();
  }, [missing, onMissingShown]);
  const [outlined, setOutlined] = useState<string | null>(item);
  useEffect(() => {
    setOutlined(item);
  }, [item]);
  useEffect(() => {
    if (item === null || scrolled.current === item) return;
    const target = globalThis.document.getElementById(`notification-${item}`);
    if (target === null) return;
    scrolled.current = item;
    target.scrollIntoView({ block: "center" });
    const timer = globalThis.setTimeout(() => setOutlined(null), 2500);
    return () => globalThis.clearTimeout(timer);
  }, [item, rows]);

  const toggleRead = useCallback(
    async (row: NotificationResponse) => {
      setPendingReadIds((current) => new Set(current).add(row.id));
      const ownRestore = noteOwnUnreadRestore(
        scope.organizationId!,
        row.read ? 1 : 0,
      );
      try {
        const result = await client.setNotificationRead({
          organizationId: scope.organizationId!,
          id: row.id,
          read: !row.read,
          expectedCasVersion: row.revision,
          idempotencyKey: `read-${row.id}-${row.revision}-${!row.read}`,
        });
        if (result.ok) {
          await refresh();
        } else {
          ownRestore.cancel();
          setToast({
            tone: "error",
            message: translate("notifications.row.saveFailed"),
          });
        }
      } catch (error) {
        ownRestore.cancel();
        throw error;
      } finally {
        setPendingReadIds((current) => {
          const next = new Set(current);
          next.delete(row.id);
          return next;
        });
      }
    },
    [client, refresh, scope.organizationId, translate],
  );

  const views = [
    { id: "all", label: translate("notifications.views.all") },
    {
      id: "unread",
      label: hasUnread
        ? translate("notifications.views.unreadWithCount", {
          count: unreadCount,
        })
        : translate("notifications.views.unread"),
    },
    { id: "mentions", label: translate("notifications.views.mentions") },
  ];

  const empty = rows.length === 0 && !list.isPending && !list.isError;
  const refuses = useAccessRefusal();
  const refused = list.isError && refuses(list.error);
  const emptyKey = (): { title: string; sentence: string } => {
    if (view === "unread") {
      return {
        title: translate("notifications.empty.unread.title"),
        sentence: translate("notifications.empty.unread.sentence"),
      };
    }
    if (view === "mentions") {
      return {
        title: translate("notifications.empty.mentions.title"),
        sentence: translate("notifications.empty.mentions.sentence"),
      };
    }
    return {
      title: translate("notifications.empty.all.title"),
      sentence: translate("notifications.empty.all.sentence"),
    };
  };

  const loadedIds = rows.map((row) => row.id);
  const selectedRows = rows.filter((row) => selected.has(row.id));
  const everySelected = rows.length > 0 && selectedRows.length === rows.length;
  const canMarkRead = selectedRows.some((row) => !row.read);
  const canMarkUnread = selectedRows.some((row) => row.read);

  const markAllButton = hasUnread
    ? (
      <Button
        disabled={marking || list.isPending}
        onClick={() => void markAllRead()}
        size="sm"
        variant={phone ? "ghost" : "outline"}
        className="pointer-coarse:h-11"
      >
        {marking
          ? translate("notifications.markAllRead.running")
          : translate("notifications.markAllRead")}
      </Button>
    )
    : null;

  const heading = (
    <InboxHeader
      action={phone ? markAllButton : null}
      lead={translate("notifications.lead")}
      title={unreadCount === null
        ? translate("shell.navigation.inbox")
        : translate("notifications.headline", { count: unreadCount })}
    />
  );

  if (refused) {
    return (
      <InboxPage>
        {heading}
        <NoAccess page={translate("notifications.title")} />
      </InboxPage>
    );
  }

  const tryAgain = (onClick: () => void) => (
    <Button
      onClick={onClick}
      size="xs"
      variant="outline"
      className="pointer-coarse:h-11"
    >
      {translate("notifications.tryAgain")}
    </Button>
  );
  const retry = tryAgain(() => void refresh());

  const bulkAction = (
    key: "read" | "unread",
    label: string,
    allowed: boolean,
    reason: string,
  ) => ({
    key,
    label,
    disabled: marking || offline || !allowed,
    reason: offline
      ? translate("notifications.bulk.offline")
      : allowed
      ? null
      : reason,
    onAct: () => void markSelected(key === "read"),
  });

  const selection = selected.size === 0 ? undefined : {
    label: translate("notifications.bulk.label"),
    count: translate("notifications.bulk.selected", { count: selected.size }),
    actions: [
      bulkAction(
        "read",
        translate("notifications.row.markRead"),
        canMarkRead,
        translate("notifications.bulk.noneUnread"),
      ),
      bulkAction(
        "unread",
        translate("notifications.row.markUnread"),
        canMarkUnread,
        translate("notifications.bulk.noneRead"),
      ),
    ],
    clearLabel: translate("notifications.bulk.clear"),
    onClear: clearSelection,
  };

  const body = list.isPending
    ? (
      <LoadingArea page>
        <InboxLoading />
      </LoadingArea>
    )
    : list.isError && rows.length === 0
    ? (
      <InboxMore>
        <Notice tone="error" action={retry}>
          {translate("notifications.failed")}
        </Notice>
      </InboxMore>
    )
    : empty
    ? (
      <InboxEmpty
        title={emptyKey().title}
        description={emptyKey().sentence}
      />
    )
    : (
      <>
        <NotificationsList
          rows={rows}
          highlightId={outlined}
          unreadLabel={translate("notifications.row.unread")}
          untitledLabel={translate("notifications.row.untitled")}
          someoneLabel={translate("notifications.row.someone")}
          unavailableLabel={translate("notifications.row.unavailable")}
          onOpenRow={onOpenRow === undefined ? undefined : openRow}
          onToggleRead={(row) => void toggleRead(row)}
          pendingReadIds={pendingReadIds}
          selectedIds={selected}
          onSelectedChange={(row, checked) =>
            setSelected((current) => {
              const next = new Set(current);
              if (checked) next.add(row.id);
              else next.delete(row.id);
              return next;
            })}
        />
        {list.hasNextPage
          ? (
            <InboxMore>
              <Button
                disabled={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
                size="sm"
                variant="outline"
                className="pointer-coarse:h-11"
              >
                {list.isFetchingNextPage
                  ? (
                    <LoaderCircleIcon
                      aria-hidden="true"
                      className="animate-spin"
                    />
                  )
                  : null}
                {translate("notifications.showMore")}
              </Button>
            </InboxMore>
          )
          : null}
      </>
    );

  const selectable = list.isPending || rows.length > 0;

  return (
    <PageWithRail rail={<InboxRail />}>
      <InboxPage>
        {heading}
        <MarkAllReadToast />
        {markAllToast !== null || toast === null ? null : (
          <AppToast
            dismissLabel={translate("core.actions.dismiss")}
            message={toast.message}
            onDismiss={() => setToast(null)}
            tone={toast.tone}
          />
        )}
        {missingNotice
          ? <Notice>{translate("notifications.missing")}</Notice>
          : null}
        {offline && !(disconnected && list.isPending)
          ? <Notice>{translate("notifications.offline")}</Notice>
          : null}
        {markAllFailed
          ? (
            <Notice tone="error" action={tryAgain(() => void markAllRead())}>
              {translate("notifications.markAll.failed")}
            </Notice>
          )
          : null}
        {list.isError && rows.length > 0
          ? (
            <Notice tone="error" action={retry}>
              {translate("notifications.failed")}
            </Notice>
          )
          : null}
        <InboxFrame
          action={phone ? null : markAllButton}
          label={translate("notifications.title")}
          onView={(id) => {
            if (isNotificationView(id)) onViewChange(id);
          }}
          phone={phone}
          selectAll={selectable
            ? {
              label: translate("notifications.bulk.selectAll"),
              checked: everySelected,
              mixed: selectedRows.length > 0 && !everySelected,
              disabled: list.isPending,
              onChange: (checked) =>
                setSelected(checked ? new Set(loadedIds) : new Set()),
            }
            : undefined}
          selection={selection}
          view={view}
          views={views}
        >
          {body}
        </InboxFrame>
      </InboxPage>
    </PageWithRail>
  );
}
