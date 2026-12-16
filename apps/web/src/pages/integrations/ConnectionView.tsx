import { type ReactNode, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { CheckIcon, SearchIcon, XIcon } from "lucide-react";
import {
  DataText,
  DetailItem,
  DetailList,
  Notice,
  PageFrame,
  PageTitle,
  Panel,
} from "@/components/page-layout";
import { NothingHereState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { MessageKey } from "@bakery/i18n";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { INTEGRATIONS_PATH } from "./format.ts";
import { NoAccess } from "../../app/no-access.tsx";
import { LoadingRows } from "../../shell/loading-rows.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import {
  BackToConnections,
  ConnectionHeaderLine,
  ConnectionPanel,
} from "./ConnectionPanels.tsx";
import { badgeLook, BusyButton, ConfirmDialog } from "./connection-layout.tsx";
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
  const navigate = useNavigate();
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
      <BusyButton
        disabled={props.checkStatus === "checking"}
        busy={props.checkStatus === "checking"}
        onClick={props.onCheck}
        type="button"
        variant="outline"
      >
        {translate("settings.connections.action.checkNow")}
      </BusyButton>
    )
    : undefined;
  const purpose = guided
    ? translate("settings.connections.page.purpose")
    : hasHealthCheck(props.provider)
    ? translate("integrations.slack.page.purpose")
    : undefined;
  const badge = healthBadge(props.provider, props.health);
  return (
    <PageFrame data-testid="connection-page">
      {phone ? <BackToConnections /> : null}
      <PageTitle
        actions={checkNow}
        subtitle={ready
          ? (
            <ConnectionHeaderLine
              badge={
                <Badge
                  className={badgeLook(badge.tone).className}
                  variant={badgeLook(badge.tone).variant}
                >
                  {translate(badge.key)}
                </Badge>
              }
            >
              {purpose}
            </ConnectionHeaderLine>
          )
          : state === "loading"
          ? <Skeleton className="h-4 w-48" />
          : undefined}
        title={ready ? title : translate("settings.connections.page.heading")}
      />
      {ready && !props.canManage
        ? (
          <Notice
            data-testid="connection-read-only"
            tone="information"
          >
            {translate("settings.connections.readOnly")}
          </Notice>
        )
        : null}
      {state === "loading"
        ? (
          <LoadingArea page>
            <Panel>
              <LoadingRows
                label={translate("settings.connections.loading")}
                rows={3}
              />
            </Panel>
          </LoadingArea>
        )
        : state === "forbidden"
        ? (
          <Panel>
            <NoAccess page={translate("settings.connections.title")} />
          </Panel>
        )
        : state === "notFound"
        ? (
          <Panel data-testid="connection-not-found">
            <NothingHereState
              action={{
                label: translate("settings.connections.page.back"),
                onClick: () => void navigate({ to: INTEGRATIONS_PATH }),
              }}
              description={translate("settings.connections.page.notFound.body")}
              size="panel"
              title={translate("settings.connections.page.notFound.title")}
            />
          </Panel>
        )
        : state === "error"
        ? (
          <Notice
            action={
              <BusyButton
                onClick={props.onReload}
                type="button"
                variant="outline"
              >
                {translate("settings.connections.retry")}
              </BusyButton>
            }
            data-testid="connection-load-error"
            tone="error"
          >
            {translate("settings.connections.loadError")}
          </Notice>
        )
        : guided
        ? <ReadyContent {...props} />
        : <OtherProviderContent {...props} />}
    </PageFrame>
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
          <Notice
            tone={props.connectStatus === "redirecting"
              ? "information"
              : "error"}
          >
            {translate(
              `integrations.${props.provider}.${props.connectStatus}` as MessageKey,
            )}
          </Notice>
        )
        : null}
      {banner !== undefined && tone !== null
        ? (
          <Notice
            action={fix !== null && props.canManage
              ? (
                <BusyButton
                  disabled={connecting}
                  busy={connecting}
                  onClick={props.onFix}
                  type="button"
                  variant="default"
                >
                  {translate(`settings.connections.action.${fix.action}`)}
                </BusyButton>
              )
              : props.health.action === "turnOn" && props.canManage
              ? (
                <BusyButton
                  disabled={props.switchStatus === "saving"}
                  busy={props.switchStatus === "saving"}
                  onClick={props.onTurnOn}
                  type="button"
                  variant="default"
                >
                  {translate("settings.connections.action.turnOn")}
                </BusyButton>
              )
              : undefined}
            data-testid="connection-problem"
            tone={tone}
          >
            {translate(bannerKey ?? banner, { provider })}
          </Notice>
        )
        : null}
      {unanswered
        ? (
          <Notice
            action={
              <BusyButton
                onClick={props.onCheck}
                type="button"
                variant="outline"
              >
                {translate("settings.connections.action.checkNow")}
              </BusyButton>
            }
            tone="warning"
          >
            {translate("integrations.slack.check.noAnswer")}
          </Notice>
        )
        : null}
      {props.ownLinkNotice}
      {switchNotice
        ? (
          <Notice tone="error">
            {props.switchStatus === "noSelection"
              ? translate("settings.connections.other.noResource", { provider })
              : translate(switchNotice)}
          </Notice>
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
            <p className="text-sm text-muted-foreground">
              {translate("settings.connections.other.noPermissions", {
                provider,
              })}
            </p>
          )
          : (
            <div className="flex flex-col gap-2">
              {sentences.map((sentence) => (
                <p className="text-sm" key={JSON.stringify(sentence)}>
                  {translate(
                    sentence.key as MessageKey,
                    sentence.arguments,
                  )}
                </p>
              ))}
            </div>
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
    <Notice
      data-outcome={props.outcome ?? undefined}
      data-testid="github-connection-outcome"
      action={
        <Button
          aria-label="Dismiss alert"
          className="pointer-coarse:size-11"
          onClick={props.onDismissOutcome}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <XIcon aria-hidden="true" />
        </Button>
      }
      tone={copy.tone}
    >
      {translate(copy.body, values)}
    </Notice>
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
          <Notice tone="information">
            {translate(
              props.outcome === "awaiting_installation"
                ? "settings.connections.continuing.installation"
                : "settings.connections.continuing.authorization",
            )}
          </Notice>
        )
        : null}
      {props.connectStatus === "unregistered"
        ? (
          <Notice tone="warning">
            {translate("settings.connections.connect.unregistered")}
          </Notice>
        )
        : props.connectStatus === "storageUnavailable" ||
            props.connectStatus === "failed"
        ? (
          <Notice tone="error">
            {translate(
              props.connectStatus === "failed"
                ? "settings.connections.connect.failed"
                : "settings.connections.connect.storageUnavailable",
            )}
          </Notice>
        )
        : null}
      {bannerTone !== null
        ? (
          <Notice
            action={fixLabel !== null && canManage
              ? (
                <BusyButton
                  disabled={fixing}
                  busy={fixing}
                  onClick={props.onFix}
                  type="button"
                  variant="default"
                >
                  {fixLabel}
                </BusyButton>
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
                <p className="text-sm text-muted-foreground">
                  {translate("settings.connections.reconnect.help")}
                </p>
              )
              : null}
          </Notice>
        )
        : null}
      {checkNotice
        ? (
          <Notice
            action={
              <BusyButton
                onClick={props.onCheck}
                type="button"
                variant="outline"
              >
                {translate("settings.connections.action.checkNow")}
              </BusyButton>
            }
            tone="warning"
          >
            {translate(checkNotice)}
          </Notice>
        )
        : null}
      {props.checkFaulted && props.checkStatus === "idle"
        ? (
          <Notice tone="warning">
            {translate("settings.connections.check.faulted")}
          </Notice>
        )
        : null}
      {switchNotice
        ? (
          <Notice tone="error">
            {translate(switchNotice)}
          </Notice>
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
        <BusyButton
          disabled={step.status !== "current" ||
            props.switchStatus === "saving"}
          busy={props.switchStatus === "saving"}
          onClick={props.onTurnOn}
          type="button"
          variant={step.status === "current" ? "default" : "outline"}
        >
          {translate("settings.connections.action.turnOn")}
        </BusyButton>
      )
      : undefined;
  return (
    <ConnectionPanel
      testId="connection-steps"
      title={translate("settings.connections.step.panelTitle")}
    >
      <ol
        aria-label={translate("settings.connections.step.label")}
        className="m-0 flex list-none flex-col gap-4 p-0"
      >
        {props.steps.map((step) => (
          <li
            className="flex min-w-0 flex-wrap items-start gap-3 md:flex-nowrap"
            data-state={STEP_MARK[step.status]}
            key={step.id}
          >
            <span
              className={cn(
                "flex size-5 flex-none items-center justify-center rounded-full border text-xs",
                step.status === "done"
                  ? "border-primary bg-primary text-primary-foreground"
                  : step.status === "current"
                  ? "border-primary text-primary"
                  : "border-border",
              )}
            >
              <span aria-hidden="true">
                {step.status === "done"
                  ? <CheckIcon className="size-3.5" />
                  : step.status === "current"
                  ? "…"
                  : null}
              </span>
              <span className="sr-only">{label(step.status)}</span>
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="text-sm font-medium">
                {translate(
                  `settings.connections.step.${step.id}.title` as MessageKey,
                )}
              </div>
              <div className="text-sm text-muted-foreground">
                {step.id === "turnOn" && step.status === "upcoming"
                  ? translate("settings.connections.step.turnOn.blocked")
                  : translate(
                    `settings.connections.step.${step.id}.${
                      step.status === "done" ? "done" : "help"
                    }` as MessageKey,
                  )}
              </div>
            </div>
            {turnOnAction(step)
              ? <div className="flex-none">{turnOnAction(step)}</div>
              : null}
          </li>
        ))}
      </ol>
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
      <div className="flex flex-col gap-2">
        <div>
          <BusyButton
            data-testid="add-repositories-on-provider"
            onClick={repositories.onAddOnProvider}
            type="button"
            variant="outline"
          >
            {translate("settings.connections.repositories.addOnProvider")}
          </BusyButton>
        </div>
        <p className="text-sm text-muted-foreground">
          {translate("settings.connections.repositories.addOnProviderHint")}
        </p>
      </div>
    )
    : null;
  return (
    <Card
      className="min-w-0 md:[--card-spacing:--spacing(6)]"
      data-testid="repositories"
      size="sm"
    >
      <CardHeader data-paged-heading="repositories">
        <CardTitle>
          <h2 className="m-0 text-base font-medium" tabIndex={-1}>
            {nothingToChoose || repositories.state !== "ready"
              ? translate("settings.connections.repositories.headingPlain")
              : translate("settings.connections.repositories.heading", {
                count: items.filter((item) => item.ticked).length,
              })}
          </h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          {translate("settings.connections.repositories.intro")}
        </p>
        {removed
          ? (
            <p className="text-sm text-muted-foreground">
              {translate("settings.connections.repositories.removed")}
            </p>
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
            <Notice
              action={
                <BusyButton
                  data-paged-retry="repositories"
                  onClick={repositories.onRetry}
                  type="button"
                  variant="outline"
                >
                  {translate("settings.connections.retry")}
                </BusyButton>
              }
              tone="error"
            >
              {translate("settings.connections.repositories.loadError")}
            </Notice>
          )
          : nothingToChoose
          ? (
            <Empty className="gap-3 p-6 font-sans text-foreground md:p-6">
              <EmptyHeader>
                <h3 className="text-sm font-medium text-foreground">
                  {translate("settings.connections.repositories.emptyTitle")}
                </h3>
                <EmptyDescription>
                  {translate(
                    repositories.onAddOnProvider
                      ? "settings.connections.repositories.emptyAdd"
                      : "settings.connections.repositories.empty",
                  )}
                </EmptyDescription>
              </EmptyHeader>
              {addOnProvider
                ? <EmptyContent>{addOnProvider}</EmptyContent>
                : null}
            </Empty>
          )
          : (
            <>
              {searchable
                ? (
                  <div className="flex flex-col gap-2">
                    <div className="relative">
                      <SearchIcon
                        aria-hidden="true"
                        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                      />
                      <Input
                        aria-describedby={repositories.hasMore
                          ? "repository-search-hint"
                          : undefined}
                        aria-label={translate(
                          "settings.connections.repositories.search",
                        )}
                        className="pr-9 pl-8 pointer-coarse:h-11"
                        id="repository-search"
                        maxLength={200}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder={translate(
                          "settings.connections.repositories.search",
                        )}
                        type="search"
                        value={search}
                      />
                      {search.length > 0
                        ? (
                          <Button
                            aria-label={translate("core.actions.clearSearch")}
                            className="absolute top-1/2 right-1 -translate-y-1/2"
                            onClick={() => setSearch("")}
                            size="icon-xs"
                            type="button"
                            variant="ghost"
                          >
                            <XIcon aria-hidden="true" />
                          </Button>
                        )
                        : null}
                    </div>
                    {repositories.hasMore
                      ? (
                        <p
                          className="text-sm text-muted-foreground"
                          id="repository-search-hint"
                        >
                          {translate(
                            "settings.connections.repositories.filtering",
                          )}
                        </p>
                      )
                      : null}
                  </div>
                )
                : null}
              {shown.length === 0
                ? (
                  <p className="text-sm">
                    {translate("settings.connections.repositories.noMatch")}
                  </p>
                )
                : (
                  <div
                    className="flex flex-col gap-3"
                    data-paged-list="repositories"
                  >
                    {shown.map((item) => (
                      <label
                        className="flex min-h-6 items-center gap-2 text-sm pointer-coarse:min-h-11"
                        key={item.id}
                      >
                        <Checkbox
                          checked={item.ticked}
                          disabled={!canManage || removed ||
                            repositories.saving ||
                            (!item.available && !item.ticked)}
                          name="repository"
                          onCheckedChange={() => repositories.onToggle(item.id)}
                          value={item.id}
                        />
                        <span>
                          {item.name}
                          {!item.available
                            ? ` ${
                              translate(
                                "settings.connections.repositories.unavailable",
                              )
                            }`
                            : ""}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              {repositories.hasMore
                ? (
                  <BusyButton
                    data-paged-more="repositories"
                    disabled={repositories.loadingMore}
                    busy={repositories.loadingMore}
                    onClick={repositories.onLoadMore}
                    type="button"
                    variant="outline"
                  >
                    {translate("settings.connections.repositories.more")}
                  </BusyButton>
                )
                : null}
            </>
          )}
        {notice ? <Notice tone="warning">{translate(notice)}</Notice> : null}
        {nothingToChoose ? null : addOnProvider}
        {canManage && !removed && repositories.changed
          ? (
            <>
              <p className="text-sm text-muted-foreground">
                {translate("settings.connections.repositories.saveHint")}
              </p>
              <div className="flex flex-wrap gap-2">
                <BusyButton
                  disabled={repositories.saving}
                  busy={repositories.saving}
                  onClick={repositories.onSave}
                  type="button"
                >
                  {translate("settings.connections.action.saveSelection")}
                </BusyButton>
                <BusyButton
                  disabled={repositories.saving}
                  onClick={repositories.onDiscard}
                  type="button"
                  variant="outline"
                >
                  {translate("settings.connections.action.discard")}
                </BusyButton>
              </div>
            </>
          )
          : null}
      </CardContent>
    </Card>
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
          <p className="text-sm text-muted-foreground">
            {translate("settings.connections.permission.none")}
          </p>
        )
        : (
          <div className="flex flex-col gap-2">
            {permissions.map((permission) => (
              <div
                className="flex flex-wrap items-center gap-2"
                key={permission.key}
              >
                <p className="text-sm">
                  {permission.known
                    ? translate(PERMISSION_COPY[permission.known] as MessageKey)
                    : permission.key}
                </p>
                {names && permission.known
                  ? <DataText>{permission.key}</DataText>
                  : null}
              </div>
            ))}
          </div>
        )}
      {permissions.some((permission) => permission.known)
        ? (
          <div>
            <BusyButton
              aria-expanded={names}
              onClick={() => setNames(!names)}
              type="button"
              variant="ghost"
            >
              {translate(
                names
                  ? "settings.connections.permission.hide"
                  : "settings.connections.permission.show",
              )}
            </BusyButton>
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
        <DetailList>
          {own
            ? (
              <DetailItem
                title={translate("integrations.slack.details.workspace")}
              >
                {props.account}
              </DetailItem>
            )
            : null}
          <DetailItem
            title={translate("settings.connections.details.connected")}
          >
            {props.formatTime(props.createdAt)}
          </DetailItem>
          {hasHealthCheck(props.provider)
            ? (
              <DetailItem
                title={translate("settings.connections.lastChecked")}
              >
                {props.lastCheckedAt === null
                  ? translate("settings.connections.row.notChecked")
                  : props.formatTime(props.lastCheckedAt)}
              </DetailItem>
            )
            : null}
        </DetailList>
      </ConnectionPanel>
      {canTurnOff
        ? (
          <ConnectionPanel
            testId="connection-turn-off"
            title={translate("settings.connections.turnOff.panelTitle")}
          >
            <p className="text-sm text-muted-foreground">
              {guided
                ? translate("settings.connections.turnOff.explain")
                : own
                ? translate("integrations.slack.turnOffExplain")
                : translate("settings.connections.other.turnOffExplain", {
                  provider,
                })}
            </p>
            <div className="flex flex-wrap gap-2">
              <BusyButton
                disabled={props.switchStatus === "saving"}
                onClick={() => setConfirming(true)}
                type="button"
                variant="outline"
                className="text-destructive"
              >
                {translate("settings.connections.action.turnOff")}
              </BusyButton>
            </div>
            <ConfirmDialog
              body={translate(
                own
                  ? "integrations.slack.turnOffBody"
                  : "settings.connections.turnOff.body",
              )}
              cancel={
                <BusyButton
                  onClick={() => setConfirming(false)}
                  type="button"
                  variant="outline"
                >
                  {translate("core.actions.cancel")}
                </BusyButton>
              }
              confirm={
                <BusyButton
                  disabled={props.switchStatus === "saving"}
                  busy={props.switchStatus === "saving"}
                  onClick={() => {
                    setConfirming(false);
                    props.onTurnOff();
                  }}
                  type="button"
                  variant="destructive"
                >
                  {translate("settings.connections.action.turnOff")}
                </BusyButton>
              }
              onOpenChange={setConfirming}
              open={confirming}
              title={translate("settings.connections.turnOff.title", {
                name,
              })}
            />
          </ConnectionPanel>
        )
        : null}
      {removable
        ? (
          <ConnectionPanel
            testId="connection-remove"
            title={translate("integrations.slack.disconnect.panelTitle")}
          >
            <p className="text-sm text-muted-foreground">
              {translate("integrations.slack.disconnect.help")}
            </p>
            {props.removeStatus === "failed"
              ? (
                <Notice role="alert" tone="error">
                  {translate("integrations.slack.disconnect.failed")}
                </Notice>
              )
              : null}
            <div className="flex flex-wrap gap-2">
              <BusyButton
                disabled={props.removeStatus === "removing"}
                busy={props.removeStatus === "removing"}
                onClick={() => setRemoving(true)}
                type="button"
                variant="destructive"
              >
                {translate("integrations.slack.disconnect.action")}
              </BusyButton>
            </div>
            <ConfirmDialog
              body={translate("integrations.slack.disconnect.body", {
                account: props.account,
              })}
              cancel={
                <BusyButton
                  onClick={() => setRemoving(false)}
                  type="button"
                  variant="outline"
                >
                  {translate("core.actions.cancel")}
                </BusyButton>
              }
              confirm={
                <BusyButton
                  onClick={() => {
                    setRemoving(false);
                    props.onRemove?.();
                  }}
                  type="button"
                  variant="destructive"
                >
                  {translate("integrations.slack.disconnect.action")}
                </BusyButton>
              }
              onOpenChange={setRemoving}
              open={removing}
              title={translate("integrations.slack.disconnect.title", { name })}
            />
          </ConnectionPanel>
        )
        : null}
    </>
  );
}
