import { formatDate, formatNumber } from "@bakery/i18n";
import { PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { ToneBadge } from "@/components/tone-badge";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  type DataTableColumn,
  StackedRow,
} from "@/components/ui/data-table";
import type { SandboxProvider } from "../api/client.ts";
import { RouterLink } from "../app/router-link.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";
import { SettingsEmpty } from "./settings-kit/settings-empty.tsx";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";
import { SANDBOX_STATUS_WORDS } from "./sandbox/sandbox-display.ts";

const S = "installation.sandbox." as const;

export type InstallationSandboxProvidersScreenProps = {
  readonly state: "loading" | "error" | "notFound" | "ready";
  readonly providers: readonly SandboxProvider[];
  readonly canAdd: boolean;
  readonly onAdd: () => void;
  readonly onOpen: (provider: SandboxProvider) => void;
  readonly onRetry: () => void;
};

export function InstallationSandboxProvidersScreen(
  props: InstallationSandboxProvidersScreenProps,
) {
  const { translate, locale, timeZone } = useI18n();
  const phone = useShellViewport() === "phone";
  const addButton = (
    <Button onClick={props.onAdd} type="button">
      {translate(`${S}add`)}
    </Button>
  );
  const header = (
    <PageTitle
      actions={props.state === "ready" && props.providers.length > 0 &&
          props.canAdd
        ? addButton
        : undefined}
      subtitle={translate(`${S}description`)}
      title={translate(`${S}title`)}
    />
  );

  if (props.state === "notFound") {
    return (
      <SettingsEmpty
        description={translate(`${S}notFound.body`)}
        title={translate(`${S}notFound.title`)}
      />
    );
  }
  if (props.state !== "ready") {
    return (
      <PageFrame data-page="installation-sandbox-providers" wide>
        {header}
        {props.state === "loading"
          ? (
            <Panel>
              <LoadingArea page>
                <SkeletonRows rows={2} />
              </LoadingArea>
            </Panel>
          )
          : (
            <Panel>
              <LoadFailed
                action={
                  <Button onClick={props.onRetry} type="button">
                    {translate(`${S}retry`)}
                  </Button>
                }
                title={translate(`${S}error`)}
              />
            </Panel>
          )}
      </PageFrame>
    );
  }
  if (props.providers.length === 0) {
    return (
      <PageFrame data-page="installation-sandbox-providers" wide>
        {header}
        <SettingsEmpty
          action={props.canAdd ? addButton : undefined}
          className="border"
          description={translate(
            props.canAdd ? `${S}empty.body` : `${S}empty.noneToAdd`,
          )}
          title={translate(`${S}empty.title`)}
        />
      </PageFrame>
    );
  }

  const columns: DataTableColumn<SandboxProvider>[] = [
    {
      id: "provider",
      header: translate(`${S}column.provider`),
      cell: (provider) => (
        <RouterLink
          data-name="true"
          params={{ providerId: provider.id }}
          to="/installation/sandbox-providers/$providerId"
          variant="quiet"
        >
          {provider.providerName}
        </RouterLink>
      ),
    },
    {
      id: "status",
      header: translate(`${S}column.status`),
      width: "120px",
      cell: (provider) => {
        const words = SANDBOX_STATUS_WORDS[provider.status];
        return <ToneBadge tone={words.tone}>{translate(words.key)}</ToneBadge>;
      },
    },
    {
      id: "timeLimit",
      header: translate(`${S}column.timeLimit`),
      width: "100px",
      cell: (provider) =>
        translate(`${S}hours`, { count: provider.timeLimitHours }),
    },
    {
      id: "spendCap",
      header: translate(`${S}column.spendCap`),
      width: "100px",
      cell: (provider) =>
        formatNumber(provider.spendCapUsdCents / 100, locale, {
          style: "currency",
          currency: "USD",
        }),
    },
    {
      id: "lastUsed",
      header: translate(`${S}column.lastUsed`),
      width: "170px",
      cell: (provider) =>
        provider.lastUsedAt === null
          ? translate(`${S}neverUsed`)
          : formatDate(new Date(provider.lastUsedAt), locale, {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone,
          }),
    },
  ];
  const actionColumn: DataTableColumn<SandboxProvider> = {
    id: "action",
    header: <span className="sr-only">{translate(`${S}column.action`)}</span>,
    width: "104px",
    cell: (provider) => (
      <Button
        onClick={() => props.onOpen(provider)}
        type="button"
        variant="outline"
      >
        {translate(
          provider.status === "key_rejected" ? `${S}row.fix` : `${S}row.open`,
        )}
      </Button>
    ),
  };

  return (
    <PageFrame data-page="installation-sandbox-providers" wide>
      {header}
      <Panel className="py-0">
        {phone
          ? (
            <div
              aria-label={translate(`${S}title`)}
              className="flex flex-col"
              role="list"
            >
              {props.providers.map((provider) => (
                <div
                  data-provider={provider.id}
                  key={provider.id}
                  role="listitem"
                >
                  <StackedRow
                    flush
                    status={columns[1].cell(provider)}
                    title={columns[0].cell(provider)}
                  >
                    {columns.slice(2).map((column) => (
                      <span
                        className="text-xs text-muted-foreground"
                        key={column.id}
                      >
                        {column.header}: {column.cell(provider)}
                      </span>
                    ))}
                  </StackedRow>
                </div>
              ))}
            </div>
          )
          : (
            <DataTable
              caption={translate(`${S}title`)}
              captionHidden
              columns={[...columns, actionColumn]}
              getRowAttributes={(provider) => ({
                "data-provider": provider.id,
              })}
              getRowKey={(provider) => provider.id}
              rowSize="single"
              rows={[...props.providers]}
              variant="ruled"
            />
          )}
      </Panel>
    </PageFrame>
  );
}
