import { useEffect, useRef, useState } from "react";
import { LoaderCircleIcon, XIcon } from "lucide-react";
import type { MessageKey } from "@bakery/i18n";
import { NoAccess } from "../../app/no-access.tsx";
import { InlineRouterLink } from "../../app/router-link.tsx";
import { Notice, PageFrame, PageTitle } from "@/components/page-layout";
import { LoadingRows, NothingHereState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea } from "../../shell/offline-read.tsx";
import { focusAfterPaint } from "../../app/focus.ts";
import type { IntegrationConnection } from "../../api/client.ts";
import type { Health } from "./model.ts";
import type { ConnectionOutcome } from "./outcomes.ts";
import type { ConnectStatus } from "./connect.ts";
import {
  hasSetupPages,
  hasTokenConnect,
  healthBadge,
  PROVIDER_IDENTITY,
  providerLook,
  providerOutcomeCopy,
  TokenAvailableRow,
  tokenRowLine,
  TokenReplaceButton,
  tokenStateOf,
} from "./providers/index.ts";
import { WEB_PROVIDERS } from "../../integrations/registry.ts";
import {
  ConnectionList,
  ConnectionListRow,
  type ConnectionStatus,
  connectionTitle,
} from "./ConnectionListRow.tsx";

const statusTone = (
  tone: "success" | "neutral" | "warning" | "danger",
): ConnectionStatus["tone"] =>
  tone === "success" ? "ok" : tone === "neutral" ? "off" : "warn";

const purposeKey = (provider: string): MessageKey | null =>
  hasSetupPages(provider)
    ? "settings.connections.home.purpose"
    : WEB_PROVIDERS.some((module) => module.manifest.slug === provider)
    ? `integrations.${provider}.purpose` as MessageKey
    : null;

export type IntegrationsHomeState = "loading" | "error" | "forbidden" | "ready";

export type ConnectionRow = {
  readonly id: string;
  readonly provider: string;
  readonly account: string;
  readonly health: Health;
  readonly lastCheckedAt: string | null;
  readonly connection?: IntegrationConnection;
};

export type IntegrationsHomeViewProps = {
  readonly state: IntegrationsHomeState;
  readonly canManage: boolean;
  readonly rows: readonly ConnectionRow[];
  readonly outcome: ConnectionOutcome | null;
  readonly outcomeProvider: string;
  readonly canOpenInstallation?: boolean;
  readonly removedName?: string | null;
  readonly onDismissRemoved?: () => void;
  readonly providerConnectStatus: ConnectStatus;
  readonly onConnectProvider: (slug: string) => void;
  readonly continuing: boolean;
  readonly connectStatus: ConnectStatus;
  readonly onConnect: () => void;
  readonly onReconnect: (id: string) => void;
  readonly onOpen: (id: string) => void;
  readonly onDismissOutcome: () => void;
  readonly onReload: () => void;
  readonly formatTime: (iso: string) => string;
};

const CONNECT_FAILURE: Readonly<Partial<Record<ConnectStatus, MessageKey>>> = {
  storageUnavailable: "settings.connections.connect.storageUnavailable",
  failed: "settings.connections.connect.failed",
};

export function IntegrationsHomeView(props: IntegrationsHomeViewProps) {
  const { translate } = useI18n();
  const { state, canManage, rows, outcome, connectStatus } = props;
  const busy = connectStatus === "starting" ||
    connectStatus === "redirecting" || props.continuing;
  const copy = providerOutcomeCopy(props.outcomeProvider, outcome);
  const ownOutcome = hasSetupPages(props.outcomeProvider);
  const providerBusy = props.providerConnectStatus === "starting" ||
    props.providerConnectStatus === "redirecting";
  const failure = CONNECT_FAILURE[connectStatus];
  const returned = useRef<HTMLDivElement>(null);
  const unregisteredBox = useRef<HTMLDivElement>(null);
  const [pressedSlug, setPressedSlug] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const unregistered = connectStatus === "unregistered"
    ? {
      message: "settings.connections.connect.unregistered" as MessageKey,
      link: "settings.connections.connect.unregisteredLink" as MessageKey,
      hash: undefined,
    }
    : props.providerConnectStatus === "unregistered" && pressedSlug !== null
    ? {
      message: `integrations.${pressedSlug}.unregistered` as MessageKey,
      link: `integrations.${pressedSlug}.unregisteredLink` as MessageKey,
      hash: pressedSlug,
    }
    : null;
  useEffect(() => {
    if (unregistered !== null) {
      focusAfterPaint(() => unregisteredBox.current);
    }
  }, [unregistered?.message, connectStatus, props.providerConnectStatus]);
  const announced = copy !== null || (props.removedName ?? null) !== null ||
    announcement !== null;
  useEffect(() => {
    if (announced) focusAfterPaint(() => returned.current);
  }, [announced]);
  const connectLabel = (
    label: "connect" | "home.connect" | "home.connectAnother",
  ) =>
    translate(
      busy
        ? "settings.connections.connecting"
        : label === "connect"
        ? "settings.connections.connect"
        : label === "home.connectAnother"
        ? "settings.connections.home.connectAnother"
        : "settings.connections.home.connect",
    );
  const connectButton = (
    label: "home.connect" | "home.connectAnother",
  ) => (
    <Button
      aria-busy={connectStatus === "starting" || undefined}
      className="pointer-coarse:h-11"
      disabled={busy}
      onClick={props.onConnect}
      type="button"
      variant="outline"
    >
      <BusyIcon busy={connectStatus === "starting"} />
      {connectLabel(label)}
    </Button>
  );

  return (
    <PageFrame data-testid="organization-integrations" wide>
      <PageTitle
        actions={state === "ready" && canManage && rows.length > 0
          ? connectButton("home.connectAnother")
          : undefined}
        subtitle={translate("settings.connections.description")}
        title={translate("settings.connections.title")}
      />
      {unregistered === null ? null : (
        <div
          data-testid="unregistered-focus"
          ref={unregisteredBox}
          tabIndex={-1}
        >
          <Notice data-testid="unregistered-notice" tone="warning">
            {translate(unregistered.message)}
            {props.canOpenInstallation === true
              ? (
                <>
                  {" "}
                  <InlineRouterLink
                    hash={unregistered.hash}
                    search={{
                      tab: unregistered.hash === undefined
                        ? undefined
                        : "providers",
                    }}
                    to="/settings/installation/integrations"
                  >
                    {translate(unregistered.link)}
                  </InlineRouterLink>
                </>
              )
              : null}
          </Notice>
        </div>
      )}
      {announced
        ? (
          <div data-testid="returned-notice" ref={returned} tabIndex={-1}>
            {(props.removedName ?? null) !== null
              ? (
                <Notice
                  action={props.onDismissRemoved === undefined
                    ? undefined
                    : <DismissButton onDismiss={props.onDismissRemoved} />}
                  tone="success"
                >
                  {translate("integrations.slack.disconnect.done", {
                    name: props.removedName ?? "",
                  })}
                </Notice>
              )
              : null}
            {announcement === null ? null : (
              <Notice
                action={
                  <DismissButton onDismiss={() => setAnnouncement(null)} />
                }
                data-testid="connection-announcement"
                tone="success"
              >
                {announcement}
              </Notice>
            )}
            {copy
              ? (
                <Notice
                  action={
                    <>
                      {copy.retry && canManage
                        ? (
                          <Button
                            className="pointer-coarse:h-11"
                            disabled={ownOutcome ? busy : providerBusy}
                            onClick={ownOutcome
                              ? props.onConnect
                              : () =>
                                props.onConnectProvider(props.outcomeProvider)}
                            type="button"
                            variant="outline"
                          >
                            {translate(
                              ownOutcome
                                ? "settings.connections.connectAgain"
                                : `integrations.${props.outcomeProvider}.connectAgain` as MessageKey,
                            )}
                          </Button>
                        )
                        : null}
                      <DismissButton onDismiss={props.onDismissOutcome} />
                    </>
                  }
                  data-outcome={outcome ?? undefined}
                  data-testid="github-connection-outcome"
                  tone={copy.tone}
                >
                  {translate(copy.body, {
                    account:
                      providerLook(props.outcomeProvider, translate).name,
                  })}
                </Notice>
              )
              : null}
          </div>
        )
        : null}
      {props.continuing
        ? (
          <Notice tone="information">
            {translate(
              outcome === "awaiting_installation"
                ? "settings.connections.continuing.installation"
                : "settings.connections.continuing.authorization",
            )}
          </Notice>
        )
        : connectStatus === "redirecting"
        ? (
          <Notice tone="information">
            {translate("settings.connections.redirecting")}
          </Notice>
        )
        : null}
      {failure ? <Notice tone="error">{translate(failure)}</Notice> : null}
      {state === "loading"
        ? (
          <LoadingArea page>
            <LoadingRows
              label={translate("settings.connections.loading")}
              rows={2}
            />
          </LoadingArea>
        )
        : state === "error"
        ? (
          <LoadFailed
            action={
              <Button
                className="pointer-coarse:h-11"
                onClick={props.onReload}
                type="button"
                variant="outline"
              >
                {translate("settings.connections.retry")}
              </Button>
            }
            description={translate("settings.connections.loadError")}
            title={translate("settings.connections.title")}
          />
        )
        : state === "forbidden"
        ? <NoAccess page={translate("settings.connections.title")} />
        : (
          <>
            {!canManage
              ? (
                <Notice tone="information">
                  {translate("settings.connections.readOnly")}
                </Notice>
              )
              : null}
            {rows.length > 0
              ? (
                <section className="flex flex-col gap-3">
                  <h2 className="m-0 text-base font-medium">
                    {translate("settings.connections.home.connected")}
                  </h2>
                  <ConnectionList
                    label={translate("settings.connections.home.connected")}
                    testId="connected-list"
                  >
                    {rows.map((row) => (
                      <ConnectedRow
                        busy={busy}
                        canManage={canManage}
                        formatTime={props.formatTime}
                        key={row.id}
                        onAnnounce={setAnnouncement}
                        onOpen={props.onOpen}
                        onReconnect={props.onReconnect}
                        row={row}
                      />
                    ))}
                  </ConnectionList>
                </section>
              )
              : (
                <NothingHereState
                  action={canManage
                    ? {
                      busy,
                      label: connectLabel("connect"),
                      onClick: props.onConnect,
                    }
                    : undefined}
                  description={translate("settings.connections.empty.body")}
                  size="panel"
                  title={translate("settings.connections.empty.title")}
                />
              )}
            <section className="flex flex-col gap-3">
              <h2 className="m-0 text-base font-medium">
                {translate("settings.connections.home.available")}
              </h2>
              <ConnectionList
                label={translate("settings.connections.home.available")}
                testId="available-list"
              >
                {rows.some((row) => row.provider === PROVIDER_IDENTITY.slug) ||
                    (rows.length === 0 && canManage)
                  ? null
                  : (
                    <ConnectionListRow
                      actions={canManage
                        ? connectButton("home.connect")
                        : undefined}
                      provider={PROVIDER_IDENTITY.slug}
                      providerName={translate(PROVIDER_IDENTITY.headingKey)}
                      purpose={translate("settings.connections.home.purpose")}
                      title={translate(PROVIDER_IDENTITY.headingKey)}
                    />
                  )}
                {WEB_PROVIDERS.filter((module) =>
                  !rows.some((row) =>
                    row.provider === module.manifest.slug &&
                    (!hasTokenConnect(row.provider) ||
                      row.health.kind !== "removed")
                  )
                ).map((module) =>
                  hasTokenConnect(module.manifest.slug)
                    ? (
                      <TokenAvailableRow
                        canManage={canManage}
                        key={module.manifest.slug}
                        onConnected={setAnnouncement}
                        providerId={module.manifest.providerUuid}
                      />
                    )
                    : module.connectAvailable === false
                    ? (
                      <ProviderNotYetConnectable
                        key={module.manifest.slug}
                        slug={module.manifest.slug}
                      />
                    )
                    : (
                      <ProviderConnectable
                        canManage={canManage}
                        key={module.manifest.slug}
                        onConnect={() => {
                          setPressedSlug(module.manifest.slug);
                          props.onConnectProvider(module.manifest.slug);
                        }}
                        slug={module.manifest.slug}
                        status={props.providerConnectStatus}
                      />
                    )
                )}
              </ConnectionList>
              {canManage && connectStatus !== "unregistered"
                ? (
                  <Notice tone="information">
                    {translate("settings.connections.home.connectNotice")}
                  </Notice>
                )
                : null}
            </section>
          </>
        )}
    </PageFrame>
  );
}

function BusyIcon({ busy }: { readonly busy: boolean }) {
  return busy
    ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
    : null;
}

function DismissButton({ onDismiss }: { readonly onDismiss: () => void }) {
  return (
    <Button
      aria-label="Dismiss alert"
      className="pointer-coarse:size-11"
      onClick={onDismiss}
      size="icon-sm"
      type="button"
      variant="ghost"
    >
      <XIcon aria-hidden="true" />
    </Button>
  );
}

function ConnectedRow(
  { row, canManage, busy, onOpen, onReconnect, onAnnounce, formatTime }: {
    readonly row: ConnectionRow;
    readonly canManage: boolean;
    readonly busy: boolean;
    readonly onOpen: (id: string) => void;
    readonly onReconnect: (id: string) => void;
    readonly onAnnounce: (message: string) => void;
    readonly formatTime: (iso: string) => string;
  },
) {
  const { translate } = useI18n();
  const { health } = row;
  const token = hasTokenConnect(row.provider) && row.connection !== undefined
    ? row.connection
    : null;
  const needsToken = token !== null && tokenStateOf(token) === "needsToken";
  const guided = hasSetupPages(row.provider);
  const look = providerLook(row.provider, translate);
  const label = translate(
    guided
      ? `settings.connections.action.${health.action}` as MessageKey
      : "settings.connections.action.manage",
  );
  const leaves = guided &&
    (health.action === "reconnect" || health.action === "connectAgain");
  const badge = healthBadge(row.provider, health);
  const status: ConnectionStatus = {
    label: translate(badge.key),
    tone: statusTone(badge.tone),
  };
  const purpose = purposeKey(row.provider);
  const title = guided
    ? translate("settings.connections.row.title", { account: row.account })
    : translate("settings.connections.other.title", {
      provider: look.name,
      account: row.account,
    });
  const checked = token !== null
    ? tokenRowLine(token, translate, formatTime)
    : guided
    ? rowLine(row, translate, formatTime)
    : otherRowLine(row, look.name, translate);
  const shared = {
    checked,
    provider: row.provider,
    providerName: look.name,
    purpose: purpose === null ? undefined : translate(purpose),
    status,
    testId: `connection-${row.id}`,
  };
  const fix = needsToken && canManage
    ? (
      <TokenReplaceButton
        connection={token}
        onReplaced={onAnnounce}
        variant="secondary"
      />
    )
    : canManage && leaves
    ? (
      <Button
        className="pointer-coarse:h-11"
        disabled={busy}
        onClick={() => onReconnect(row.id)}
        type="button"
        variant="outline"
      >
        {label}
      </Button>
    )
    : null;
  if (fix !== null) {
    return (
      <ConnectionListRow
        {...shared}
        actions={fix}
        title={
          <InlineRouterLink
            params={{ connectionId: row.id }}
            to="/settings/organization/integrations/$connectionId"
          >
            {connectionTitle(title)}
          </InlineRouterLink>
        }
      />
    );
  }
  return (
    <ConnectionListRow
      {...shared}
      href={`/settings/organization/integrations/${row.id}`}
      manage={canManage ? label : undefined}
      onOpen={() => onOpen(row.id)}
      title={connectionTitle(title)}
    />
  );
}

function otherRowLine(
  row: ConnectionRow,
  provider: string,
  translate: ReturnType<typeof useI18n>["translate"],
): string | undefined {
  switch (row.health.kind) {
    case "turnedOff":
      return translate("settings.connections.other.turnedOff", { provider });
    case "removed":
      return translate("settings.connections.other.removed", { provider });
    case "needsAttention":
    case "authRequired":
    case "limited":
      return translate("settings.connections.other.needsAttention", {
        provider,
      });
    case "finishSetup":
    case "working":
    case "notChecked":
      return undefined;
  }
}

function rowLine(
  row: ConnectionRow,
  translate: ReturnType<typeof useI18n>["translate"],
  formatTime: (iso: string) => string,
): string | undefined {
  switch (row.health.kind) {
    case "working":
      return row.lastCheckedAt === null
        ? undefined
        : translate("settings.connections.row.checked", {
          time: formatTime(row.lastCheckedAt),
        });
    case "finishSetup":
      return translate("settings.connections.row.finishSetup");
    case "turnedOff":
      return translate("settings.connections.row.turnedOff");
    case "needsAttention":
    case "authRequired":
    case "limited":
      return translate("settings.connections.row.needsAttention");
    case "removed":
      return translate("settings.connections.row.removed");
    case "notChecked":
      return undefined;
  }
}

function ProviderConnectable(
  { slug, canManage, status, onConnect }: {
    readonly slug: string;
    readonly canManage: boolean;
    readonly status: ConnectStatus;
    readonly onConnect: () => void;
  },
) {
  const { translate } = useI18n();
  const say = (suffix: string) =>
    translate(`integrations.${slug}.${suffix}` as MessageKey);
  const name = say("name");
  const busy = status === "starting" || status === "redirecting";
  return (
    <ConnectionListRow
      actions={canManage
        ? (
          <Button
            aria-busy={status === "starting" || undefined}
            aria-label={say("connect")}
            className="pointer-coarse:h-11"
            disabled={busy}
            onClick={onConnect}
            type="button"
            variant="outline"
          >
            <BusyIcon busy={status === "starting"} />
            {translate("settings.connections.home.connect")}
          </Button>
        )
        : undefined}
      below={status === "redirecting"
        ? <Notice tone="information">{say("redirecting")}</Notice>
        : status === "failed"
        ? <Notice tone="error">{say("failed")}</Notice>
        : null}
      provider={slug}
      providerName={name}
      purpose={say("purpose")}
      testId={`provider-row-${slug}`}
      title={name}
    />
  );
}

function ProviderNotYetConnectable({ slug }: { slug: string }) {
  const { translate } = useI18n();
  const name = translate(`integrations.${slug}.name` as MessageKey);
  return (
    <ConnectionListRow
      checked={translate(`integrations.${slug}.soon` as MessageKey)}
      provider={slug}
      providerName={name}
      purpose={translate(`integrations.${slug}.purpose` as MessageKey)}
      status={{
        label: translate("shell.navigation.comingSoon"),
        tone: "off",
      }}
      title={name}
    />
  );
}
