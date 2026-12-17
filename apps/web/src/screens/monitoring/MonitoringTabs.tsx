import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/page-layout";
import { ToneBadge } from "@/components/tone-badge";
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
          <Notice
            action={selected === "history" ? undefined : (
              <Button
                onClick={() => onSelect("history")}
                type="button"
                variant="outline"
              >
                {translate(`${A}tabs.seeHistory`)}
              </Button>
            )}
            tone="error"
          >
            {translate(`${A}tabs.happeningNow`, { count: happening })}
          </Notice>
        )
        : null}
      <Tabs
        onValueChange={(id) => {
          if (isMonitoringTab(id)) onSelect(id);
        }}
        value={selected}
      >
        <TabsList
          aria-label={translate(`${A}tabs.label`)}
          className="max-w-full justify-start overflow-x-auto"
          variant="line"
        >
          <TabsTrigger value="destinations">
            {translate(`${A}tabs.destinations`)}
          </TabsTrigger>
          <TabsTrigger value="alerts">
            {translate(`${A}tabs.alerts`)}
          </TabsTrigger>
          <TabsTrigger value="channels">
            {translate(`${A}tabs.channels`)}
            {channelFailing
              ? (
                <span
                  className="inline-block size-2 rounded-full bg-warning"
                  data-tone="warning"
                >
                  <span className="sr-only">
                    {translate(`${A}tabs.channelsFailing`)}
                  </span>
                </span>
              )
              : null}
          </TabsTrigger>
          <TabsTrigger value="history">
            {translate(`${A}tabs.history`)}
            {happening > 0
              ? <ToneBadge tone="danger">{happening}</ToneBadge>
              : null}
          </TabsTrigger>
        </TabsList>
        <TabsContent tabIndex={-1} value={selected} />
      </Tabs>
    </>
  );
}
