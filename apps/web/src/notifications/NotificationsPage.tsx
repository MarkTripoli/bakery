import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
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
import { useMarkAllRead } from "./useMarkAllRead.ts";
import { isNotificationView, type NotificationView } from "./presentation.ts";
import { LoadingArea, useOffline } from "../shell/offline-read.tsx";

export type NotificationsPageProps = {
  readonly view: NotificationView;
  readonly onViewChange: (view: NotificationView) => void;
  readonly onOpenRow?: (row: NotificationResponse) => void;
  /** The row to outline once, from `/notifications?item=`. */
  readonly item?: string | null;
  readonly missing?: boolean;
  readonly onMissingShown?: () => void;
};

const SCROLL_MEMORY_KEY = "bakery.notifications.scroll";
const PAGE_SIZE = 30;

/**
 * `/notifications`: the whole inbox, with the three views in the URL so Back and
 * a reload return to the tab the person was reading.
 */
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
  }, [entryKey, onOpenRow]);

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
      try {
        const result = await client.setNotificationRead({
          organizationId: scope.organizationId!,
          id: row.id,
          read: !row.read,
          expectedCasVersion: row.revision,
          idempotencyKey: `read-${row.id}-${row.revision}-${!row.read}`,
        });
        if (result.ok) await refresh();
        else {
          setToast({
            tone: "error",
            message: translate("notifications.row.saveFailed"),
          });
        }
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

  const tabs = [
    { id: "all", content: null },
    { id: "unread", content: null },
    { id: "mentions", content: null },
  ].map((tab) => ({
    ...tab,
    label: tab.id === "all"
      ? translate("notifications.views.all")
      : tab.id === "unread"
      ? hasUnread
        ? translate("notifications.views.unreadWithCount", {
          count: unreadCount,
        })
        : translate("notifications.views.unread")
      : translate("notifications.views.mentions"),
  }));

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
      <UI.Button
        disabled={marking}
        onClick={() => void markAllRead()}
        variant={phone ? "quiet" : "secondary"}
      >
        {marking
          ? translate("notifications.markAllRead.running")
          : translate("notifications.markAllRead")}
      </UI.Button>
    )
    : null;

  const heading = (
    <UI.NotificationPageHeader>
      <UI.Heading level="page">{translate("notifications.title")}</UI.Heading>
      {phone ? markAllButton : null}
    </UI.NotificationPageHeader>
  );

  if (refused) {
    return (
      <UI.Stack gap="spacious">
        {heading}
        <NoAccess page={translate("notifications.title")} />
      </UI.Stack>
    );
  }

  const retry = (
    <UI.Button onClick={() => void refresh()} variant="quiet">
      {translate("notifications.tryAgain")}
    </UI.Button>
  );

  const lead = (
    <>
      <UI.Tabs
        aria-label={translate("notifications.title")}
        onSelect={(id) => {
          if (isNotificationView(id)) onViewChange(id);
        }}
        selectedId={view}
        tabs={tabs}
      />
      {phone ? null : markAllButton}
    </>
  );

  const bulkButton = (
    label: string,
    allowed: boolean,
    read: boolean,
    reason: string,
  ) => {
    const button = (
      <UI.Button
        disabled={marking || offline || !allowed}
        onClick={() => void markSelected(read)}
        variant="secondary"
      >
        <span
          aria-hidden="true"
          className="ui-notification-frame__mark"
          data-open={read ? undefined : "true"}
        />
        {label}
      </UI.Button>
    );
    const why = offline
      ? translate("notifications.bulk.offline")
      : allowed
      ? null
      : reason;
    return why === null
      ? button
      : <UI.Tooltip content={why}>{button}</UI.Tooltip>;
  };

  const selection = selected.size === 0 ? undefined : (
    <>
      <UI.Text>
        {translate("notifications.bulk.selected", { count: selected.size })}
      </UI.Text>
      {bulkButton(
        translate("notifications.row.markRead"),
        canMarkRead,
        true,
        translate("notifications.bulk.noneUnread"),
      )}
      {bulkButton(
        translate("notifications.row.markUnread"),
        canMarkUnread,
        false,
        translate("notifications.bulk.noneRead"),
      )}
      <UI.Tooltip content={translate("notifications.bulk.clear")}>
        <UI.IconButton
          label={translate("notifications.bulk.clear")}
          onClick={clearSelection}
        >
          <UI.IconGlyph name="close" size="small" />
        </UI.IconButton>
      </UI.Tooltip>
    </>
  );

  const selectAll = (disabled: boolean) => (
    <UI.Checkbox
      checked={everySelected}
      disabled={disabled}
      mixed={selectedRows.length > 0 && !everySelected}
      onChange={() =>
        setSelected(everySelected ? new Set() : new Set(loadedIds))}
    >
      <UI.VisuallyHidden>
        {translate("notifications.bulk.selectAll")}
      </UI.VisuallyHidden>
    </UI.Checkbox>
  );

  const body = list.isPending
    ? (
      <LoadingArea page>
        <UI.Stack gap="compact">
          {Array.from({ length: 6 }).map((_, index) => (
            <UI.Inline key={index}>
              <UI.Checkbox disabled>
                <UI.VisuallyHidden>
                  {translate("notifications.bulk.selectAll")}
                </UI.VisuallyHidden>
              </UI.Checkbox>
              <UI.Skeleton shape="text" />
            </UI.Inline>
          ))}
        </UI.Stack>
      </LoadingArea>
    )
    : list.isError && rows.length === 0
    ? (
      <UI.InlineNotice tone="error" action={retry}>
        {translate("notifications.failed")}
      </UI.InlineNotice>
    )
    : empty
    ? (
      <UI.EmptyState
        title={emptyKey().title}
        description={emptyKey().sentence}
        variant="filtered"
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
            <UI.Button
              loading={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
              variant="secondary"
            >
              {translate("notifications.showMore")}
            </UI.Button>
          )
          : null}
      </>
    );

  const selectable = list.isPending || rows.length > 0;

  return (
    <UI.Stack gap="spacious">
      {heading}
      <MarkAllReadToast />
      {markAllToast !== null || toast === null
        ? null
        : (
          <UI.Toast onDismiss={() => setToast(null)} tone={toast.tone}>
            {toast.message}
          </UI.Toast>
        )}
      {missingNotice
        ? (
          <UI.InlineNotice tone="information">
            {translate("notifications.missing")}
          </UI.InlineNotice>
        )
        : null}
      {offline && !(disconnected && list.isPending)
        ? (
          <UI.InlineNotice tone="information">
            {translate("notifications.offline")}
          </UI.InlineNotice>
        )
        : null}
      {markAllFailed
        ? (
          <UI.InlineNotice
            tone="error"
            action={
              <UI.Button onClick={() => void markAllRead()} variant="quiet">
                {translate("notifications.tryAgain")}
              </UI.Button>
            }
          >
            {translate("notifications.markAll.failed")}
          </UI.InlineNotice>
        )
        : null}
      {list.isError && rows.length > 0
        ? (
          <UI.InlineNotice tone="error" action={retry}>
            {translate("notifications.failed")}
          </UI.InlineNotice>
        )
        : null}
      <UI.Panel padding="flush">
        <UI.NotificationListFrame
          lead={lead}
          select={selectable ? selectAll(list.isPending) : undefined}
          selection={selection}
          selectionLabel={translate("notifications.bulk.label")}
        >
          {body}
        </UI.NotificationListFrame>
      </UI.Panel>
    </UI.Stack>
  );
}
