import { useEffect, useId, useRef, useState } from "react";
import * as UI from "@bakery/ui";
import type { MessageKey } from "@bakery/i18n";
import { NoAccess } from "../../app/no-access.tsx";
import { RouterLink } from "../../app/router-link.tsx";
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
): UI.SettingsIndexRowTone =>
  tone === "success" ? "ok" : tone === "neutral" ? "off" : "warn";

const purposeKey = (provider: string): MessageKey | null =>
  hasSetupPages(provider)
    ? "settings.connections.home.purpose"
    : WEB_PROVIDERS.some((module) => module.manifest.slug === provider)
    ? `integrations.${provider}.purpose` as MessageKey
    : null;

export type IntegrationsHomeState = "loading" | "error" | "forbidden" | "ready";

/** One connected integration as the list shows it. */
export type ConnectionRow = {
  readonly id: string;
  readonly provider: string;
  /** The account the connection belongs to, such as an organization name. */
  readonly account: string;
  readonly health: Health;
  /** An ISO time, or `null` when it was never checked. */
  readonly lastCheckedAt: string | null;
  readonly connection?: IntegrationConnection;
};

export type IntegrationsHomeViewProps = {
  readonly state: IntegrationsHomeState;
  /** Administrators add and fix integrations; others only read. */
  readonly canManage: boolean;
  readonly rows: readonly ConnectionRow[];
  readonly outcome: ConnectionOutcome | null;
  readonly outcomeProvider: string;
  readonly canOpenInstallation?: boolean;
  readonly removedName?: string | null;
  readonly onDismissRemoved?: () => void;
  readonly providerConnectStatus: ConnectStatus;
  readonly onConnectProvider: (slug: string) => void;
  /** The page is on its way back to the provider for the attempt's next step. */
  readonly continuing: boolean;
  readonly connectStatus: ConnectStatus;
  readonly onConnect: () => void;
  readonly onReconnect: (id: string) => void;
  /** Opens the connection's own page. */
  readonly onOpen: (id: string) => void;
  readonly onDismissOutcome: () => void;
  readonly onReload: () => void;
  /** Formats an ISO time for a person. */
  readonly formatTime: (iso: string) => string;
};

const CONNECT_FAILURE: Readonly<Partial<Record<ConnectStatus, MessageKey>>> = {
  storageUnavailable: "settings.connections.connect.storageUnavailable",
  failed: "settings.connections.connect.failed",
};

/** The home of the organization's integrations: what is connected, what can be added. */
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
  const connectButton = (
    variant: "primary" | "secondary" | "outline",
    label: "connect" | "home.connect" | "home.connectAnother",
  ) => (
    <UI.Button
      disabled={busy}
      loading={connectStatus === "starting"}
      onClick={props.onConnect}
      type="button"
      variant={variant}
    >
      {translate(
        busy
          ? "settings.connections.connecting"
          : label === "connect"
          ? "settings.connections.connect"
          : label === "home.connectAnother"
          ? "settings.connections.home.connectAnother"
          : "settings.connections.home.connect",
      )}
    </UI.Button>
  );

  return (
    <UI.SettingsContent
      data-testid="organization-integrations"
      variant="wide"
    >
      <UI.PageHeader
        actions={state === "ready" && canManage && rows.length > 0
          ? connectButton("secondary", "home.connectAnother")
          : undefined}
        flush
        heroActions
        subtitle={translate("settings.connections.description")}
        title={translate("settings.connections.title")}
        variant="list"
      />
      {unregistered === null ? null : (
        <div
          data-testid="unregistered-focus"
          ref={unregisteredBox}
          tabIndex={-1}
        >
          <UI.InlineNotice
            data-testid="unregistered-notice"
            tone="warning"
          >
            {translate(unregistered.message)}
            {props.canOpenInstallation === true
              ? (
                <>
                  {" "}
                  <RouterLink
                    hash={unregistered.hash}
                    search={{
                      tab: unregistered.hash === undefined
                        ? undefined
                        : "providers",
                    }}
                    to="/settings/installation/integrations"
                  >
                    {translate(unregistered.link)}
                  </RouterLink>
                </>
              )
              : null}
          </UI.InlineNotice>
        </div>
      )}
      {announced
        ? (
          <div data-testid="returned-notice" ref={returned} tabIndex={-1}>
            {(props.removedName ?? null) !== null
              ? (
                <UI.AlertBanner
                  onDismiss={props.onDismissRemoved}
                  tone="success"
                >
                  {translate("integrations.slack.remove.done", {
                    name: props.removedName ?? "",
                  })}
                </UI.AlertBanner>
              )
              : null}
            {announcement === null ? null : (
              <UI.AlertBanner
                data-testid="connection-announcement"
                onDismiss={() => setAnnouncement(null)}
                tone="success"
              >
                {announcement}
              </UI.AlertBanner>
            )}
            {copy
              ? (
                <UI.AlertBanner
                  action={copy.retry && canManage
                    ? (
                      <UI.Button
                        disabled={ownOutcome ? busy : providerBusy}
                        onClick={ownOutcome
                          ? props.onConnect
                          : () =>
                            props.onConnectProvider(props.outcomeProvider)}
                        type="button"
                        variant="secondary"
                      >
                        {translate(
                          ownOutcome
                            ? "settings.connections.connectAgain"
                            : `integrations.${props.outcomeProvider}.connectAgain` as MessageKey,
                        )}
                      </UI.Button>
                    )
                    : undefined}
                  data-outcome={outcome ?? undefined}
                  data-testid="github-connection-outcome"
                  onDismiss={props.onDismissOutcome}
                  tone={copy.tone}
                >
                  {translate(copy.body, {
                    account:
                      providerLook(props.outcomeProvider, translate).name,
                  })}
                </UI.AlertBanner>
              )
              : null}
          </div>
        )
        : null}
      {props.continuing
        ? (
          <UI.AlertBanner tone="information">
            {translate(
              outcome === "awaiting_installation"
                ? "settings.connections.continuing.installation"
                : "settings.connections.continuing.authorization",
            )}
          </UI.AlertBanner>
        )
        : connectStatus === "redirecting"
        ? (
          <UI.AlertBanner tone="information">
            {translate("settings.connections.redirecting")}
          </UI.AlertBanner>
        )
        : null}
      {failure
        ? <UI.AlertBanner tone="error">{translate(failure)}</UI.AlertBanner>
        : null}
      {state === "loading"
        ? (
          <LoadingArea page>
            <UI.Stack
              aria-label={translate("settings.connections.loading")}
              gap="compact"
              role="status"
            >
              <UI.Skeleton shape="row" />
              <UI.Skeleton shape="row" />
            </UI.Stack>
          </LoadingArea>
        )
        : state === "error"
        ? (
          <LoadFailed
            action={
              <UI.Button
                onClick={props.onReload}
                type="button"
                variant="secondary"
              >
                {translate("settings.connections.retry")}
              </UI.Button>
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
                <UI.InlineNotice tone="information">
                  {translate("settings.connections.readOnly")}
                </UI.InlineNotice>
              )
              : null}
            {rows.length > 0
              ? (
                <UI.Stack gap="compact">
                  <UI.Heading level="section">
                    {translate("settings.connections.home.connected")}
                  </UI.Heading>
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
                </UI.Stack>
              )
              : (
                <UI.EmptyState
                  action={canManage
                    ? connectButton("primary", "connect")
                    : undefined}
                  description={translate("settings.connections.empty.body")}
                  title={translate("settings.connections.empty.title")}
                />
              )}
            <UI.Stack gap="compact">
              <UI.Heading level="section">
                {translate("settings.connections.home.available")}
              </UI.Heading>
              <ConnectionList
                label={translate("settings.connections.home.available")}
                testId="available-list"
              >
                {rows.some((row) => row.provider === PROVIDER_IDENTITY.slug)
                  ? null
                  : (
                    <ConnectionListRow
                      actions={canManage
                        ? connectButton("outline", "home.connect")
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
                        canManage={canManage}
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
                  <UI.InlineNotice tone="neutral">
                    {translate("settings.connections.home.connectNotice")}
                  </UI.InlineNotice>
                )
                : null}
            </UI.Stack>
          </>
        )}
    </UI.SettingsContent>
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
        variant="outline"
      />
    )
    : canManage && leaves
    ? (
      <UI.Button
        disabled={busy}
        onClick={() => onReconnect(row.id)}
        type="button"
        variant="outline"
      >
        {label}
      </UI.Button>
    )
    : null;
  if (fix !== null) {
    return (
      <ConnectionListRow
        {...shared}
        actions={fix}
        title={
          <RouterLink
            params={{ connectionId: row.id }}
            to="/settings/organization/integrations/$connectionId"
          >
            {connectionTitle(title)}
          </RouterLink>
        }
      />
    );
  }
  return (
    <ConnectionListRow
      {...shared}
      href={`/settings/organization/integrations/${row.id}`}
      manage={canManage || !leaves ? label : undefined}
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

/** The one line under a row: what is worth knowing for its state, or nothing. */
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
          <UI.Button
            aria-label={say("connect")}
            disabled={busy}
            loading={status === "starting"}
            onClick={onConnect}
            type="button"
            variant="outline"
          >
            {translate("settings.connections.home.connect")}
          </UI.Button>
        )
        : undefined}
      below={status === "redirecting"
        ? (
          <UI.InlineNotice tone="information">
            {say("redirecting")}
          </UI.InlineNotice>
        )
        : status === "failed"
        ? <UI.InlineNotice tone="error">{say("failed")}</UI.InlineNotice>
        : null}
      provider={slug}
      providerName={name}
      purpose={say("purpose")}
      testId={`provider-row-${slug}`}
      title={name}
    />
  );
}

/**
 * A provider this server deploys whose connect flow is not built yet.
 *
 * Shown rather than hidden, so nobody wonders where it is: a neutral status, one
 * line saying why, and Connect disabled and pointing at that line. It wins over
 * "Needs setup" because there is nothing for an administrator to do yet. It goes
 * when the provider's web module stops saying `connectAvailable: false`.
 */
function ProviderNotYetConnectable(
  { slug, canManage }: { slug: string; canManage: boolean },
) {
  const { translate } = useI18n();
  const reason = useId();
  const name = translate(`integrations.${slug}.name` as MessageKey);
  return (
    <ConnectionListRow
      actions={canManage
        ? (
          <UI.Button
            aria-describedby={reason}
            aria-label={translate(`integrations.${slug}.connect` as MessageKey)}
            disabled
            type="button"
            variant="outline"
          >
            {translate("settings.connections.home.connect")}
          </UI.Button>
        )
        : undefined}
      checked={
        <span id={reason}>
          {translate(`integrations.${slug}.soon` as MessageKey)}
        </span>
      }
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
