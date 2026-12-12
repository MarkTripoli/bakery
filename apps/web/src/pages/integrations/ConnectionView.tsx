import { type ReactNode, useState } from "react";
import * as UI from "@bakery/ui";
import type { MessageKey } from "@bakery/i18n";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { NoAccess } from "../../app/no-access.tsx";
import { LoadingRows } from "../../shell/loading-rows.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import {
  BackToConnections,
  BackToConnectionsButton,
  ConnectionHeaderLine,
  ConnectionPanel,
} from "./ConnectionPanels.tsx";
import {
  type ConnectionStatus,
  filterRepositories,
  type Health,
  type HealthKind,
  type Permission,
  SEARCH_AFTER,
  type SetupStep,
} from "./model.ts";
import type { ConnectionOutcome } from "./outcomes.ts";
import type {
  CheckStatus,
  SelectionStatus,
  SwitchStatus,
} from "./use-connection.ts";
import type { ConnectStatus } from "./connect.ts";
import { SlackAbilities } from "./providers/slack/SlackAbilities.tsx";
import {
  canRemove,
  hasHealthCheck,
  hasSetupPages,
  healthBadge,
  permissionSentences,
  providerBanner,
  providerFix,
  providerLook,
  providerOutcomeCopy,
} from "./providers/index.ts";

export type ConnectionViewState =
  | "loading"
  | "notFound"
  | "error"
  | "forbidden"
  | "ready";

/** One repository in the list, with what is ticked now. */
export type RepositoryItem = {
  readonly id: string;
  readonly name: string;
  readonly ticked: boolean;
  readonly available: boolean;
};

export type RepositoriesProps = {
  readonly state: "loading" | "error" | "ready";
  readonly items: readonly RepositoryItem[];
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly changed: boolean;
  readonly saving: boolean;
  readonly status: SelectionStatus;
  readonly onToggle: (id: string) => void;
  readonly onSave: () => void;
  readonly onDiscard: () => void;
  readonly onLoadMore: () => void;
  readonly onRetry: () => void;
  readonly onAddOnProvider?: () => void;
};

export type ConnectionViewProps = {
  readonly state: ConnectionViewState;
  readonly canManage: boolean;
  readonly provider: string;
  readonly granted: unknown;
  readonly grantedScopeNames?: readonly string[] | null;
  readonly account: string;
  readonly status: ConnectionStatus;
  readonly health: Health;
  readonly steps: readonly SetupStep[] | null;
  readonly permissions: readonly Permission[];
  readonly createdAt: string;
  readonly lastCheckedAt: string | null;
  readonly formatTime: (iso: string) => string;
  readonly outcome: ConnectionOutcome | null;
  readonly outcomeProvider: string;
  readonly repositoriesAdded?: number | null;
  readonly continuing: boolean;
  readonly connectStatus: ConnectStatus;
  readonly checkStatus: CheckStatus;
  /** The last check could not reach the provider, so the earlier health stands. */
  readonly checkFaulted: boolean;
  readonly switchStatus: SwitchStatus;
  readonly repositories: RepositoriesProps;
  /** Runs the one fix the health names: reconnect, turn on, connect again. */
  readonly onFix: () => void;
  readonly onReconnect: () => void;
  readonly onCheck: () => void;
  readonly onTurnOn: () => void;
  readonly onTurnOff: () => void;
  readonly onDismissOutcome: () => void;
  readonly onReload: () => void;
  readonly onRemove?: () => void;
  readonly removeStatus?: "idle" | "removing" | "failed";
  readonly ownLinkNotice?: ReactNode;
};

/** The shared step mark for each setup status: the open step shows "in progress". */
const STEP_MARK = {
  done: "done",
  current: "running",
  upcoming: "upcoming",
} as const;

const BANNER_TONE: Readonly<
  Record<HealthKind, "information" | "warning" | "error" | null>
> = {
  working: null,
  notChecked: null,
  finishSetup: "information",
  needsAttention: "warning",
  authRequired: "error",
  limited: "warning",
  turnedOff: "information",
  removed: "error",
};

const CHECK_NOTICE: Readonly<Partial<Record<CheckStatus, MessageKey>>> = {
  pending: "settings.connections.check.pending",
  rateLimited: "settings.connections.check.rateLimited",
  timeout: "settings.connections.check.timeout",
  failed: "settings.connections.check.failed",
};

const SWITCH_NOTICE: Readonly<Partial<Record<SwitchStatus, MessageKey>>> = {
  noSelection: "settings.connections.enable.noSelection",
  stale: "settings.connections.enable.stale",
  failed: "settings.connections.switch.failed",
};

const SELECTION_NOTICE: Readonly<Partial<Record<SelectionStatus, MessageKey>>> =
  {
    stale: "settings.connections.repositories.stale",
    keepOne: "settings.connections.repositories.keepOne",
    failed: "settings.connections.repositories.failed",
  };

const PERMISSION_COPY: Readonly<Record<string, MessageKey>> = {
  "metadata:read": "settings.connections.permission.metadataRead",
  "contents:write": "settings.connections.permission.contentsWrite",
  "issues:write": "settings.connections.permission.issuesWrite",
  "pull_requests:write": "settings.connections.permission.pullRequestsWrite",
  "checks:write": "settings.connections.permission.checksWrite",
};

/** One connection: its health and fix, setup, repositories, access, details. */
export function ConnectionView(props: ConnectionViewProps) {
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const { state } = props;
  const guided = hasSetupPages(props.provider);
  const title = connectionTitle(props, translate);
  const ready = state === "ready";
  const checkNow = ready && hasHealthCheck(props.provider) &&
      props.canManage && props.status !== "pending" &&
      props.status !== "disabled" &&
      props.status !== "revoked" && !checkNoticeShown(props)
    ? (
      <UI.Button
        disabled={props.checkStatus === "checking"}
        loading={props.checkStatus === "checking"}
        onClick={props.onCheck}
        type="button"
        variant="secondary"
      >
        {translate("settings.connections.action.checkNow")}
      </UI.Button>
    )
    : undefined;
  const purpose = guided
    ? translate("settings.connections.page.purpose")
    : hasHealthCheck(props.provider)
    ? translate("integrations.slack.page.purpose")
    : undefined;
  const badge = healthBadge(props.provider, props.health);
  return (
    <UI.SettingsContent
      back={phone ? <BackToConnections /> : undefined}
      data-testid="connection-page"
    >
      <UI.PageHeader
        actions={checkNow}
        flush
        heroActions
        subtitle={ready
          ? (
            <ConnectionHeaderLine
              badge={
                <UI.Badge tone={badge.tone}>{translate(badge.key)}</UI.Badge>
              }
            >
              {purpose}
            </ConnectionHeaderLine>
          )
          : state === "loading"
          ? <UI.Skeleton shape="text" />
          : undefined}
        title={ready ? title : translate("settings.connections.page.heading")}
        variant="list"
      />
      {ready && !props.canManage
        ? (
          <UI.AlertBanner
            data-testid="connection-read-only"
            tone="information"
          >
            {translate("settings.connections.readOnly")}
          </UI.AlertBanner>
        )
        : null}
      {state === "loading"
        ? (
          <LoadingArea page>
            <UI.Panel>
              <LoadingRows
                label={translate("settings.connections.loading")}
                rows={3}
              />
            </UI.Panel>
          </LoadingArea>
        )
        : state === "forbidden"
        ? (
          <UI.Panel>
            <NoAccess page={translate("settings.connections.title")} />
          </UI.Panel>
        )
        : state === "notFound"
        ? (
          <UI.Panel data-testid="connection-not-found">
            <UI.EmptyState
              action={<BackToConnectionsButton />}
              description={translate("settings.connections.page.notFound.body")}
              layout="centered"
              title={translate("settings.connections.page.notFound.title")}
              titleStyle="heading"
            />
          </UI.Panel>
        )
        : state === "error"
        ? (
          <UI.AlertBanner
            action={
              <UI.Button
                onClick={props.onReload}
                type="button"
                variant="secondary"
              >
                {translate("settings.connections.retry")}
              </UI.Button>
            }
            data-testid="connection-load-error"
            tone="error"
          >
            {translate("settings.connections.loadError")}
          </UI.AlertBanner>
        )
        : guided
        ? <ReadyContent {...props} />
        : <OtherProviderContent {...props} />}
    </UI.SettingsContent>
  );
}

function checkNoticeShown(
  props: Pick<ConnectionViewProps, "provider" | "checkStatus" | "checkFaulted">,
): boolean {
  const noticed = CHECK_NOTICE[props.checkStatus] !== undefined;
  if (hasSetupPages(props.provider)) return noticed;
  return hasHealthCheck(props.provider) &&
    (props.checkFaulted && props.checkStatus === "idle" || noticed);
}

function connectionTitle(
  props: Pick<ConnectionViewProps, "provider" | "account">,
  translate: ReturnType<typeof useI18n>["translate"],
): string {
  return hasSetupPages(props.provider)
    ? translate("settings.connections.row.title", { account: props.account })
    : translate("settings.connections.other.title", {
      provider: providerLook(props.provider, translate).name,
      account: props.account,
    });
}

const OTHER_BANNER: Readonly<Partial<Record<HealthKind, MessageKey>>> = {
  needsAttention: "settings.connections.other.needsAttentionNext",
  authRequired: "settings.connections.other.needsAttentionNext",
  limited: "settings.connections.other.needsAttentionNext",
  turnedOff: "settings.connections.banner.turnedOff",
  removed: "settings.connections.other.removedNext",
};

function OtherProviderContent(props: ConnectionViewProps) {
  const { translate } = useI18n();
  const provider = providerLook(props.provider, translate).name;
  const banner = OTHER_BANNER[props.health.kind];
  const tone = BANNER_TONE[props.health.kind];
  const switchNotice = SWITCH_NOTICE[props.switchStatus];
  const sentences = permissionSentences(props.provider, props.granted);
  const fix = providerFix(props.provider, props.health.kind);
  const connecting = props.connectStatus === "starting" ||
    props.connectStatus === "redirecting";
  const checkable = hasHealthCheck(props.provider);
  const unanswered = checkNoticeShown(props);
  const bannerKey = fix?.body ??
    providerBanner(props.provider, props.health.kind) ?? banner;
  return (
    <>
      <OutcomeBanner {...props} />
      {props.connectStatus === "redirecting" ||
          props.connectStatus === "failed" ||
          props.connectStatus === "unregistered"
        ? (
          <UI.AlertBanner
            tone={props.connectStatus === "redirecting"
              ? "information"
              : "error"}
          >
            {translate(
              `integrations.${props.provider}.${props.connectStatus}` as MessageKey,
            )}
          </UI.AlertBanner>
        )
        : null}
      {banner !== undefined && tone !== null
        ? (
          <UI.AlertBanner
            action={fix !== null && props.canManage
              ? (
                <UI.Button
                  disabled={connecting}
                  loading={connecting}
                  onClick={props.onFix}
                  type="button"
                  variant="primary"
                >
                  {translate(`settings.connections.action.${fix.action}`)}
                </UI.Button>
              )
              : props.health.action === "turnOn" && props.canManage
              ? (
                <UI.Button
                  disabled={props.switchStatus === "saving"}
                  loading={props.switchStatus === "saving"}
                  onClick={props.onTurnOn}
                  type="button"
                  variant="primary"
                >
                  {translate("settings.connections.action.turnOn")}
                </UI.Button>
              )
              : undefined}
            data-testid="connection-problem"
            tone={tone}
          >
            {translate(bannerKey ?? banner, { provider })}
          </UI.AlertBanner>
        )
        : null}
      {unanswered
        ? (
          <UI.AlertBanner
            action={
              <UI.Button
                onClick={props.onCheck}
                type="button"
                variant="secondary"
              >
                {translate("settings.connections.action.checkNow")}
              </UI.Button>
            }
            tone="warning"
          >
            {translate("integrations.slack.check.noAnswer")}
          </UI.AlertBanner>
        )
        : null}
      {props.ownLinkNotice}
      {switchNotice
        ? (
          <UI.AlertBanner tone="error">
            {props.switchStatus === "noSelection"
              ? translate("settings.connections.other.noResource", { provider })
              : translate(switchNotice)}
          </UI.AlertBanner>
        )
        : null}
      <ConnectionPanel
        help={{
          label: translate("settings.connections.can.helpLabel"),
          text: translate("settings.connections.can.help"),
        }}
        testId="permissions"
        title={translate("settings.connections.other.can", { provider })}
      >
        {checkable
          ? (
            <SlackAbilities
              reason={fix !== null || props.health.kind === "turnedOff"
                ? null
                : {
                  canReconnect: props.canManage,
                  connecting,
                  onReconnect: props.onReconnect,
                }}
              scopeNames={props.grantedScopeNames ?? null}
            />
          )
          : sentences.length === 0
          ? (
            <UI.Text variant="muted">
              {translate("settings.connections.other.noPermissions", {
                provider,
              })}
            </UI.Text>
          )
          : (
            <UI.Stack gap="tight">
              {sentences.map((sentence) => (
                <UI.Text key={JSON.stringify(sentence)}>
                  {translate(
                    sentence.key as MessageKey,
                    sentence.arguments,
                  )}
                </UI.Text>
              ))}
            </UI.Stack>
          )}
      </ConnectionPanel>
      <DetailsSection {...props} />
    </>
  );
}

function OutcomeBanner(props: ConnectionViewProps) {
  const { translate } = useI18n();
  const added = props.outcome === "refreshed"
    ? props.repositoriesAdded ?? null
    : null;
  const copy = added === null
    ? providerOutcomeCopy(props.outcomeProvider, props.outcome)
    : added > 0
    ? {
      tone: "success" as const,
      body: "settings.connections.outcome.repositoriesAdded" as const,
    }
    : {
      tone: "information" as const,
      body: "settings.connections.outcome.repositoriesNone" as const,
    };
  if (copy === null) return null;
  const values = { account: props.account, count: added ?? 0 };
  return (
    <UI.AlertBanner
      data-outcome={props.outcome ?? undefined}
      data-testid="github-connection-outcome"
      onDismiss={props.onDismissOutcome}
      tone={copy.tone}
    >
      {translate(copy.body, values)}
    </UI.AlertBanner>
  );
}

function ReadyContent(props: ConnectionViewProps) {
  const { translate } = useI18n();
  const { health, canManage } = props;
  const connecting = props.connectStatus === "starting" ||
    props.connectStatus === "redirecting" || props.continuing;
  const bannerTone = BANNER_TONE[health.kind];
  const bannerKey = health.kind === "finishSetup" &&
      props.steps?.[1]?.status === "done"
    ? "finishSetupTurnOn"
    : health.kind;
  const fixLabel = health.action === "reconnect" ||
      health.action === "turnOn" || health.action === "connectAgain"
    ? translate(`settings.connections.action.${health.action}` as MessageKey)
    : null;
  const fixing = health.action === "turnOn"
    ? props.switchStatus === "saving"
    : connecting;
  const checkNotice = checkNoticeShown(props)
    ? CHECK_NOTICE[props.checkStatus]
    : undefined;
  const switchNotice = SWITCH_NOTICE[props.switchStatus];
  return (
    <>
      <OutcomeBanner {...props} />
      {props.continuing
        ? (
          <UI.AlertBanner tone="information">
            {translate(
              props.outcome === "awaiting_installation"
                ? "settings.connections.continuing.installation"
                : "settings.connections.continuing.authorization",
            )}
          </UI.AlertBanner>
        )
        : null}
      {props.connectStatus === "unregistered"
        ? (
          <UI.AlertBanner tone="warning">
            {translate("settings.connections.connect.unregistered")}
          </UI.AlertBanner>
        )
        : props.connectStatus === "storageUnavailable" ||
            props.connectStatus === "failed"
        ? (
          <UI.AlertBanner tone="error">
            {translate(
              props.connectStatus === "failed"
                ? "settings.connections.connect.failed"
                : "settings.connections.connect.storageUnavailable",
            )}
          </UI.AlertBanner>
        )
        : null}
      {bannerTone !== null
        ? (
          <UI.AlertBanner
            action={fixLabel !== null && canManage
              ? (
                <UI.Button
                  disabled={fixing}
                  loading={fixing}
                  onClick={props.onFix}
                  type="button"
                  variant="primary"
                >
                  {fixLabel}
                </UI.Button>
              )
              : undefined}
            data-testid="connection-problem"
            tone={bannerTone}
          >
            {translate(
              `settings.connections.banner.${bannerKey}` as MessageKey,
            )}
            {health.action === "reconnect"
              ? (
                <UI.Text variant="hint">
                  {translate("settings.connections.reconnect.help")}
                </UI.Text>
              )
              : null}
          </UI.AlertBanner>
        )
        : null}
      {checkNotice
        ? (
          <UI.AlertBanner
            action={
              <UI.Button
                onClick={props.onCheck}
                type="button"
                variant="secondary"
              >
                {translate("settings.connections.action.checkNow")}
              </UI.Button>
            }
            tone="warning"
          >
            {translate(checkNotice)}
          </UI.AlertBanner>
        )
        : null}
      {props.checkFaulted && props.checkStatus === "idle"
        ? (
          <UI.AlertBanner tone="warning">
            {translate("settings.connections.check.faulted")}
          </UI.AlertBanner>
        )
        : null}
      {switchNotice
        ? (
          <UI.AlertBanner tone="error">
            {translate(switchNotice)}
          </UI.AlertBanner>
        )
        : null}
      {props.steps ? <Steps {...props} steps={props.steps} /> : null}
      <RepositoriesSection
        canManage={canManage}
        removed={props.status === "revoked"}
        repositories={props.repositories}
      />
      <PermissionsSection permissions={props.permissions} />
      <DetailsSection {...props} />
    </>
  );
}

function Steps(props: ConnectionViewProps & { steps: readonly SetupStep[] }) {
  const { translate } = useI18n();
  const label = (status: SetupStep["status"]) =>
    translate(`settings.connections.step.status.${status}` as MessageKey);
  // Step three always holds the button; it is off until a repository is chosen.
  const turnOnAction = (step: SetupStep): ReactNode =>
    step.id === "turnOn" && props.canManage
      ? (
        <UI.Button
          disabled={step.status !== "current" ||
            props.switchStatus === "saving"}
          loading={props.switchStatus === "saving"}
          onClick={props.onTurnOn}
          type="button"
          variant={step.status === "current" ? "primary" : "secondary"}
        >
          {translate("settings.connections.action.turnOn")}
        </UI.Button>
      )
      : undefined;
  return (
    <ConnectionPanel
      testId="connection-steps"
      title={translate("settings.connections.step.panelTitle")}
    >
      <UI.StepList label={translate("settings.connections.step.label")}>
        {props.steps.map((step) => (
          <UI.StepItem
            action={turnOnAction(step)}
            key={step.id}
            status={STEP_MARK[step.status]}
            statusLabel={label(step.status)}
            summary={step.id === "turnOn" && step.status === "upcoming"
              ? translate("settings.connections.step.turnOn.blocked")
              : translate(
                `settings.connections.step.${step.id}.${
                  step.status === "done" ? "done" : "help"
                }` as MessageKey,
              )}
            title={translate(
              `settings.connections.step.${step.id}.title` as MessageKey,
            )}
          />
        ))}
      </UI.StepList>
    </ConnectionPanel>
  );
}

function RepositoriesSection(
  { repositories, canManage, removed }: {
    readonly repositories: RepositoriesProps;
    readonly canManage: boolean;
    readonly removed: boolean;
  },
) {
  const { translate } = useI18n();
  const [search, setSearch] = useState("");
  const items = repositories.items;
  const searchable = items.length > SEARCH_AFTER;
  const shown = searchable ? filterRepositories(items, search) : items;
  const notice = SELECTION_NOTICE[repositories.status];
  const nothingToChoose = repositories.state === "ready" && items.length === 0;
  const addOnProvider = canManage && !removed && repositories.onAddOnProvider
    ? (
      <UI.Stack gap="tight">
        <div>
          <UI.Button
            data-testid="add-repositories-on-provider"
            onClick={repositories.onAddOnProvider}
            type="button"
            variant="secondary"
          >
            {translate("settings.connections.repositories.addOnProvider")}
          </UI.Button>
        </div>
        <UI.Text variant="muted">
          {translate("settings.connections.repositories.addOnProviderHint")}
        </UI.Text>
      </UI.Stack>
    )
    : null;
  return (
    <UI.Panel data-testid="repositories">
      <UI.PanelHead
        data-paged-heading="repositories"
        headingProps={{ tabIndex: -1 }}
        title={nothingToChoose || repositories.state !== "ready"
          ? translate("settings.connections.repositories.headingPlain")
          : translate("settings.connections.repositories.heading", {
            count: items.filter((item) => item.ticked).length,
          })}
      />
      <UI.Text variant="muted">
        {translate("settings.connections.repositories.intro")}
      </UI.Text>
      {removed
        ? (
          <UI.Text variant="hint">
            {translate("settings.connections.repositories.removed")}
          </UI.Text>
        )
        : null}
      {repositories.state === "loading"
        ? (
          <LoadingArea>
            <LoadingRows
              label={translate("settings.connections.repositories.loading")}
              rows={3}
            />
          </LoadingArea>
        )
        : repositories.state === "error"
        ? (
          <UI.InlineNotice
            action={
              <UI.Button
                data-paged-retry="repositories"
                onClick={repositories.onRetry}
                type="button"
                variant="secondary"
              >
                {translate("settings.connections.retry")}
              </UI.Button>
            }
            tone="error"
          >
            {translate("settings.connections.repositories.loadError")}
          </UI.InlineNotice>
        )
        : nothingToChoose
        ? (
          <UI.EmptyState
            action={addOnProvider ?? undefined}
            description={translate(
              repositories.onAddOnProvider
                ? "settings.connections.repositories.emptyAdd"
                : "settings.connections.repositories.empty",
            )}
            align="start"
            layout="centered"
            title={translate("settings.connections.repositories.emptyTitle")}
            titleStyle="heading"
          />
        )
        : (
          <>
            {searchable
              ? (
                <UI.Stack gap="tight">
                  <UI.SearchField
                    aria-describedby={repositories.hasMore
                      ? "repository-search-hint"
                      : undefined}
                    aria-label={translate(
                      "settings.connections.repositories.search",
                    )}
                    clearLabel={translate("core.actions.clearSearch")}
                    id="repository-search"
                    maxLength={200}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder={translate(
                      "settings.connections.repositories.search",
                    )}
                    value={search}
                  />
                  {repositories.hasMore
                    ? (
                      <UI.Text id="repository-search-hint" variant="hint">
                        {translate(
                          "settings.connections.repositories.filtering",
                        )}
                      </UI.Text>
                    )
                    : null}
                </UI.Stack>
              )
              : null}
            {shown.length === 0
              ? (
                <UI.Text>
                  {translate("settings.connections.repositories.noMatch")}
                </UI.Text>
              )
              : (
                <UI.Stack data-paged-list="repositories" gap="compact">
                  {shown.map((item) => (
                    <UI.Checkbox
                      checked={item.ticked}
                      disabled={!canManage || removed || repositories.saving ||
                        (!item.available && !item.ticked)}
                      key={item.id}
                      name="repository"
                      onChange={() => repositories.onToggle(item.id)}
                      value={item.id}
                    >
                      {item.name}
                      {!item.available
                        ? ` ${
                          translate(
                            "settings.connections.repositories.unavailable",
                          )
                        }`
                        : ""}
                    </UI.Checkbox>
                  ))}
                </UI.Stack>
              )}
            {repositories.hasMore
              ? (
                <UI.Button
                  data-paged-more="repositories"
                  disabled={repositories.loadingMore}
                  loading={repositories.loadingMore}
                  onClick={repositories.onLoadMore}
                  type="button"
                  variant="secondary"
                >
                  {translate("settings.connections.repositories.more")}
                </UI.Button>
              )
              : null}
          </>
        )}
      {notice
        ? <UI.InlineNotice tone="warning">{translate(notice)}</UI.InlineNotice>
        : null}
      {nothingToChoose ? null : addOnProvider}
      {canManage && !removed && repositories.changed
        ? (
          <>
            <UI.Text variant="hint">
              {translate("settings.connections.repositories.saveHint")}
            </UI.Text>
            <UI.Inline gap="compact">
              <UI.Button
                disabled={repositories.saving}
                loading={repositories.saving}
                onClick={repositories.onSave}
                type="button"
              >
                {translate("settings.connections.action.saveSelection")}
              </UI.Button>
              <UI.Button
                disabled={repositories.saving}
                onClick={repositories.onDiscard}
                type="button"
                variant="secondary"
              >
                {translate("settings.connections.action.discard")}
              </UI.Button>
            </UI.Inline>
          </>
        )
        : null}
    </UI.Panel>
  );
}

function PermissionsSection(
  { permissions }: { readonly permissions: readonly Permission[] },
) {
  const { translate } = useI18n();
  const [names, setNames] = useState(false);
  return (
    <ConnectionPanel
      help={{
        label: translate("settings.connections.can.helpLabel"),
        text: translate("settings.connections.can.help"),
      }}
      testId="permissions"
      title={translate("settings.connections.can.heading")}
    >
      {permissions.length === 0
        ? (
          <UI.Text variant="muted">
            {translate("settings.connections.permission.none")}
          </UI.Text>
        )
        : (
          <UI.Stack gap="tight">
            {permissions.map((permission) => (
              <UI.Inline gap="compact" key={permission.key}>
                <UI.Text>
                  {permission.known
                    ? translate(PERMISSION_COPY[permission.known] as MessageKey)
                    : permission.key}
                </UI.Text>
                {names && permission.known
                  ? <UI.DataText variant="code">{permission.key}</UI.DataText>
                  : null}
              </UI.Inline>
            ))}
          </UI.Stack>
        )}
      {permissions.some((permission) => permission.known)
        ? (
          <div>
            <UI.Button
              aria-expanded={names}
              onClick={() => setNames(!names)}
              type="button"
              variant="text"
            >
              {translate(
                names
                  ? "settings.connections.permission.hide"
                  : "settings.connections.permission.show",
              )}
            </UI.Button>
          </div>
        )
        : null}
    </ConnectionPanel>
  );
}

function DetailsSection(props: ConnectionViewProps) {
  const { translate } = useI18n();
  const guided = hasSetupPages(props.provider);
  const provider = providerLook(props.provider, translate).name;
  const [confirming, setConfirming] = useState(false);
  const canTurnOff = props.canManage &&
    (props.status === "enabled" || props.status === "degraded");
  const removable = props.canManage && canRemove(props.provider) &&
    props.status !== "revoked" && props.onRemove !== undefined;
  const own = !guided && hasHealthCheck(props.provider);
  const name = connectionTitle(props, translate);
  const [removing, setRemoving] = useState(false);
  return (
    <>
      <ConnectionPanel
        testId="connection-details"
        title={translate("settings.connections.details.heading")}
      >
        <UI.DescriptionList>
          {own
            ? (
              <UI.DescriptionItem
                description={props.account}
                title={translate("integrations.slack.details.workspace")}
              />
            )
            : null}
          <UI.DescriptionItem
            description={props.formatTime(props.createdAt)}
            title={translate("settings.connections.details.connected")}
          />
          {hasHealthCheck(props.provider)
            ? (
              <UI.DescriptionItem
                description={props.lastCheckedAt === null
                  ? translate("settings.connections.row.notChecked")
                  : props.formatTime(props.lastCheckedAt)}
                title={translate("settings.connections.lastChecked")}
              />
            )
            : null}
        </UI.DescriptionList>
      </ConnectionPanel>
      {canTurnOff
        ? (
          <ConnectionPanel
            testId="connection-turn-off"
            title={translate("settings.connections.turnOff.panelTitle")}
          >
            <UI.Text variant="hint">
              {guided
                ? translate("settings.connections.turnOff.explain")
                : own
                ? translate("integrations.slack.turnOffExplain")
                : translate("settings.connections.other.turnOffExplain", {
                  provider,
                })}
            </UI.Text>
            <UI.Inline gap="compact">
              <UI.Button
                disabled={props.switchStatus === "saving"}
                onClick={() => setConfirming(true)}
                type="button"
                variant="destructive-outline"
              >
                {translate("settings.connections.action.turnOff")}
              </UI.Button>
            </UI.Inline>
            <UI.AlertDialog
              cancelAction={
                <UI.Button
                  onClick={() => setConfirming(false)}
                  type="button"
                  variant="secondary"
                >
                  {translate("core.actions.cancel")}
                </UI.Button>
              }
              confirmAction={
                <UI.Button
                  disabled={props.switchStatus === "saving"}
                  loading={props.switchStatus === "saving"}
                  onClick={() => {
                    setConfirming(false);
                    props.onTurnOff();
                  }}
                  type="button"
                  variant="destructive"
                >
                  {translate("settings.connections.action.turnOff")}
                </UI.Button>
              }
              onOpenChange={setConfirming}
              open={confirming}
              title={translate("settings.connections.turnOff.title", {
                name,
              })}
            >
              <UI.Text>
                {translate(
                  own
                    ? "integrations.slack.turnOffBody"
                    : "settings.connections.turnOff.body",
                )}
              </UI.Text>
            </UI.AlertDialog>
          </ConnectionPanel>
        )
        : null}
      {removable
        ? (
          <ConnectionPanel
            testId="connection-remove"
            title={translate("integrations.slack.disconnect.panelTitle")}
          >
            <UI.Text variant="hint">
              {translate("integrations.slack.disconnect.help")}
            </UI.Text>
            {props.removeStatus === "failed"
              ? (
                <UI.InlineNotice role="alert" tone="error">
                  {translate("integrations.slack.disconnect.failed")}
                </UI.InlineNotice>
              )
              : null}
            <UI.Inline gap="compact">
              <UI.Button
                disabled={props.removeStatus === "removing"}
                loading={props.removeStatus === "removing"}
                onClick={() => setRemoving(true)}
                type="button"
                variant="destructive"
              >
                {translate("integrations.slack.disconnect.action")}
              </UI.Button>
            </UI.Inline>
            <UI.AlertDialog
              cancelAction={
                <UI.Button
                  onClick={() => setRemoving(false)}
                  type="button"
                  variant="secondary"
                >
                  {translate("core.actions.cancel")}
                </UI.Button>
              }
              confirmAction={
                <UI.Button
                  onClick={() => {
                    setRemoving(false);
                    props.onRemove?.();
                  }}
                  type="button"
                  variant="destructive"
                >
                  {translate("integrations.slack.disconnect.action")}
                </UI.Button>
              }
              onOpenChange={setRemoving}
              open={removing}
              title={translate("integrations.slack.disconnect.title", { name })}
            >
              <UI.Text>
                {translate("integrations.slack.disconnect.body", {
                  account: props.account,
                })}
              </UI.Text>
            </UI.AlertDialog>
          </ConnectionPanel>
        )
        : null}
    </>
  );
}
