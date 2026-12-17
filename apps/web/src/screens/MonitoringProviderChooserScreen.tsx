import { Button } from "@/components/ui/button";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";
import { Panel } from "@/components/page-layout";
import { ProviderMark } from "@/components/provider-mark";
import { SettingsRow } from "./settings-kit/settings-row.tsx";
import { SettingsContent, PageHeader } from "@/components/ui/page-header";
import { useI18n } from "../i18n/I18nProvider.tsx";
import type { ProviderInfo } from "./monitoring/monitoring-display.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

const MARKED_PROVIDERS: readonly string[] = [
  "github",
  "linear",
  "openai",
  "openrouter",
  "opentelemetry",
  "sentry",
];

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
  const providerHasMark = (provider: string) =>
    MARKED_PROVIDERS.includes(provider);
  const ordered = [
    ...props.providers.filter((entry) => providerHasMark(entry.key)),
    ...props.providers.filter((entry) => !providerHasMark(entry.key)),
  ];
  return (
    <SettingsContent data-page="installation-monitoring-chooser">
      <PageHeader
        description={translate("installation.monitoring.chooser.line")}
        flush
        title={translate("installation.monitoring.add")}
        variant="list"
      />
      {props.state === "loading"
        ? (
          <LoadingArea page>
            <SkeletonRows rows={2} />
          </LoadingArea>
        )
        : null}
      {props.state === "error"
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
      {props.state === "ready"
        ? (
          <Panel className="gap-0 py-0 *:data-[slot=card-content]:gap-0 *:data-[slot=card-content]:px-0">
            <div
              className="flex min-w-0 flex-col gap-0"
              aria-label={translate("installation.monitoring.add")}
              role="list"
            >
              {ordered.map((provider) => (
                <div
                  data-provider={provider.key}
                  key={provider.key}
                  role="listitem"
                >
                  <SettingsRow
                    description={provider.description}
                    href={`/installation/monitoring/new?provider=${
                      encodeURIComponent(provider.key)
                    }`}
                    icon={
                      <ProviderMark
                        name={provider.name}
                        provider={provider.key}
                        className="size-8"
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
            </div>
          </Panel>
        )
        : null}
      <p className="m-0 break-words text-sm text-muted-foreground">
        {translate("installation.monitoring.chooser.note")}
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch">
        <Button onClick={props.onCancel} type="button" variant="ghost">
          {translate("installation.monitoring.form.cancel")}
        </Button>
      </div>
    </SettingsContent>
  );
}
