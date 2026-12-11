import * as UI from "@bakery/ui";
import { formatDate, formatNumber } from "@bakery/i18n";
import type { SandboxProvider } from "../api/client.ts";
import { RouterLink } from "../app/router-link.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";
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
  const header = (
    <UI.PageHeader
      actions={props.state === "ready" && props.providers.length > 0 &&
          props.canAdd
        ? (
          <UI.Button onClick={props.onAdd} type="button" variant="primary">
            {translate(`${S}add`)}
          </UI.Button>
        )
        : undefined}
      description={translate(`${S}description`)}
      flush
      ruled={false}
      title={translate(`${S}title`)}
      variant="list"
    />
  );

  if (props.state === "notFound") {
    return (
      <UI.EmptyState
        description={translate(`${S}notFound.body`)}
        inset="page"
        layout="centered"
        title={translate(`${S}notFound.title`)}
        variant="filtered"
      />
    );
  }
  if (props.state !== "ready") {
    return (
      <UI.SettingsContent
        data-page="installation-sandbox-providers"
        variant="wide"
      >
        {header}
        {props.state === "loading"
          ? (
            <UI.Panel>
              <LoadingArea page>
                <UI.Stack aria-busy="true" gap="compact">
                  <UI.Skeleton shape="row" />
                  <UI.Skeleton shape="row" />
                </UI.Stack>
              </LoadingArea>
            </UI.Panel>
          )
          : (
            <UI.Panel>
              <LoadFailed
                action={
                  <UI.Button onClick={props.onRetry} type="button">
                    {translate(`${S}retry`)}
                  </UI.Button>
                }
                title={translate(`${S}error`)}
              />
            </UI.Panel>
          )}
      </UI.SettingsContent>
    );
  }
  if (props.providers.length === 0) {
    return (
      <UI.SettingsContent
        data-page="installation-sandbox-providers"
        variant="wide"
      >
        {header}
        <UI.EmptyState
          action={props.canAdd
            ? (
              <UI.Button onClick={props.onAdd} type="button" variant="primary">
                {translate(`${S}add`)}
              </UI.Button>
            )
            : undefined}
          description={translate(
            props.canAdd ? `${S}empty.body` : `${S}empty.noneToAdd`,
          )}
          title={translate(`${S}empty.title`)}
        />
      </UI.SettingsContent>
    );
  }

  const columns: UI.DataTableColumn<SandboxProvider>[] = [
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
        return <UI.Badge tone={words.tone}>{translate(words.key)}</UI.Badge>;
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
  const actionColumn: UI.DataTableColumn<SandboxProvider> = {
    id: "action",
    header: (
      <UI.VisuallyHidden>{translate(`${S}column.action`)}</UI.VisuallyHidden>
    ),
    width: "104px",
    cell: (provider) => (
      <UI.Button
        onClick={() => props.onOpen(provider)}
        type="button"
        variant="secondary"
      >
        {translate(
          provider.status === "key_rejected" ? `${S}row.fix` : `${S}row.open`,
        )}
      </UI.Button>
    ),
  };

  return (
    <UI.SettingsContent
      data-page="installation-sandbox-providers"
      variant="wide"
    >
      {header}
      {phone
        ? (
          <UI.Panel padding="flush">
            <UI.Stack
              aria-label={translate(`${S}title`)}
              gap="none"
              role="list"
            >
              {props.providers.map((provider) => (
                <div
                  data-provider={provider.id}
                  key={provider.id}
                  role="listitem"
                >
                  <UI.StackedRow
                    status={columns[1].cell(provider)}
                    title={columns[0].cell(provider)}
                  >
                    {columns.slice(2).map((column) => (
                      <UI.Text key={column.id} variant="caption">
                        {column.header}: {column.cell(provider)}
                      </UI.Text>
                    ))}
                  </UI.StackedRow>
                </div>
              ))}
            </UI.Stack>
          </UI.Panel>
        )
        : (
          <UI.Panel padding="flush">
            <UI.DataTable
              caption={translate(`${S}title`)}
              captionHidden
              columns={[...columns, actionColumn]}
              getRowAttributes={(provider) => ({
                "data-provider": provider.id,
              })}
              getRowKey={(provider) => provider.id}
              inset="edge"
              rowSize="single"
              rows={[...props.providers]}
              variant="ruled"
            />
          </UI.Panel>
        )}
    </UI.SettingsContent>
  );
}
