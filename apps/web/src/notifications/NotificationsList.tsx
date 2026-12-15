import type { NotificationResponse } from "../api/client.ts";
import {
  InboxGroup,
  InboxGroups,
  InboxRow,
} from "../components/inbox/inbox.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  DAY_GROUP_LABEL,
  firstSentence,
  groupByDay,
  isWaitingKind,
  NOTIFICATION_COPY,
  versionOfAnchor,
} from "./presentation.ts";

export type NotificationsListProps = {
  readonly rows: readonly NotificationResponse[];
  readonly unreadLabel: string;
  readonly untitledLabel: string;
  readonly someoneLabel: string;
  readonly unavailableLabel: string;
  readonly onToggleRead?: (row: NotificationResponse) => void;
  readonly selectedIds?: ReadonlySet<string>;
  readonly onSelectedChange?: (
    row: NotificationResponse,
    selected: boolean,
  ) => void;
  readonly onOpenRow?: (row: NotificationResponse) => void;
  readonly pendingReadIds?: ReadonlySet<string>;
  readonly highlightId?: string | null;
};

export function NotificationsList(
  {
    highlightId = null,
    onOpenRow,
    onSelectedChange,
    onToggleRead,
    pendingReadIds,
    rows,
    selectedIds,
    serverNow,
    someoneLabel,
    unavailableLabel,
    unreadLabel,
    untitledLabel,
  }: NotificationsListProps & { readonly serverNow?: Date },
) {
  const { translate } = useI18n();
  const groups = groupByDay(rows, serverNow);
  const relativeTime = (createdAt: string, now: Date = new Date()): string => {
    const minutes = Math.round(
      (now.getTime() - new Date(createdAt).getTime()) / 60_000,
    );
    if (minutes < 1) return translate("notifications.time.justNow");
    if (minutes < 60) {
      return translate("notifications.time.minutes", { count: minutes });
    }
    const hours = Math.round(minutes / 60);
    if (hours < 24) {
      return translate("notifications.time.hours", { count: hours });
    }
    const days = Math.round(hours / 24);
    if (days === 1) return translate("notifications.time.yesterday");
    return translate("notifications.time.days", { count: days });
  };

  const renderRow = (row: NotificationResponse) => {
    const copy = NOTIFICATION_COPY[row.kind];
    const actorName = row.actor?.displayName ?? someoneLabel;
    const destinationTitle = row.destination.available
      ? row.destination.title ?? untitledLabel
      : unavailableLabel;
    const headline = copy.stoppedBecause && row.stopSentence
      ? translate(copy.stoppedBecause, {
        sentence: firstSentence(row.stopSentence),
      })
      : translate(copy.headline, { actor: actorName });
    const version = row.kind === "document_version"
      ? versionOfAnchor(row.targetAnchor)
      : null;
    const destination = copy.destination && version !== null &&
        row.destination.available
      ? translate(copy.destination, {
        document: row.destination.title ?? untitledLabel,
        version,
      })
      : destinationTitle;
    return (
      <InboxRow
        key={row.id}
        id={row.id}
        unread={!row.read}
        unreadLabel={unreadLabel}
        headline={headline}
        destination={destination}
        actor={copy.lane === "person"
          ? {
            kind: "person",
            name: actorName,
            src: row.actor?.avatarUrl ?? null,
          }
          : { kind: "event", tile: copy.tile ?? "check" }}
        href={row.destination.available
          ? `/notifications?open=${row.id}&r=${row.revision}`
          : null}
        relativeTime={relativeTime(row.createdAt, serverNow)}
        exactTime={new Date(row.createdAt).toLocaleString()}
        highlighted={row.id === highlightId}
        onSelect={(event) => {
          if (
            onOpenRow === undefined || event.button !== 0 ||
            event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
          ) return;
          event.preventDefault();
          onOpenRow(row);
        }}
        selection={onSelectedChange === undefined ? undefined : {
          checked: selectedIds?.has(row.id) ?? false,
          label: translate("notifications.row.select", {
            headline,
            title: destinationTitle,
          }),
          onChange: (selected) => onSelectedChange(row, selected),
        }}
        readToggle={onToggleRead === undefined ? undefined : {
          disabled: pendingReadIds?.has(row.id) ?? false,
          label: translate(
            row.read
              ? "notifications.row.markUnread"
              : "notifications.row.markRead",
          ),
          name: translate(
            row.read
              ? "notifications.row.markUnreadNamed"
              : "notifications.row.markReadNamed",
            { headline },
          ),
          onToggle: () => onToggleRead(row),
        }}
        waitingLabel={isWaitingKind(row.kind) && row.destination.available
          ? translate("notifications.row.waiting")
          : undefined}
      />
    );
  };

  return (
    <InboxGroups>
      {groups.map(([group, groupRows]) => (
        <InboxGroup key={group} heading={translate(DAY_GROUP_LABEL[group])}>
          {groupRows.map(renderRow)}
        </InboxGroup>
      ))}
    </InboxGroups>
  );
}
