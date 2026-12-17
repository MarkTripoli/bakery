import { Button } from "@/components/ui/button";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { SwitchField } from "./settings-kit/toggle-field.tsx";
import { SettingsEmpty } from "./settings-kit/settings-empty.tsx";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";
import { Panel, Notice } from "@/components/page-layout";
import { ToneBadge } from "@/components/tone-badge";
import { ProviderMark } from "@/components/provider-mark";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { SearchField } from "./monitoring/search-field.tsx";
import { ChoicePopover } from "./monitoring/choice-popover.tsx";
import { StackedRow } from "./monitoring/stacked-row.tsx";
import { SettingsContent, PageHeader } from "@/components/ui/page-header";
import { formatDate } from "@bakery/i18n";
import type { MessageKey } from "@bakery/i18n";
import type { TelemetryDestination } from "../api/client.ts";
import { RouterLink } from "../app/router-link.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  type MonitoringTab,
  MonitoringTabs,
} from "./monitoring/MonitoringTabs.tsx";
import {
  type DestinationFilters,
  type DestinationKind,
  isStateFilter,
  providerForDestination,
  type ProviderInfo,
  STATE_FILTERS,
  type StateCounts,
  type StateFilter,
  stateWords,
} from "./monitoring/monitoring-display.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

/** What a refused change says. */
export type SaveNotice =
  | "failed"
  | "conflict"
  | "nameTaken"
  | "limit"
  | "noKey"
  | "offline";

export const NOTICE_KEYS = {
  failed: "installation.monitoring.notice.failed",
  conflict: "installation.monitoring.notice.conflict",
  nameTaken: "installation.monitoring.notice.nameTaken",
  limit: "installation.monitoring.notice.limit",
  noKey: "installation.monitoring.notice.noKey",
  offline: "installation.monitoring.notice.offline",
} as const satisfies Record<SaveNotice, MessageKey>;

export type InstallationMonitoringScreenProps = {
  readonly state: "loading" | "error" | "notFound" | "ready";
  /** This page of the destinations that match the search and filters, in the server's order. */
  readonly destinations: readonly TelemetryDestination[];
  readonly kinds: readonly DestinationKind[];
  readonly providers: readonly ProviderInfo[];
  /** How many match the search and filters, across every page. */
  readonly total: number;
  /** How many are in each state with no search or filter, or null before the read. */
  readonly stateCounts: StateCounts | null;
  /** The most destinations an installation can have. */
  readonly destinationLimit: number;
  /** The destination that is failing, when exactly one is. */
  readonly failing: readonly TelemetryDestination[];
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly onLoadMore: () => void;
  readonly filters: DestinationFilters;
  readonly rowNotice: SaveNotice | null;
  readonly pendingIds: readonly string[];
  readonly onFiltersChange: (filters: DestinationFilters) => void;
  /** Add a destination: opens the chooser. */
  readonly onAdd: () => void;
  /** Open one destination's page. */
  readonly onOpen: (destination: TelemetryDestination) => void;
  readonly onToggle: (
    destination: TelemetryDestination,
    enabled: boolean,
  ) => void;
  readonly onRetry: () => void;
  readonly alertsHappening: number;
  readonly channelFailing: boolean;
  readonly onTab: (tab: MonitoringTab) => void;
};

const STATE_LABEL: Readonly<Record<StateFilter, MessageKey>> = {
  all: "installation.monitoring.filter.allStates",
  working: "installation.monitoring.state.working",
  not_tested_yet: "installation.monitoring.state.notSent",
  failing: "installation.monitoring.state.failing",
  dropping_data: "installation.monitoring.state.dropping",
  off: "installation.monitoring.state.off",
};

/**
 * `/installation/monitoring`: where Bakery sends its measurements, as a table
 * that holds many destinations, with a search and filters kept in the address.
 * A destination has its own page; nothing is edited here except the switch.
 */
export function InstallationMonitoringScreen(
  props: InstallationMonitoringScreenProps,
) {
  const { translate, locale, timeZone } = useI18n();
  const phone = useShellViewport() === "phone";
  const { state, destinations, kinds, filters } = props;
  const when = (iso: string) =>
    formatDate(new Date(iso), locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    });
  const kindLabel = (id: string) =>
    kinds.find((entry) => entry.kind === id)?.label ?? id;

  if (state === "notFound") {
    return (
      <SettingsEmpty
        description={translate("installation.monitoring.notFound.body")}
        title={translate("installation.monitoring.notFound.title")}
      />
    );
  }

  const counts = props.stateCounts;
  const limit = props.destinationLimit > 0 && counts !== null &&
    counts.all >= props.destinationLimit;
  const failingCount = counts?.failing ?? 0;
  const failing = props.failing;
  const shown = destinations;
  const providerOf = (row: TelemetryDestination) =>
    providerForDestination(row, props.providers, kindLabel);
  const filtered = filters.q.trim() !== "" || filters.state !== "all" ||
    filters.provider !== null;

  const addControl = (
    <Button
      disabled={limit}
      onClick={props.onAdd}
      type="button"
      variant="default"
    >
      {translate("installation.monitoring.add")}
    </Button>
  );

  const stateWord = translate("installation.monitoring.filter.state");
  const stateLabel = `${stateWord}: ${translate(STATE_LABEL[filters.state])}`;
  const providerWord = translate("installation.monitoring.filter.provider");
  const providerText = `${providerWord}: ${
    filters.provider === null
      ? translate("installation.monitoring.filter.allProviders")
      : props.providers.find((entry) => entry.key === filters.provider)?.name ??
        filters.provider
  }`;

  const sendingSwitch = (row: TelemetryDestination) => (
    <SwitchField
      checked={row.enabled}
      disabled={props.pendingIds.includes(row.id)}
      onCheckedChange={(checked) => props.onToggle(row, checked)}
      pending={props.pendingIds.includes(row.id)}
    >
      <span className="sr-only">
        {translate("installation.monitoring.row.switchName", {
          name: row.name,
        })}
      </span>
    </SwitchField>
  );
  const rowAction = (row: TelemetryDestination) => (
    <Button onClick={() => props.onOpen(row)} type="button" variant="outline">
      {translate(
        row.state === "failing"
          ? "installation.monitoring.row.fix"
          : "installation.monitoring.row.open",
      )}
    </Button>
  );
  /** A phone row's one detail line: what it is, when it last sent, what it lost. */
  const rowLine = (row: TelemetryDestination) => {
    const line = row.lastAcceptedAt === null
      ? translate("installation.monitoring.row.lineNever", {
        kind: providerOf(row).name,
      })
      : translate("installation.monitoring.row.line", {
        kind: providerOf(row).name,
        time: when(row.lastAcceptedAt),
      });
    return row.dropped > 0
      ? translate("installation.monitoring.row.lineDropped", {
        line,
        count: row.dropped.toLocaleString(locale),
      })
      : line;
  };

  const columns: DataTableColumn<TelemetryDestination>[] = [
    {
      id: "name",
      header: translate("installation.monitoring.column.name"),
      cell: (row) => (
        <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch">
          <ProviderMark
            name={providerOf(row).name}
            provider={providerOf(row).key}
          />
          <RouterLink
            data-name="true"
            params={{ destinationId: row.id }}
            to="/installation/monitoring/$destinationId"
            variant="quiet"
          >
            {row.name}
          </RouterLink>
        </div>
      ),
    },
    {
      id: "provider",
      header: translate("installation.monitoring.column.provider"),
      width: "140px",
      cell: (row) => providerOf(row).name,
    },
    {
      id: "state",
      header: translate("installation.monitoring.column.state"),
      width: "140px",
      cell: (row) => {
        const words = stateWords(row.state);
        return <ToneBadge tone={words.tone}>{translate(words.key)}</ToneBadge>;
      },
    },
    {
      id: "lastSent",
      header: translate("installation.monitoring.column.lastSent"),
      width: "180px",
      cell: (row) =>
        row.lastAcceptedAt === null
          ? <p className="m-0 break-words text-sm text-muted-foreground">—</p>
          : when(row.lastAcceptedAt),
    },
    {
      id: "dropped",
      header: translate("installation.monitoring.column.dropped"),
      width: "90px",
      align: "end",
      cell: (row) =>
        row.dropped > 0
          ? row.dropped.toLocaleString(locale)
          : <p className="m-0 break-words text-sm text-muted-foreground">0</p>,
    },
    {
      id: "sending",
      header: translate("installation.monitoring.column.sending"),
      width: "80px",
      cell: sendingSwitch,
    },
    {
      id: "action",
      header: (
        <span className="sr-only">
          {translate("installation.monitoring.column.action")}
        </span>
      ),
      width: "104px",
      cell: rowAction,
    },
  ];

  return (
    <SettingsContent data-page="installation-monitoring" variant="wide">
      <PageHeader
        actions={state === "ready" && (counts?.all ?? 0) > 0
          ? addControl
          : undefined}
        description={translate("installation.monitoring.description")}
        flush
        heroActions
        ruled={false}
        title={translate("installation.monitoring.title")}
        variant="list"
      />
      <MonitoringTabs
        channelFailing={props.channelFailing}
        happening={props.alertsHappening}
        onSelect={props.onTab}
        selected="destinations"
      />
      {state === "loading"
        ? (
          <LoadingArea page>
            <SkeletonRows rows={2} />
          </LoadingArea>
        )
        : null}
      {state === "error"
        ? (
          <LoadFailed
            action={
              <Button onClick={props.onRetry} type="button">
                {translate("installation.monitoring.retry")}
              </Button>
            }
            title={translate("installation.monitoring.error")}
          />
        )
        : null}
      {state === "ready"
        ? (
          <>
            {failingCount === 1 && failing.length === 1
              ? (
                <Notice
                  action={
                    <Button
                      onClick={() => props.onOpen(failing[0])}
                      type="button"
                      variant="outline"
                    >
                      {translate("installation.monitoring.row.fix")}
                    </Button>
                  }
                  tone="error"
                >
                  <strong>
                    {translate("installation.monitoring.failing.title", {
                      name: failing[0].name,
                    })}
                  </strong>{" "}
                  {failing[0].lastAnswerReason ?? ""}{" "}
                  {failing[0].lastAcceptedAt === null ? "" : translate(
                    "installation.monitoring.failing.lastAccepted",
                    {
                      time: when(failing[0].lastAcceptedAt),
                    },
                  )} {failing[0].dropped > 0 && failing[0].droppedSince !== null
                    ? translate("installation.monitoring.failing.dropped", {
                      count: failing[0].dropped,
                      since: when(failing[0].droppedSince),
                    })
                    : ""}{" "}
                  {translate("installation.monitoring.failing.notAffected")}
                </Notice>
              )
              : failingCount > 1
              ? (
                <Notice
                  action={
                    <Button
                      onClick={() =>
                        props.onFiltersChange({
                          ...filters,
                          state: "failing",
                        })}
                      type="button"
                      variant="outline"
                    >
                      {translate("installation.monitoring.failing.show")}
                    </Button>
                  }
                  tone="error"
                >
                  {translate("installation.monitoring.failing.several", {
                    count: failingCount,
                  })}
                </Notice>
              )
              : null}
            {props.rowNotice !== null
              ? (
                <Notice tone="error">
                  {translate(NOTICE_KEYS[props.rowNotice])}
                </Notice>
              )
              : null}
            {counts !== null && counts.all === 0
              ? (
                <SettingsEmpty
                  action={
                    <Button onClick={props.onAdd} type="button">
                      {translate("installation.monitoring.add")}
                    </Button>
                  }
                  description={translate("installation.monitoring.empty.body")}
                  title={translate("installation.monitoring.empty.title")}
                />
              )
              : (
                <>
                  <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch">
                    <SearchField
                      clearLabel={translate("core.actions.clearSearch")}
                      aria-label={translate(
                        "installation.monitoring.search.label",
                      )}
                      name="q"
                      onValueChange={(q) =>
                        props.onFiltersChange({ ...filters, q })}
                      placeholder={translate(
                        "installation.monitoring.search.label",
                      )}
                      value={filters.q}
                    />
                    <ChoicePopover
                      label={stateWord}
                      triggerLabel={stateLabel}
                      items={STATE_FILTERS.map((choice) => ({
                        id: choice,
                        label: translate(STATE_LABEL[choice]),
                        selected: choice === filters.state,
                      }))}
                      onSelect={(id) => {
                        if (isStateFilter(id)) {
                          props.onFiltersChange({ ...filters, state: id });
                        }
                      }}
                    />
                    {props.providers.length >= 2
                      ? (
                        <ChoicePopover
                          label={providerWord}
                          triggerLabel={providerText}
                          items={[
                            {
                              id: "all",
                              label: translate(
                                "installation.monitoring.filter.allProviders",
                              ),
                              selected: filters.provider === null,
                            },
                            ...props.providers.map((entry) => ({
                              id: entry.key,
                              label: entry.name,
                              selected: entry.key === filters.provider,
                            })),
                          ]}
                          onSelect={(id) =>
                            props.onFiltersChange({
                              ...filters,
                              provider: id === "all" ? null : id,
                            })}
                        />
                      )
                      : null}
                    <p className="m-0 break-words text-sm text-muted-foreground">
                      {translate("installation.monitoring.count", {
                        count: props.total,
                      })}
                    </p>
                  </div>
                  {shown.length === 0
                    ? (
                      <SettingsEmpty
                        action={filtered
                          ? (
                            <Button
                              onClick={() =>
                                props.onFiltersChange({
                                  q: "",
                                  state: "all",
                                  provider: null,
                                })}
                              type="button"
                              variant="outline"
                            >
                              {translate(
                                "installation.monitoring.filter.clear",
                              )}
                            </Button>
                          )
                          : undefined}
                        description=""
                        title={translate(
                          "installation.monitoring.filter.none",
                        )}
                      />
                    )
                    : phone
                    ? (
                      <Panel className="gap-0 py-0 *:data-[slot=card-content]:gap-0 *:data-[slot=card-content]:px-0">
                        <div
                          className="flex min-w-0 flex-col gap-0"
                          aria-label={translate(
                            "installation.monitoring.title",
                          )}
                          role="list"
                        >
                          {shown.map((row) => {
                            const words = stateWords(row.state);
                            return (
                              <div
                                data-destination={row.id}
                                key={row.id}
                                role="listitem"
                              >
                                <StackedRow
                                  status={
                                    <ToneBadge tone={words.tone}>
                                      {translate(words.key)}
                                    </ToneBadge>
                                  }
                                  title={
                                    <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch">
                                      <ProviderMark
                                        name={providerOf(row).name}
                                        provider={providerOf(row).key}
                                      />
                                      <RouterLink
                                        data-name="true"
                                        params={{ destinationId: row.id }}
                                        to="/installation/monitoring/$destinationId"
                                        variant="quiet"
                                      >
                                        {row.name}
                                      </RouterLink>
                                    </div>
                                  }
                                >
                                  <div className="flex min-w-0 flex-wrap items-center gap-3 max-sm:flex-col max-sm:items-stretch">
                                    <p className="m-0 break-words text-xs text-muted-foreground">
                                      {rowLine(row)}
                                    </p>
                                    {sendingSwitch(row)}
                                  </div>
                                </StackedRow>
                              </div>
                            );
                          })}
                        </div>
                      </Panel>
                    )
                    : (
                      <Panel className="gap-0 py-0 *:data-[slot=card-content]:gap-0 *:data-[slot=card-content]:px-0">
                        <DataTable
                          caption={translate("installation.monitoring.title")}
                          columns={columns}
                          getRowAttributes={(row) => ({
                            "data-destination": row.id,
                          })}
                          getRowKey={(row) => row.id}
                          rows={[...shown]}
                        />
                      </Panel>
                    )}
                  {props.hasMore || shown.length < props.total
                    ? (
                      <div className="flex min-w-0 flex-wrap items-center gap-3 justify-between max-sm:flex-col max-sm:items-stretch">
                        <p className="m-0 break-words text-sm text-muted-foreground">
                          {translate("installation.monitoring.showing", {
                            shown: shown.length,
                            total: props.total,
                          })}
                        </p>
                        {props.hasMore
                          ? (
                            <BusyButton
                              busy={props.loadingMore}
                              onClick={props.onLoadMore}
                              type="button"
                              variant="outline"
                            >
                              {translate("installation.monitoring.loadMore")}
                            </BusyButton>
                          )
                          : null}
                      </div>
                    )
                    : null}
                  {limit
                    ? (
                      <p className="m-0 break-words text-sm text-muted-foreground">
                        {translate("installation.monitoring.limit")}
                      </p>
                    )
                    : null}
                </>
              )}
          </>
        )
        : null}
    </SettingsContent>
  );
}
