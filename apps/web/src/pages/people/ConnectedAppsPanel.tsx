import * as UI from "@bakery/ui";
import type { UseQueryResult } from "@tanstack/react-query";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";

type ConnectedClient = {
  readonly id: string;
  readonly clientName: string;
  readonly authorizedAt: string;
};

type ConnectedAppsPanelProps = {
  readonly query: Pick<UseQueryResult, "isPending" | "isError">;
  readonly rows: readonly ConnectedClient[];
  readonly phone: boolean;
  readonly busy: boolean;
  readonly onRevoke: (client: ConnectedClient) => void;
};

export function ConnectedAppsPanel(
  { query, rows, phone, busy, onRevoke }: ConnectedAppsPanelProps,
) {
  const { translate, locale, timeZone } = useI18n();
  const dateLocale = locale === "en" ? "en-GB" : locale;
  const when = new Intl.DateTimeFormat(dateLocale, {
    dateStyle: "medium",
    timeZone,
  });
  const authorized = (client: ConnectedClient) =>
    when.format(new Date(client.authorizedAt));
  const revoke = (client: ConnectedClient) => (
    <UI.Button
      aria-label={`${
        translate("settings.orgAccess.client.revoke")
      } ${client.clientName}`}
      disabled={busy}
      onClick={() => onRevoke(client)}
      type="button"
      variant="destructive-quiet"
    >
      {translate("settings.orgAccess.client.revoke")}
    </UI.Button>
  );
  const body = query.isPending
    ? (
      <LoadingArea>
        <UI.Stack
          aria-busy="true"
          aria-label={translate("settings.orgAccess.regionLoading")}
          data-testid="org-access-clients-loading"
          gap="standard"
          role="status"
        >
          <UI.Skeleton shape="row" />
          <UI.Skeleton shape="row" />
        </UI.Stack>
      </LoadingArea>
    )
    : query.isError
    ? (
      <UI.EmptyState
        layout="centered"
        title={translate("settings.orgAccess.clients.error")}
        variant="filtered"
      />
    )
    : rows.length === 0
    ? (
      <UI.EmptyState
        description={translate("settings.orgAccess.clients.emptyHelp")}
        layout="centered"
        title={translate("settings.orgAccess.clients.none")}
      />
    )
    : phone
    ? (
      <UI.Stack
        aria-label={translate("settings.orgAccess.clients.title")}
        gap="none"
        role="list"
      >
        {rows.map((client) => (
          <div
            data-testid={`org-access-client-${client.id}`}
            key={client.id}
            role="listitem"
          >
            <UI.StackedRow flush title={client.clientName}>
              <UI.Text variant="caption">
                {translate("settings.orgAccess.clients.authorized", {
                  date: authorized(client),
                })}
              </UI.Text>
              {revoke(client)}
            </UI.StackedRow>
          </div>
        ))}
      </UI.Stack>
    )
    : (
      <UI.DataTable<ConnectedClient>
        caption={translate("settings.orgAccess.clients.title")}
        captionHidden
        columns={[
          {
            id: "client",
            header: translate("settings.orgAccess.column.client"),
            cell: (client) => client.clientName,
          },
          {
            id: "authorized",
            header: translate("settings.orgAccess.column.authorized"),
            cell: authorized,
          },
          {
            id: "actions",
            header: translate("settings.orgAccess.column.actions"),
            align: "end",
            cell: revoke,
          },
        ]}
        getRowAttributes={(client) => ({
          "data-testid": `org-access-client-${client.id}`,
        })}
        getRowKey={(client) => client.id}
        rowSize="double"
        rows={[...rows]}
        state="ready"
        variant="ruled"
      />
    );
  return (
    <UI.Panel data-testid="org-access-clients">
      <UI.PanelHead title={translate("settings.orgAccess.clients.title")} />
      <UI.Text variant="muted">
        {translate("settings.orgAccess.clients.lead")}
      </UI.Text>
      {body}
    </UI.Panel>
  );
}
