import { TerminalIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { SettingsRow, SettingsRowList } from "./settings-kit/settings-row.tsx";
import { SettingsEmpty } from "./settings-kit/settings-empty.tsx";
import {
  isDisconnected,
  SecurityAsyncBoundary,
  type SecurityAsyncKind,
} from "./security-async.tsx";

export type ConnectedClientRow = {
  readonly id: string;
  readonly clientName: string;
  readonly organizationName: string;
  readonly scopes: readonly string[];
};

export type ConnectedClientsScreenProps = {
  readonly async: SecurityAsyncKind | null;
  readonly clients: readonly ConnectedClientRow[];
  readonly revoked: boolean;
  readonly onRevoke: (grantId: string) => void;
  readonly onRetry: () => void;
  readonly onReload: () => void;
  readonly onRefresh: () => void;
};

export function ConnectedClientsScreen(
  { async, clients, onRefresh, onReload, onRetry, onRevoke, revoked }:
    ConnectedClientsScreenProps,
) {
  const { translate } = useI18n();
  return (
    <PageFrame data-testid="connected-clients" className="max-w-[760px]">
      <PageTitle
        subtitle={translate("auth.settings.clients.description")}
        title={translate("auth.settings.clients.title")}
      />
      {revoked
        ? (
          <Notice tone="success">
            {translate("auth.settings.clients.revokedNotice")}
          </Notice>
        )
        : null}
      {async === "empty"
        ? (
          <Panel>
            <SettingsEmpty
              data-testid="security-empty"
              description={translate("auth.settings.clients.emptyDescription")}
              title={translate("auth.settings.clients.emptyTitle")}
            />
          </Panel>
        )
        : null}
      <SecurityAsyncBoundary
        emptyDescription={translate("auth.settings.clients.emptyDescription")}
        emptyTitle={translate("auth.settings.clients.emptyTitle")}
        framed
        kind={async === "empty" ? null : async}
        onRefresh={onRefresh}
        onReload={onReload}
        onRetry={onRetry}
      >
        {clients.length === 0 ? null : (
          <Card className="gap-0 py-0" size="sm">
            <SettingsRowList label={translate("auth.settings.clients.title")}>
              {clients.map((client) => (
                <SettingsRow
                  key={client.id}
                  actions={
                    <Button
                      aria-label={translate(
                        "auth.settings.clients.revokeNamed",
                        {
                          client: client.clientName,
                          organization: client.organizationName,
                        },
                      )}
                      disabled={isDisconnected(async)}
                      onClick={() => onRevoke(client.id)}
                      variant="destructive"
                    >
                      {translate("auth.settings.clients.revoke")}
                    </Button>
                  }
                  data-testid="clients-row"
                  description={client.organizationName}
                  icon={<TerminalIcon />}
                  meta={
                    <span className="flex flex-col gap-0.5">
                      {client.scopes.map((scope) => (
                        <span key={scope}>{scope}</span>
                      ))}
                    </span>
                  }
                  title={client.clientName}
                />
              ))}
            </SettingsRowList>
          </Card>
        )}
      </SecurityAsyncBoundary>
    </PageFrame>
  );
}
