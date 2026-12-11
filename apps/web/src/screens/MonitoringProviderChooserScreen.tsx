import * as UI from "@bakery/ui";
import { useI18n } from "../i18n/I18nProvider.tsx";
import type { ProviderInfo } from "./monitoring/monitoring-display.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

export type MonitoringProviderChooserScreenProps = {
  readonly state: "loading" | "error" | "ready";
  readonly providers: readonly ProviderInfo[];
  /** A row was chosen: open the form for this provider. */
  readonly onChoose: (key: string) => void;
  readonly onCancel: () => void;
  readonly onRetry: () => void;
};

/**
 * `/installation/monitoring/new`: where Bakery should send its measurements.
 * One row per provider the server lists, with its mark, its name and one
 * sentence; a row opens the form for that provider. The marks are shown only
 * beside the provider's name, and the page says whose they are.
 */
export function MonitoringProviderChooserScreen(
  props: MonitoringProviderChooserScreenProps,
) {
  const { translate } = useI18n();
  const ordered = [
    ...props.providers.filter((entry) => UI.providerHasMark(entry.key)),
    ...props.providers.filter((entry) => !UI.providerHasMark(entry.key)),
  ];
  return (
    <UI.SettingsContent data-page="installation-monitoring-chooser">
      <UI.PageHeader
        description={translate("installation.monitoring.chooser.line")}
        flush
        title={translate("installation.monitoring.add")}
        variant="list"
      />
      {props.state === "loading"
        ? (
          <LoadingArea page>
            <UI.Stack aria-busy="true" gap="compact">
              <UI.Skeleton shape="row" />
              <UI.Skeleton shape="row" />
            </UI.Stack>
          </LoadingArea>
        )
        : null}
      {props.state === "error"
        ? (
          <LoadFailed
            action={
              <UI.Button onClick={props.onRetry} type="button">
                {translate("installation.monitoring.retry")}
              </UI.Button>
            }
            title={translate("installation.monitoring.error")}
          />
        )
        : null}
      {props.state === "ready"
        ? (
          <UI.Panel padding="flush">
            <UI.Stack
              aria-label={translate("installation.monitoring.add")}
              gap="none"
              role="list"
            >
              {ordered.map((provider) => (
                <div
                  data-provider={provider.key}
                  key={provider.key}
                  role="listitem"
                >
                  <UI.SettingsIndexRow
                    description={provider.description}
                    href={`/installation/monitoring/new?provider=${
                      encodeURIComponent(provider.key)
                    }`}
                    icon={
                      <UI.ProviderMark
                        name={provider.name}
                        provider={provider.key}
                        size="header"
                      />
                    }
                    onClick={(event) => {
                      event.preventDefault();
                      props.onChoose(provider.key);
                    }}
                    title={provider.name}
                  />
                </div>
              ))}
            </UI.Stack>
          </UI.Panel>
        )
        : null}
      <UI.Text variant="muted">
        {translate("installation.monitoring.chooser.note")}
      </UI.Text>
      <UI.Inline gap="compact">
        <UI.Button onClick={props.onCancel} type="button" variant="quiet">
          {translate("installation.monitoring.form.cancel")}
        </UI.Button>
      </UI.Inline>
    </UI.SettingsContent>
  );
}
