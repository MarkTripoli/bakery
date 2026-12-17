import type { UseQueryResult } from "@tanstack/react-query";
import { Panel } from "@/components/page-layout";
import { RowItem, RowList } from "@/components/row-list";
import { LoadingRows, NothingHereState } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import { dayFirstDateLocale } from "./people-shared.ts";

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
  const when = new Intl.DateTimeFormat(dayFirstDateLocale(locale), {
    dateStyle: "medium",
    timeZone,
  });
  const authorized = (client: ConnectedClient) =>
    when.format(new Date(client.authorizedAt));
  const revoke = (client: ConnectedClient) => (
    <Button
      aria-label={`${
        translate("settings.orgAccess.client.revoke")
      } ${client.clientName}`}
      className="text-destructive pointer-coarse:h-11"
      disabled={busy}
      onClick={() => onRevoke(client)}
      size="sm"
      type="button"
      variant="ghost"
    >
      {translate("settings.orgAccess.client.revoke")}
    </Button>
  );
  const body = query.isPending
    ? (
      <LoadingArea>
        <div data-testid="org-access-clients-loading">
          <LoadingRows label={translate("settings.orgAccess.regionLoading")} />
        </div>
      </LoadingArea>
    )
    : query.isError
    ? (
      <NothingHereState
        size="panel"
        title={translate("settings.orgAccess.clients.error")}
      />
    )
    : rows.length === 0
    ? (
      <NothingHereState
        description={translate("settings.orgAccess.clients.emptyHelp")}
        size="panel"
        title={translate("settings.orgAccess.clients.none")}
      />
    )
    : phone
    ? (
      <RowList label={translate("settings.orgAccess.clients.title")}>
        {rows.map((client) => (
          <RowItem
            data-testid={`org-access-client-${client.id}`}
            key={client.id}
            title={client.clientName}
          >
            <p className="text-xs text-muted-foreground">
              {translate("settings.orgAccess.clients.authorized", {
                date: authorized(client),
              })}
            </p>
            <div className="flex flex-wrap gap-2">{revoke(client)}</div>
          </RowItem>
        ))}
      </RowList>
    )
    : (
      <Table>
        <TableCaption className="sr-only">
          {translate("settings.orgAccess.clients.title")}
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>
              {translate("settings.orgAccess.column.client")}
            </TableHead>
            <TableHead>
              {translate("settings.orgAccess.column.authorized")}
            </TableHead>
            <TableHead className="text-right">
              {translate("settings.orgAccess.column.actions")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((client) => (
            <TableRow
              data-testid={`org-access-client-${client.id}`}
              key={client.id}
            >
              <TableCell className="whitespace-normal">
                {client.clientName}
              </TableCell>
              <TableCell>{authorized(client)}</TableCell>
              <TableCell className="text-right">{revoke(client)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );
  return (
    <Panel
      data-testid="org-access-clients"
      title={translate("settings.orgAccess.clients.title")}
    >
      <p className="text-sm text-muted-foreground">
        {translate("settings.orgAccess.clients.lead")}
      </p>
      {body}
    </Panel>
  );
}
