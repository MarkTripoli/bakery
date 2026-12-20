import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { SwitchField } from "./settings-kit/toggle-field.tsx";
import { SettingsEmpty } from "./settings-kit/settings-empty.tsx";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";
import { Panel, Notice } from "@/components/page-layout";
import { ToneBadge } from "@/components/tone-badge";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { StackedRow } from "./monitoring/stacked-row.tsx";
import { SettingsContent, PageHeader } from "@/components/ui/page-header";
import { formatDate } from "@bakery/i18n";
import { RouterLink } from "../app/router-link.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { changedWhen } from "../pages/library/skills-state.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  type ChannelRow,
  type EventRow,
  firedBefore,
  type FiringRow,
  type RuleRow,
  spanBetween,
} from "./monitoring/alerts-display.ts";
import {
  CHANNEL_STATE_WORDS,
  ruleName,
  ruleSentence,
  spanWords,
} from "./monitoring/alerts-words.ts";
import {
  type MonitoringTab,
  MonitoringTabs,
} from "./monitoring/MonitoringTabs.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

const A = "installation.monitoring.alerts." as const;

export type InstallationAlertsScreenProps = {
  readonly tab: "alerts" | "channels" | "history";
  readonly state: "loading" | "error" | "notFound" | "ready";
  readonly rules: readonly RuleRow[];
  readonly channels: readonly ChannelRow[];
  readonly firing: readonly FiringRow[];
  readonly events: readonly EventRow[];
  readonly historyState: "loading" | "error" | "ready";
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly pendingRules: readonly string[];
  readonly toggleFailed: boolean;
  readonly onTab: (tab: MonitoringTab) => void;
  readonly onToggleRule: (rule: RuleRow, enabled: boolean) => void;
  readonly onEditRule: (rule: RuleRow) => void;
  readonly onAddChannel: () => void;
  readonly onOpenChannel: (channel: ChannelRow) => void;
  readonly onLoadMore: () => void;
  readonly onRetry: () => void;
  readonly onRetryHistory: () => void;
};

export function InstallationAlertsScreen(
  props: InstallationAlertsScreenProps,
) {
  const { translate, locale, timeZone } = useI18n();
  const phone = useShellViewport() === "phone";
  const happening = props.rules.reduce((total, rule) => total + rule.firing, 0);
  const now = new Date();
  const exact = (iso: string) =>
    formatDate(new Date(iso), locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    });
  const nameOf = (rule: string | null, fallback = "") =>
    rule === null ? translate(`${A}recent.testName`) : ruleName(
      rule,
      props.rules.find((row) => row.rule === rule)?.label ?? fallback,
      translate,
    );
  const addChannel = (
    <Button onClick={props.onAddChannel} type="button" variant="default">
      {translate(`${A}channels.add`)}
    </Button>
  );
  const goChannels = (
    <Button
      onClick={() => props.onTab("channels")}
      type="button"
      variant="outline"
    >
      {translate(`${A}channels.add`)}
    </Button>
  );
  const channelsOn = props.channels.some((channel) => channel.enabled);

  const header = (
    <>
      <PageHeader
        actions={props.state === "ready" && props.tab === "channels"
          ? addChannel
          : undefined}
        description={translate("installation.monitoring.description")}
        flush
        heroActions
        ruled={false}
        title={translate("installation.monitoring.title")}
        variant="list"
      />
      <MonitoringTabs
        channelFailing={props.channels.some((channel) =>
          channel.state === "failing"
        )}
        happening={happening}
        onSelect={props.onTab}
        selected={props.tab}
      />
    </>
  );

  if (props.state === "notFound") {
    return (
      <SettingsEmpty
        description={translate("installation.monitoring.notFound.body")}
        title={translate("installation.monitoring.notFound.title")}
      />
    );
  }
  if (props.state !== "ready") {
    return (
      <SettingsContent data-page="installation-alerts" variant="wide">
        {header}
        {props.state === "loading"
          ? (
            <LoadingArea page>
              <SkeletonRows rows={2} />
            </LoadingArea>
          )
          : (
            <LoadFailed
              action={
                <Button onClick={props.onRetry} type="button">
                  {translate(`${A}retry`)}
                </Button>
              }
              title={translate(`${A}error`)}
            />
          )}
      </SettingsContent>
    );
  }

  const ruleColumns: DataTableColumn<RuleRow>[] = [
    {
      id: "when",
      header: translate(`${A}column.when`),
      cell: (rule) => (
        <div className="flex min-w-0 flex-col gap-0">
          <p className="m-0 break-words text-sm font-medium text-foreground">
            {nameOf(rule.rule, rule.label)}
          </p>
          <p className="m-0 break-words text-sm text-muted-foreground">
            {ruleSentence(rule, translate)}
          </p>
        </div>
      ),
    },
    {
      id: "on",
      header: translate(`${A}column.on`),
      width: "90px",
      cell: (rule) => (
        <SwitchField
          checked={rule.enabled}
          disabled={props.pendingRules.includes(rule.rule)}
          onCheckedChange={(checked) => props.onToggleRule(rule, checked)}
          pending={props.pendingRules.includes(rule.rule)}
        >
          {phone
            ? <span aria-hidden="true">{translate(`${A}rule.on`)}</span>
            : null}
          <span className="sr-only">
            {translate(`${A}switchName`, {
              name: nameOf(rule.rule, rule.label),
            })}
          </span>
        </SwitchField>
      ),
    },
    {
      id: "action",
      header: <span className="sr-only">{translate(`${A}column.action`)}</span>,
      width: "90px",
      cell: (rule) => (
        <Button
          aria-label={`${translate(`${A}edit`)}: ${
            nameOf(rule.rule, rule.label)
          }`}
          onClick={() => props.onEditRule(rule)}
          type="button"
          variant="outline"
        >
          {translate(`${A}edit`)}
        </Button>
      ),
    },
  ];

  const channelColumns: DataTableColumn<ChannelRow>[] = [
    {
      id: "name",
      header: translate(`${A}channels.column.name`),
      cell: (channel) => (
        <span className="inline-flex min-h-7 items-center">
          <RouterLink
            data-name="true"
            params={{ channelId: channel.id }}
            to="/installation/monitoring/alerts/channels/$channelId"
            variant="quiet"
          >
            {channel.name}
          </RouterLink>
        </span>
      ),
    },
    {
      id: "kind",
      header: translate(`${A}channels.column.kind`),
      width: "160px",
      cell: () => (
        <span className="inline-flex min-h-7 items-center">
          {translate(`${A}channels.kind.webhook`)}
        </span>
      ),
    },
    {
      id: "state",
      header: translate(`${A}channels.column.state`),
      width: "150px",
      cell: (channel) => {
        const words = CHANNEL_STATE_WORDS[channel.state];
        return (
          <span className="inline-flex min-h-7 items-center">
            <ToneBadge
              title={channel.state === "failing"
                ? channel.lastAnswerReason ?? undefined
                : undefined}
              tone={words.tone}
            >
              {translate(words.key)}
            </ToneBadge>
          </span>
        );
      },
    },
    {
      id: "action",
      header: (
        <span className="sr-only">
          {translate(`${A}channels.column.action`)}
        </span>
      ),
      width: "104px",
      cell: (channel) => (
        <Button
          onClick={() => props.onOpenChannel(channel)}
          type="button"
          variant="outline"
        >
          {translate(
            channel.state === "failing"
              ? `${A}channels.fix`
              : `${A}channels.open`,
          )}
        </Button>
      ),
    },
  ];

  const firingColumns: DataTableColumn<FiringRow>[] = [
    {
      id: "alert",
      header: translate(`${A}recent.column.alert`),
      cell: (row) => (
        <div className="flex min-w-0 flex-col gap-0">
          <p className="m-0 break-words text-sm font-medium text-foreground">
            {nameOf(row.rule)}
          </p>
          <p className="m-0 break-words text-sm text-muted-foreground">
            {row.text}
          </p>
        </div>
      ),
    },
    {
      id: "started",
      header: translate(`${A}recent.column.started`),
      width: "180px",
      cell: (row) => (
        <p
          className="m-0 break-words text-sm text-foreground"
          title={exact(row.firedAt)}
        >
          {translate(`${A}happening.started`, {
            time: changedWhen(row.firedAt, now, locale, timeZone),
          })}
        </p>
      ),
    },
    {
      id: "status",
      header: translate(`${A}recent.column.what`),
      width: "160px",
      cell: () => (
        <ToneBadge tone="danger">{translate(`${A}happening.badge`)}</ToneBadge>
      ),
    },
  ];

  const what = (event: EventRow) => {
    if (event.kind === "test") return translate(`${A}recent.test`);
    if (event.kind === "fired") return translate(`${A}recent.fired`);
    const start = firedBefore(event, props.events);
    return start === null
      ? translate(`${A}recent.over`)
      : translate(`${A}recent.overAfter`, {
        duration: spanWords(
          spanBetween(start.occurredAt, event.occurredAt),
          translate,
        ),
      });
  };

  const eventColumns: DataTableColumn<EventRow>[] = [
    {
      id: "started",
      header: translate(`${A}recent.column.started`),
      width: "170px",
      cell: (event) => (
        <p
          className="m-0 break-words text-sm text-foreground"
          title={exact(event.occurredAt)}
        >
          {changedWhen(event.occurredAt, now, locale, timeZone)}
        </p>
      ),
    },
    {
      id: "alert",
      header: translate(`${A}recent.column.alert`),
      cell: (event) => (
        <div className="flex min-w-0 flex-col gap-0">
          <p className="m-0 break-words text-sm font-medium text-foreground">
            {nameOf(event.rule)}
          </p>
          <p className="m-0 break-words text-sm text-muted-foreground">
            {event.text}
          </p>
        </div>
      ),
    },
    {
      id: "what",
      header: translate(`${A}recent.column.what`),
      width: "190px",
      cell: (event) => (
        <p className="m-0 break-words undefined">
          {what(event)}
        </p>
      ),
    },
    {
      id: "sent",
      header: translate(`${A}recent.column.sent`),
      width: "190px",
      cell: (event) =>
        event.channelsOk === 0 && event.channelsFailed === 0
          ? (
            <p className="m-0 break-words text-sm text-muted-foreground">
              {translate(`${A}sent.none`)}
            </p>
          )
          : (
            <div className="flex min-w-0 flex-col gap-0">
              {event.channelsOk > 0
                ? (
                  <p className="m-0 break-words text-sm text-foreground">
                    {translate(`${A}sent.delivered`, {
                      count: event.channelsOk,
                    })}
                  </p>
                )
                : null}
              {event.channelsFailed > 0
                ? (
                  <p className="m-0 break-words text-sm text-destructive">
                    {translate(`${A}sent.failed`, {
                      count: event.channelsFailed,
                    })}
                  </p>
                )
                : null}
            </div>
          ),
    },
  ];

  const phoneRows = (
    label: string,
    rows: readonly {
      readonly key: string;
      readonly attributes: Record<`data-${string}`, string>;
      readonly node: ReactNode;
    }[],
  ) => (
    <div className="flex min-w-0 flex-col gap-0" aria-label={label} role="list">
      {rows.map((row) => (
        <div {...row.attributes} key={row.key} role="listitem">
          {row.node}
        </div>
      ))}
    </div>
  );

  return (
    <SettingsContent data-page="installation-alerts" variant="wide">
      {header}
      {props.tab === "alerts"
        ? (
          <>
            {props.toggleFailed
              ? (
                <Notice tone="error">
                  {translate(`${A}toggleFailed`)}
                </Notice>
              )
              : null}
            {props.channels.length === 0 || !channelsOn
              ? (
                <Notice action={goChannels} tone="warning">
                  {translate(`${A}noChannels`)}
                </Notice>
              )
              : null}
            <Panel title={translate(`${A}title`)}>
              <div className="flex min-w-0 flex-col gap-3">
                <p className="m-0 break-words text-sm text-muted-foreground">
                  {translate(`${A}intro`)}
                </p>
                <DataTable
                  caption={translate(`${A}title`)}
                  columns={ruleColumns}
                  getRowAttributes={(rule) => ({
                    "data-alert-rule": rule.rule,
                  })}
                  getRowKey={(rule) => rule.rule}
                  rows={[...props.rules]}
                />
              </div>
            </Panel>
          </>
        )
        : null}
      {props.tab === "channels"
        ? (
          <>
            <Panel
              title={translate(`${A}channels.title`)}
              className="gap-0 py-0 *:data-[slot=card-header]:border-b *:data-[slot=card-header]:py-3 *:data-[slot=card-content]:gap-0 *:data-[slot=card-content]:px-0"
            >
              {phone && props.channels.length > 0
                ? phoneRows(
                  translate(`${A}channels.title`),
                  props.channels.map((channel) => ({
                    key: channel.id,
                    attributes: { "data-channel": channel.id },
                    node: (
                      <StackedRow
                        linked
                        status={channelColumns[2].cell(channel)}
                        title={channelColumns[0].cell(channel)}
                      >
                        <p className="m-0 break-words text-xs text-muted-foreground">
                          {channelColumns[1].cell(channel)}
                        </p>
                      </StackedRow>
                    ),
                  })),
                )
                : (
                  <DataTable
                    caption={translate(`${A}channels.title`)}
                    columns={channelColumns}
                    emptyMessage={translate(`${A}channels.empty`)}
                    getRowAttributes={(channel) => ({
                      "data-channel": channel.id,
                    })}
                    getRowKey={(channel) => channel.id}
                    rows={[...props.channels]}
                  />
                )}
            </Panel>
          </>
        )
        : null}
      {props.tab === "history"
        ? (
          <>
            {props.firing.length > 0
              ? (
                <Panel
                  title={translate(`${A}happening.title`)}
                  className="gap-0 py-0 *:data-[slot=card-header]:border-b *:data-[slot=card-header]:py-3 *:data-[slot=card-content]:gap-0 *:data-[slot=card-content]:px-0"
                >
                  {phone
                    ? phoneRows(
                      translate(`${A}happening.title`),
                      props.firing.map((row) => ({
                        key: `${row.rule}:${row.subject}`,
                        attributes: {
                          "data-firing": `${row.rule}:${row.subject}`,
                        },
                        node: (
                          <StackedRow
                            status={firingColumns[2].cell(row)}
                            title={nameOf(row.rule)}
                          >
                            <p className="m-0 break-words text-sm text-muted-foreground">
                              {row.text}
                            </p>
                            {firingColumns[1].cell(row)}
                          </StackedRow>
                        ),
                      })),
                    )
                    : (
                      <DataTable
                        caption={translate(`${A}happening.title`)}
                        columns={firingColumns}
                        getRowAttributes={(row) => ({
                          "data-firing": `${row.rule}:${row.subject}`,
                        })}
                        getRowKey={(row) => `${row.rule}:${row.subject}`}
                        rows={[...props.firing]}
                      />
                    )}
                </Panel>
              )
              : null}
            <Panel
              title={translate(`${A}recent.title`)}
              className="gap-0 py-0 *:data-[slot=card-header]:border-b *:data-[slot=card-header]:py-3 *:data-[slot=card-content]:gap-0 *:data-[slot=card-content]:px-0"
            >
              {props.historyState === "loading"
                ? (
                  <LoadingArea>
                    <SkeletonRows rows={2} />
                  </LoadingArea>
                )
                : props.historyState === "error"
                ? (
                  <Notice
                    action={
                      <Button
                        onClick={props.onRetryHistory}
                        type="button"
                        variant="outline"
                      >
                        {translate(`${A}retry`)}
                      </Button>
                    }
                    tone="error"
                  >
                    {translate(`${A}historyError`)}
                  </Notice>
                )
                : (
                  <>
                    {phone && props.events.length > 0
                      ? phoneRows(
                        translate(`${A}recent.title`),
                        props.events.map((event) => ({
                          key: event.id,
                          attributes: { "data-event": event.id },
                          node: (
                            <StackedRow title={nameOf(event.rule)}>
                              <p className="m-0 break-words text-sm text-muted-foreground">
                                {event.text}
                              </p>
                              {eventColumns[0].cell(event)}
                              {eventColumns[2].cell(event)}
                              {eventColumns[3].cell(event)}
                            </StackedRow>
                          ),
                        })),
                      )
                      : (
                        <DataTable
                          caption={translate(`${A}recent.title`)}
                          columns={eventColumns}
                          emptyMessage={translate(`${A}recent.empty`)}
                          getRowAttributes={(event) => ({
                            "data-event": event.id,
                          })}
                          getRowKey={(event) => event.id}
                          rows={[...props.events]}
                        />
                      )}
                    {props.hasMore
                      ? (
                        <div className="flex min-w-0 flex-wrap items-center gap-3 max-sm:flex-col max-sm:items-stretch">
                          <BusyButton
                            busy={props.loadingMore}
                            onClick={props.onLoadMore}
                            type="button"
                            variant="outline"
                          >
                            {translate(`${A}recent.loadMore`)}
                          </BusyButton>
                        </div>
                      )
                      : null}
                  </>
                )}
            </Panel>
          </>
        )
        : null}
    </SettingsContent>
  );
}
