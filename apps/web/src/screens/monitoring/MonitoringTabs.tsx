import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export type MonitoringTab = "destinations" | "alerts";

export function MonitoringTabs(
  { selected, happening, onSelect }: {
    readonly selected: MonitoringTab;
    readonly happening: number;
    readonly onSelect: (tab: MonitoringTab) => void;
  },
) {
  const { translate } = useI18n();
  return (
    <UI.Tabs
      aria-label={translate("installation.monitoring.alerts.tabs.label")}
      onSelect={(id) => {
        if (id === "destinations" || id === "alerts") onSelect(id);
      }}
      selectedId={selected}
      tabs={[
        {
          id: "destinations",
          label: translate("installation.monitoring.alerts.tabs.destinations"),
          content: null,
        },
        {
          id: "alerts",
          label: happening > 0
            ? translate(
              "installation.monitoring.alerts.tabs.alertsHappening",
              { count: happening },
            )
            : translate("installation.monitoring.alerts.tabs.alerts"),
          content: null,
        },
      ]}
      variant="route"
    />
  );
}
