import * as UI from "@bakery/ui";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  isDisconnected,
  SecurityAsyncBoundary,
  type SecurityAsyncKind,
} from "./security-async.tsx";

export type ConnectedClientRow = {
  readonly id: string;
  readonly clientName: string;
  readonly organizationName: string;
  /** The plain description of each scope, in grant order. */
  readonly scopes: readonly string[];
};

export type ConnectedClientsScreenProps = {
  readonly async: SecurityAsyncKind | null;
  readonly clients: readonly ConnectedClientRow[];
  /** A grant was just revoked, so the page opens with the notice. */
  readonly revoked: boolean;
  /** "Revoke access" on one row; opens the confirmation for that grant. */
  readonly onRevoke: (grantId: string) => void;
  readonly onRetry: () => void;
  readonly onReload: () => void;
  readonly onRefresh: () => void;
};

/**
 * `/settings/clients` presenter — V-0 `clients`: heading, the
 * optional "revoked" notice and one row per grant naming the client, its
 * organization and scopes, each with a Revoke access button that names both
 * for assistive technology. The `empty` async state is the "no clients"
 * notice.
 */
export function ConnectedClientsScreen(
  { async, clients, onRefresh, onReload, onRetry, onRevoke, revoked }:
    ConnectedClientsScreenProps,
) {
  const { translate } = useI18n();
  return (
    <UI.SettingsContent data-testid="connected-clients">
      <UI.PageHeader
        description={translate("auth.settings.clients.description")}
        flush
        title={translate("auth.settings.clients.title")}
        variant="list"
      />
      {revoked
        ? (
          <UI.InlineNotice tone="success">
            {translate("auth.settings.clients.revokedNotice")}
          </UI.InlineNotice>
        )
        : null}
      {async === "empty"
        ? (
          <UI.Panel>
            <UI.EmptyState
              data-testid="security-empty"
              description={translate("auth.settings.clients.emptyDescription")}
              layout="centered"
              title={translate("auth.settings.clients.emptyTitle")}
            />
          </UI.Panel>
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
          <UI.Panel padding="flush">
            <UI.Stack
              aria-label={translate("auth.settings.clients.title")}
              gap="none"
              role="list"
            >
              {clients.map((client) => (
                <div key={client.id} role="listitem">
                  <UI.SettingsIndexRow
                    actions={
                      <UI.Button
                        aria-label={translate(
                          "auth.settings.clients.revokeNamed",
                          {
                            client: client.clientName,
                            organization: client.organizationName,
                          },
                        )}
                        disabled={isDisconnected(async)}
                        onClick={() => onRevoke(client.id)}
                        variant="destructive-quiet"
                      >
                        {translate("auth.settings.clients.revoke")}
                      </UI.Button>
                    }
                    data-testid="clients-row"
                    description={client.organizationName}
                    icon={<UI.IconGlyph name="terminal" size="large" />}
                    meta={
                      <UI.Stack gap="tight">
                        {client.scopes.map((scope) => (
                          <UI.Text key={scope} variant="caption">
                            {scope}
                          </UI.Text>
                        ))}
                      </UI.Stack>
                    }
                    title={client.clientName}
                  />
                </div>
              ))}
            </UI.Stack>
          </UI.Panel>
        )}
      </SecurityAsyncBoundary>
    </UI.SettingsContent>
  );
}
