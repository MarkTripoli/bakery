import type { ReactNode } from "react";
import * as UI from "@bakery/ui";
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
    <UI.Button onClick={props.onAddChannel} type="button" variant="primary">
      {translate(`${A}channels.add`)}
    </UI.Button>
  );
  const goChannels = (
    <UI.Button
      onClick={() => props.onTab("channels")}
      type="button"
      variant="secondary"
    >
      {translate(`${A}channels.add`)}
    </UI.Button>
  );
  const channelsOn = props.channels.some((channel) => channel.enabled);

  const header = (
    <>
      <UI.PageHeader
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
      <UI.EmptyState
        description={translate("installation.monitoring.notFound.body")}
        inset="page"
        layout="centered"
        title={translate("installation.monitoring.notFound.title")}
        variant="filtered"
      />
    );
  }
  if (props.state !== "ready") {
    return (
      <UI.SettingsContent data-page="installation-alerts" variant="wide">
        {header}
        {props.state === "loading"
          ? (
            <LoadingArea page>
              <UI.Stack aria-busy="true" gap="compact">
                <UI.Skeleton shape="row" />
                <UI.Skeleton shape="row" />
              </UI.Stack>
            </LoadingArea>
          )
          : (
            <LoadFailed
              action={
                <UI.Button onClick={props.onRetry} type="button">
                  {translate(`${A}retry`)}
                </UI.Button>
              }
              title={translate(`${A}error`)}
            />
          )}
      </UI.SettingsContent>
    );
  }

  const ruleColumns: UI.DataTableColumn<RuleRow>[] = [
    {
      id: "when",
      header: translate(`${A}column.when`),
      cell: (rule) => (
        <UI.Stack gap="none">
          <UI.Text variant="strong">{nameOf(rule.rule, rule.label)}</UI.Text>
          <UI.Text variant="muted">{ruleSentence(rule, translate)}</UI.Text>
        </UI.Stack>
      ),
    },
    {
      id: "on",
      header: translate(`${A}column.on`),
      width: "90px",
      cell: (rule) => (
        <UI.Switch
          checked={rule.enabled}
          disabled={props.pendingRules.includes(rule.rule)}
          onChange={(event) =>
            props.onToggleRule(rule, event.currentTarget.checked)}
          pending={props.pendingRules.includes(rule.rule)}
        >
          {phone
            ? <span aria-hidden="true">{translate(`${A}rule.on`)}</span>
            : null}
          <UI.VisuallyHidden>
            {translate(`${A}switchName`, {
              name: nameOf(rule.rule, rule.label),
            })}
          </UI.VisuallyHidden>
        </UI.Switch>
      ),
    },
    {
      id: "action",
      header: (
        <UI.VisuallyHidden>{translate(`${A}column.action`)}</UI.VisuallyHidden>
      ),
      width: "90px",
      cell: (rule) => (
        <UI.Button
          aria-label={`${translate(`${A}edit`)}: ${
            nameOf(rule.rule, rule.label)
          }`}
          onClick={() => props.onEditRule(rule)}
          type="button"
          variant="secondary"
        >
          {translate(`${A}edit`)}
        </UI.Button>
      ),
    },
  ];

  const channelColumns: UI.DataTableColumn<ChannelRow>[] = [
    {
      id: "name",
      header: translate(`${A}channels.column.name`),
      cell: (channel) => (
        <RouterLink
          data-name="true"
          params={{ channelId: channel.id }}
          to="/installation/monitoring/alerts/channels/$channelId"
          variant="quiet"
        >
          {channel.name}
        </RouterLink>
      ),
    },
    {
      id: "kind",
      header: translate(`${A}channels.column.kind`),
      width: "160px",
      cell: () => translate(`${A}channels.kind.webhook`),
    },
    {
      id: "state",
      header: translate(`${A}channels.column.state`),
      width: "150px",
      cell: (channel) => {
        const words = CHANNEL_STATE_WORDS[channel.state];
        return (
          <UI.Badge
            title={channel.state === "failing"
              ? channel.lastAnswerReason ?? undefined
              : undefined}
            tone={words.tone}
          >
            {translate(words.key)}
          </UI.Badge>
        );
      },
    },
    {
      id: "action",
      header: (
        <UI.VisuallyHidden>
          {translate(`${A}channels.column.action`)}
        </UI.VisuallyHidden>
      ),
      width: "104px",
      cell: (channel) => (
        <UI.Button
          onClick={() => props.onOpenChannel(channel)}
          type="button"
          variant="secondary"
        >
          {translate(
            channel.state === "failing"
              ? `${A}channels.fix`
              : `${A}channels.open`,
          )}
        </UI.Button>
      ),
    },
  ];

  const firingColumns: UI.DataTableColumn<FiringRow>[] = [
    {
      id: "alert",
      header: translate(`${A}recent.column.alert`),
      cell: (row) => (
        <UI.Stack gap="none">
          <UI.Text variant="strong">{nameOf(row.rule)}</UI.Text>
          <UI.Text variant="muted">{row.text}</UI.Text>
        </UI.Stack>
      ),
    },
    {
      id: "started",
      header: translate(`${A}recent.column.started`),
      width: "180px",
      cell: (row) => (
        <UI.Text title={exact(row.firedAt)}>
          {translate(`${A}happening.started`, {
            time: changedWhen(row.firedAt, now, locale, timeZone),
          })}
        </UI.Text>
      ),
    },
    {
      id: "status",
      header: translate(`${A}recent.column.what`),
      width: "160px",
      cell: () => (
        <UI.Badge tone="danger">{translate(`${A}happening.badge`)}</UI.Badge>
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

  const eventColumns: UI.DataTableColumn<EventRow>[] = [
    {
      id: "started",
      header: translate(`${A}recent.column.started`),
      width: "170px",
      cell: (event) => (
        <UI.Text title={exact(event.occurredAt)}>
          {changedWhen(event.occurredAt, now, locale, timeZone)}
        </UI.Text>
      ),
    },
    {
      id: "alert",
      header: translate(`${A}recent.column.alert`),
      cell: (event) => (
        <UI.Stack gap="none">
          <UI.Text variant="strong">{nameOf(event.rule)}</UI.Text>
          <UI.Text variant="muted">{event.text}</UI.Text>
        </UI.Stack>
      ),
    },
    {
      id: "what",
      header: translate(`${A}recent.column.what`),
      width: "190px",
      cell: (event) => (
        <UI.Text variant={event.kind === "resolved" ? "muted" : undefined}>
          {what(event)}
        </UI.Text>
      ),
    },
    {
      id: "sent",
      header: translate(`${A}recent.column.sent`),
      width: "190px",
      cell: (event) =>
        event.channelsOk === 0 && event.channelsFailed === 0
          ? <UI.Text variant="muted">{translate(`${A}sent.none`)}</UI.Text>
          : (
            <UI.Stack gap="none">
              {event.channelsOk > 0
                ? (
                  <UI.Text>
                    {translate(`${A}sent.delivered`, {
                      count: event.channelsOk,
                    })}
                  </UI.Text>
                )
                : null}
              {event.channelsFailed > 0
                ? (
                  <UI.Text variant="error">
                    {translate(`${A}sent.failed`, {
                      count: event.channelsFailed,
                    })}
                  </UI.Text>
                )
                : null}
            </UI.Stack>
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
    <UI.Stack aria-label={label} gap="none" role="list">
      {rows.map((row) => (
        <div {...row.attributes} key={row.key} role="listitem">
          {row.node}
        </div>
      ))}
    </UI.Stack>
  );

  return (
    <UI.SettingsContent data-page="installation-alerts" variant="wide">
      {header}
      {props.tab === "alerts"
        ? (
          <>
            {props.toggleFailed
              ? (
                <UI.InlineNotice tone="error">
                  {translate(`${A}toggleFailed`)}
                </UI.InlineNotice>
              )
              : null}
            {props.channels.length === 0 || !channelsOn
              ? (
                <UI.InlineNotice action={goChannels} tone="warning">
                  {translate(`${A}noChannels`)}
                </UI.InlineNotice>
              )
              : null}
            <UI.Panel>
              <UI.PanelHead title={translate(`${A}title`)} />
              <UI.Stack gap="standard">
                <UI.Text variant="muted">{translate(`${A}intro`)}</UI.Text>
                <UI.DataTable
                  caption={translate(`${A}title`)}
                  captionHidden
                  columns={ruleColumns}
                  getRowAttributes={(rule) => ({
                    "data-alert-rule": rule.rule,
                  })}
                  getRowKey={(rule) => rule.rule}
                  rows={[...props.rules]}
                  variant="ruled"
                />
              </UI.Stack>
            </UI.Panel>
          </>
        )
        : null}
      {props.tab === "channels"
        ? (
          <>
            <UI.Panel padding="flush">
              <UI.PanelHead
                divided
                title={translate(`${A}channels.title`)}
              />
              {phone && props.channels.length > 0
                ? phoneRows(
                  translate(`${A}channels.title`),
                  props.channels.map((channel) => ({
                    key: channel.id,
                    attributes: { "data-channel": channel.id },
                    node: (
                      <UI.StackedRow
                        linked
                        status={channelColumns[2].cell(channel)}
                        title={channelColumns[0].cell(channel)}
                      >
                        <UI.Text variant="caption">
                          {channelColumns[1].cell(channel)}
                        </UI.Text>
                      </UI.StackedRow>
                    ),
                  })),
                )
                : (
                  <UI.DataTable
                    caption={translate(`${A}channels.title`)}
                    captionHidden
                    columns={channelColumns}
                    emptyMessage={translate(`${A}channels.empty`)}
                    getRowAttributes={(channel) => ({
                      "data-channel": channel.id,
                    })}
                    getRowKey={(channel) => channel.id}
                    inset="edge"
                    rows={[...props.channels]}
                    state={props.channels.length === 0 ? "empty" : "ready"}
                    variant="ruled"
                  />
                )}
            </UI.Panel>
          </>
        )
        : null}
      {props.tab === "history"
        ? (
          <>
            {props.firing.length > 0
              ? (
                <UI.Panel padding="flush">
                  <UI.PanelHead
                    divided
                    title={translate(`${A}happening.title`)}
                  />
                  {phone
                    ? phoneRows(
                      translate(`${A}happening.title`),
                      props.firing.map((row) => ({
                        key: `${row.rule}:${row.subject}`,
                        attributes: {
                          "data-firing": `${row.rule}:${row.subject}`,
                        },
                        node: (
                          <UI.StackedRow
                            status={firingColumns[2].cell(row)}
                            title={nameOf(row.rule)}
                          >
                            <UI.Text variant="muted">{row.text}</UI.Text>
                            {firingColumns[1].cell(row)}
                          </UI.StackedRow>
                        ),
                      })),
                    )
                    : (
                      <UI.DataTable
                        caption={translate(`${A}happening.title`)}
                        captionHidden
                        columns={firingColumns}
                        getRowAttributes={(row) => ({
                          "data-firing": `${row.rule}:${row.subject}`,
                        })}
                        getRowKey={(row) => `${row.rule}:${row.subject}`}
                        inset="edge"
                        rows={[...props.firing]}
                        rowSize="auto"
                        variant="ruled"
                      />
                    )}
                </UI.Panel>
              )
              : null}
            <UI.Panel padding="flush">
              <UI.PanelHead
                divided
                title={translate(`${A}recent.title`)}
              />
              {props.historyState === "loading"
                ? (
                  <LoadingArea>
                    <UI.Stack aria-busy="true" gap="compact">
                      <UI.Skeleton shape="row" />
                      <UI.Skeleton shape="row" />
                    </UI.Stack>
                  </LoadingArea>
                )
                : props.historyState === "error"
                ? (
                  <UI.InlineNotice
                    action={
                      <UI.Button
                        onClick={props.onRetryHistory}
                        type="button"
                        variant="secondary"
                      >
                        {translate(`${A}retry`)}
                      </UI.Button>
                    }
                    tone="error"
                  >
                    {translate(`${A}historyError`)}
                  </UI.InlineNotice>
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
                            <UI.StackedRow title={nameOf(event.rule)}>
                              <UI.Text variant="muted">{event.text}</UI.Text>
                              {eventColumns[0].cell(event)}
                              {eventColumns[2].cell(event)}
                              {eventColumns[3].cell(event)}
                            </UI.StackedRow>
                          ),
                        })),
                      )
                      : (
                        <UI.DataTable
                          caption={translate(`${A}recent.title`)}
                          captionHidden
                          columns={eventColumns}
                          emptyMessage={translate(`${A}recent.empty`)}
                          getRowAttributes={(event) => ({
                            "data-event": event.id,
                          })}
                          getRowKey={(event) => event.id}
                          inset="edge"
                          rows={[...props.events]}
                          rowSize="auto"
                          state={props.events.length === 0 ? "empty" : "ready"}
                          variant="ruled"
                        />
                      )}
                    {props.hasMore
                      ? (
                        <UI.Inline gap="standard">
                          <UI.Button
                            loading={props.loadingMore}
                            onClick={props.onLoadMore}
                            type="button"
                            variant="secondary"
                          >
                            {translate(`${A}recent.loadMore`)}
                          </UI.Button>
                        </UI.Inline>
                      )
                      : null}
                  </>
                )}
            </UI.Panel>
          </>
        )
        : null}
    </UI.SettingsContent>
  );
}
