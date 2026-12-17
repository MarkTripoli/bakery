import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import type { ApiFailure, IntegrationConnection } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  integrationConnectionQueryOptions,
} from "../../api/query.ts";
import { failureStatus } from "../../app/async-state.ts";
import { useAccessRefusal } from "../../app/no-access.tsx";
import * as organizationSelection from "../../app/organization-selection.ts";
import { protectedQueryKey } from "../../app/query-scope.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../../app/restore-organization.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { SETTINGS_HOME } from "../../shell/breadcrumb-paths.ts";
import { ShellActiveNavigation, ShellSlot } from "../../shell/shell-slots.tsx";
import {
  ConnectionView,
  type ConnectionViewProps,
  type ConnectionViewState,
} from "./ConnectionView.tsx";
import {
  connectionPath,
  connectionTimeFormatter,
  INTEGRATIONS_PATH,
} from "./format.ts";
import {
  connectionHealth,
  type ConnectionStatus,
  permissionsOf,
  scopeNamesOf,
  setupSteps,
} from "./model.ts";
import type { ConnectionOutcome } from "./outcomes.ts";
import { useConnectionActions } from "./use-connection.ts";
import { SlackOwnLinkNotice } from "./providers/slack/SlackOwnLinkNotice.tsx";
import {
  type ConnectOptions,
  hasHealthCheck,
  hasSetupPages,
  hasTokenConnect,
  PROVIDER_IDENTITY,
  providerLook,
  TokenConnectionView,
  useOAuthConnect,
  useProviderConnect,
} from "./providers/index.ts";

/** One connection's own page. */
export function ConnectionPage(
  { connectionId, outcome, outcomeProvider, repositoriesAdded = null }: {
    readonly connectionId: string;
    readonly outcome: ConnectionOutcome | null;
    readonly outcomeProvider: string;
    readonly repositoriesAdded?: number | null;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  useRestoreOrganizationScope();
  const restoring = organizationSelection.hasRemembered();
  const organizationId = scope.organizationId ??
    (restoring ? organizationSelection.remembered() : null);
  const scoped = { ...scope, organizationId };
  const access = useQuery({
    ...effectiveAccessQueryOptions(api, scoped),
    retry: false,
  });
  const read = useQuery<IntegrationConnection, ApiFailure>({
    ...integrationConnectionQueryOptions(api, scoped, connectionId),
    retry: false,
  });
  const refuses = useAccessRefusal();
  const forbidden = (access.isError && refuses(access.error)) ||
    (read.isError && refuses(read.error)) ||
    (organizationId === null && !restoring);
  const state: ConnectionViewState = forbidden
    ? "forbidden"
    : read.isError
    ? failureStatus(read.error) === 404 ? "notFound" : "error"
    : !read.data
    ? "loading"
    : "ready";
  const canManage = access.data?.role === "admin";
  return (
    <>
      <ShellActiveNavigation id="settings" />
      {state === "ready" && read.data && organizationId !== null
        ? (
          <Loaded
            canManage={canManage}
            connection={read.data}
            organizationId={organizationId}
            outcome={outcome}
            outcomeProvider={outcomeProvider}
            repositoriesAdded={repositoriesAdded}
            scope={scoped}
          />
        )
        : (
          <Frame
            state={state}
            onReload={() => void read.refetch()}
          />
        )}
    </>
  );
}

function Crumbs({ title }: { readonly title: string }) {
  const { translate } = useI18n();
  return (
    <ShellSlot name="breadcrumbs">
      <Breadcrumb aria-label={translate("shell.navigation.breadcrumb")}>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <Link to={SETTINGS_HOME}>
                {translate("shell.states.settingsTitle")}
              </Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <Link to={INTEGRATIONS_PATH}>
                {translate("shell.navigation.organizationIntegrations")}
              </Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage aria-current="page">{title}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
    </ShellSlot>
  );
}

const NOTHING: Omit<
  ConnectionViewProps,
  "state" | "onReload" | "formatTime"
> = {
  canManage: false,
  account: "",
  provider: PROVIDER_IDENTITY.slug,
  granted: null,
  status: "enabled",
  health: connectionHealth({ status: "enabled", lastCheckedAt: null }),
  steps: null,
  permissions: [],
  createdAt: "",
  lastCheckedAt: null,
  outcome: null,
  outcomeProvider: "",
  continuing: false,
  connectStatus: "idle",
  checkStatus: "idle",
  checkFaulted: false,
  switchStatus: "idle",
  repositories: {
    state: "loading",
    items: [],
    hasMore: false,
    loadingMore: false,
    changed: false,
    saving: false,
    status: "idle",
    onToggle: () => {},
    onSave: () => {},
    onDiscard: () => {},
    onLoadMore: () => {},
    onRetry: () => {},
  },
  onFix: () => {},
  onReconnect: () => {},
  onCheck: () => {},
  onTurnOn: () => {},
  onTurnOff: () => {},
  onDismissOutcome: () => {},
};

/** The page before there is a connection to show: loading, missing, forbidden, failed. */
function Frame(
  { state, onReload }: {
    readonly state: ConnectionViewState;
    readonly onReload: () => void;
  },
) {
  const { translate } = useI18n();
  return (
    <>
      <Crumbs title={translate("settings.connections.page.heading")} />
      <ConnectionView
        {...NOTHING}
        formatTime={String}
        onReload={onReload}
        state={state}
      />
    </>
  );
}

function Loaded(
  {
    connection,
    canManage,
    organizationId,
    outcome,
    outcomeProvider,
    repositoriesAdded,
    scope,
  }: {
    readonly repositoriesAdded: number | null;
    readonly connection: IntegrationConnection;
    readonly canManage: boolean;
    readonly organizationId: string;
    readonly outcome: ConnectionOutcome | null;
    readonly outcomeProvider: string;
    readonly scope: ReturnType<typeof useProtectedScope>;
  },
) {
  const navigate = useNavigate();
  const { locale, timeZone, translate } = useI18n();
  const listKey = protectedQueryKey(scope, "integrationConnections.list", {});
  const guided = hasSetupPages(connection.provider);
  const ownFlow = useProviderConnect({
    organizationId,
    outcome: outcomeProvider === "slack" ? null : outcome,
  });
  const oauthFlow = useOAuthConnect({ organizationId, provider: "slack" });
  const connectFlow = guided ? ownFlow : {
    connect: (options?: ConnectOptions) =>
      oauthFlow.connectFor(connection.provider, options),
    connectStatus: oauthFlow.connectStatus,
    continuing: false,
  };
  const actions = useConnectionActions({
    connection,
    listKey,
    organizationId,
    scope,
    sessionGeneration: scope.sessionGeneration,
  });
  const status: ConnectionStatus = connection.status;
  const health = connectionHealth(connection, actions.checked?.health ?? null);
  const saved = actions.resources.filter((item) => item.selected).length;
  const reconnect = () =>
    void connectFlow.connect(
      status === "revoked" ? {} : {
        reconnectConnectionId: connection.id,
        returnPath: connectionPath(connection.id),
      },
    );
  const repositories = actions.repositories;
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const dismissOutcome = () =>
    void navigate({
      to: "/settings/organization/integrations/$connectionId",
      params: { connectionId: connection.id },
      search: {},
      replace: true,
    });
  if (hasTokenConnect(connection.provider)) {
    return (
      <>
        <Crumbs
          title={translate("settings.connections.other.title", {
            provider: providerLook(connection.provider, translate).name,
            account: connection.label,
          })}
        />
        <TokenConnectionView
          announcement={announcement}
          canManage={canManage}
          checkedHealthy={actions.checked?.health === "healthy"}
          checkStatus={actions.checkStatus}
          connection={connection}
          formatTime={connectionTimeFormatter(locale, timeZone)}
          onCheck={() => void actions.check()}
          onDismissAnnouncement={() => setAnnouncement(null)}
          onRemove={() =>
            void actions.remove().then((removed) => {
              if (!removed) return;
              void navigate({
                to: INTEGRATIONS_PATH,
                search: { removed: connection.id },
              });
            })}
          onReplaced={setAnnouncement}
          removeStatus={actions.removeStatus}
        />
      </>
    );
  }
  return (
    <>
      <Crumbs
        title={hasSetupPages(connection.provider)
          ? translate("settings.connections.row.title", {
            account: connection.label,
          })
          : translate("settings.connections.other.title", {
            provider: providerLook(connection.provider, translate).name,
            account: connection.label,
          })}
      />
      <ConnectionView
        account={connection.label}
        provider={connection.provider}
        granted={connection.grantedScopes}
        grantedScopeNames={scopeNamesOf(connection.grantedScopeNames)}
        canManage={canManage}
        checkFaulted={actions.checked?.faulted ?? false}
        checkStatus={actions.checkStatus}
        connectStatus={connectFlow.connectStatus}
        continuing={connectFlow.continuing}
        createdAt={connection.createdAt}
        formatTime={connectionTimeFormatter(locale, timeZone)}
        health={health}
        lastCheckedAt={connection.lastCheckedAt}
        onCheck={() => void actions.check()}
        onRemove={() =>
          void actions.remove().then((removed) => {
            if (!removed) return;
            void navigate({
              to: INTEGRATIONS_PATH,
              search: { removed: connection.id },
            });
          })}
        removeStatus={actions.removeStatus}
        ownLinkNotice={!guided && canManage &&
            (status === "enabled" || status === "degraded") &&
            hasHealthCheck(connection.provider)
          ? <SlackOwnLinkNotice />
          : null}
        onDismissOutcome={dismissOutcome}
        onFix={() => {
          if (health.action === "turnOn") void actions.setEnabled(true);
          else reconnect();
        }}
        onReconnect={reconnect}
        onReload={() => void repositories.refetch()}
        onTurnOff={() => {
          dismissOutcome();
          void actions.setEnabled(false);
        }}
        onTurnOn={() => void actions.setEnabled(true)}
        outcome={outcome}
        outcomeProvider={outcomeProvider}
        repositoriesAdded={repositoriesAdded}
        permissions={permissionsOf(connection.grantedScopes)}
        repositories={{
          state: repositories.isError
            ? "error"
            : repositories.data
            ? "ready"
            : "loading",
          items: actions.resources.map((item) => ({
            id: item.id,
            name: item.displayName,
            ticked: actions.ticked.has(item.id),
            available: item.available,
          })),
          hasMore: repositories.hasNextPage,
          loadingMore: repositories.isFetchingNextPage,
          changed: actions.changes.length > 0,
          saving: actions.selectionStatus === "saving",
          status: actions.selectionStatus,
          onToggle: actions.toggle,
          onSave: () => void actions.saveSelection(),
          onDiscard: actions.discard,
          onLoadMore: () => {
            actions.paging.ask();
            void repositories.fetchNextPage();
          },
          onRetry: () => {
            actions.paging.ask(repositories.data ? "more" : "first");
            void repositories.refetch();
          },
          ...(guided && canManage && status !== "revoked"
            ? { onAddOnProvider: reconnect }
            : {}),
        }}
        state="ready"
        status={status}
        steps={hasSetupPages(connection.provider)
          ? setupSteps(connection, actions.repositories.data ? saved : null)
          : null}
        switchStatus={actions.switchStatus}
      />
    </>
  );
}
