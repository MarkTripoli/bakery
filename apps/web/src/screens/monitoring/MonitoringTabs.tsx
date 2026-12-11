import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export type MonitoringTab = "destinations" | "alerts" | "channels" | "history";

const TABS: readonly MonitoringTab[] = [
  "destinations",
  "alerts",
  "channels",
  "history",
];

export function isMonitoringTab(value: unknown): value is MonitoringTab {
  return TABS.some((tab) => tab === value);
}

export function MonitoringTabs(
  { selected, happening, channelFailing, onSelect }: {
    readonly selected: MonitoringTab;
    readonly happening: number;
    readonly channelFailing: boolean;
    readonly onSelect: (tab: MonitoringTab) => void;
  },
) {
  const { translate } = useI18n();
  const A = "installation.monitoring.alerts." as const;
  return (
    <>
      {happening > 0
        ? (
          <UI.InlineNotice
            action={selected === "history" ? undefined : (
              <UI.Button
                onClick={() => onSelect("history")}
                type="button"
                variant="secondary"
              >
                {translate(`${A}tabs.seeHistory`)}
              </UI.Button>
            )}
            tone="error"
          >
            {translate(`${A}tabs.happeningNow`, { count: happening })}
          </UI.InlineNotice>
        )
        : null}
      <UI.Tabs
        aria-label={translate(`${A}tabs.label`)}
        onSelect={(id) => {
          if (isMonitoringTab(id)) onSelect(id);
        }}
        selectedId={selected}
        tabs={[
          {
            id: "destinations",
            label: translate(`${A}tabs.destinations`),
            content: null,
          },
          {
            id: "alerts",
            label: translate(`${A}tabs.alerts`),
            content: null,
          },
          {
            id: "channels",
            label: translate(`${A}tabs.channels`),
            badge: channelFailing
              ? (
                <UI.StatusDot size="small" tone="warning">
                  <UI.VisuallyHidden>
                    {translate(`${A}tabs.channelsFailing`)}
                  </UI.VisuallyHidden>
                </UI.StatusDot>
              )
              : undefined,
            content: null,
          },
          {
            id: "history",
            label: translate(`${A}tabs.history`),
            badge: happening > 0
              ? <UI.Badge tone="danger">{happening}</UI.Badge>
              : undefined,
            content: null,
          },
        ]}
        variant="route"
      />
    </>
  );
}
