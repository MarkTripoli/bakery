import { type ReactNode, useRef, useState } from "react";
import { ChevronLeftIcon } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import { Skeleton } from "@/components/ui/skeleton";
import { HelpTip } from "../components/help-tip.tsx";
import { DetailItem, DetailList, Notice } from "../components/page-layout.tsx";
import { ToneBadge } from "@/components/tone-badge";
import { useAccessRefusal } from "../app/no-access.tsx";
import { IssueNoAccess } from "./issues/issue-states.tsx";
import { LoadingRows } from "@/components/ui/list-state";
import { useBakeryApi } from "../api/context.tsx";
import type { TicketRequestIntent } from "../api/client.ts";
import {
  effectiveAccessQueryOptions,
  externalTicketQueryOptions,
  repositoryQueryOptions,
  ticketSourcesListQueryOptions,
} from "../api/query.ts";
import { isUuid } from "@bakery/contracts/contracts";
import { failureStatus } from "../app/async-state.ts";
import { leaveDeadEnd } from "../app/dead-end.ts";
import { focusAfterPaint } from "../app/focus.ts";
import { useConnectivity } from "../app/connectivity.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ISSUES_HOME } from "../shell/breadcrumb-paths.ts";
import { ShellSlot } from "../shell/shell-slots.tsx";
import type { LandingSearch } from "../notifications/landing.ts";
import { useLandingArrival } from "../notifications/useLandingArrival.ts";
import { presetOfPolicy } from "./issue-sources.ts";
import { presetCopy } from "./task-composer-labels.ts";
import { reasonSentence } from "./IssuesList.tsx";
import { pageDeliveryLine } from "./issues/delivery-line.ts";
import {
  IssuesSourcesUnreadBanner,
  IssuesTroubleBanner,
} from "./IssuesTroubleBanner.tsx";
import { IssueWork } from "./IssueWork.tsx";
import { IssueWorkBanner } from "./IssueWorkBanner.tsx";
import { type StartRefusal, StartWorkDialog } from "./StartWorkDialog.tsx";
import { StartWorkNotices } from "./StartWorkNotices.tsx";
import {
  ageOf,
  BADGE_TONE,
  checkReason,
  issueBody,
  issueCheckedAt,
  issueChecks,
  issueLinks,
  issueNumber,
  type IssueRow,
  issueSnapshot,
  type IssueStatus,
  issueStatus,
  reasonAction,
  shownStatus,
  startOffer,
  troubleOf,
  unreadableOf,
} from "./issue-state.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";
import { useMarkdownLabels } from "../app/text-content.ts";
import { MarkdownPreview } from "../components/markdown-preview.tsx";

function IssueDescription({ text }: { readonly text: string }) {
  const labels = useMarkdownLabels();
  return <MarkdownPreview labels={labels} text={text} />;
}

const DEPENDENCY_TONE = {
  done: "success",
  open: "warning",
  closedUnmerged: "danger",
  unreadable: "neutral",
  unknown: "neutral",
} as const;

function ReasonButton(
  { children, disabled, onClick }: {
    children: ReactNode;
    disabled?: boolean;
    onClick: () => void;
  },
) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        className="pointer-coarse:h-11"
        variant="outline"
        disabled={disabled}
        onClick={onClick}
      >
        {children}
      </Button>
    </div>
  );
}

function RepositorySetupButton({ repositoryId }: { repositoryId: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate } = useI18n();
  const repository = useQuery({
    ...repositoryQueryOptions(api, scope, repositoryId),
    enabled: scope.organizationId !== null,
  });
  return (
    <ReasonButton
      onClick={() =>
        void navigate({
          to: "/projects/repositories/$repositoryId",
          params: { repositoryId },
          search: { check: undefined, settings: undefined },
        })}
    >
      {repository.data === undefined
        ? translate("issues.next.openProjects" as never)
        : translate("issues.next.openRepositorySetup" as never, {
          name: `${repository.data.owner}/${repository.data.name}`,
        })}
    </ReasonButton>
  );
}

function ReasonNext(
  { code, disabled, isAdmin, repositoryId, row, onCheck, onStart }: {
    code: string;
    disabled: boolean;
    isAdmin: boolean;
    repositoryId: string | null;
    row: IssueRow;
    onCheck: () => void;
    onStart: () => void;
  },
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  const action = reasonAction(code);
  if (action.kind === "none") return null;
  if (action.kind === "checkAgain") {
    return (
      <ReasonButton disabled={disabled} onClick={onCheck}>
        {translate("issues.card.checkAgain" as never)}
      </ReasonButton>
    );
  }
  if (action.kind === "startAgain") {
    return (
      <ReasonButton disabled={disabled} onClick={onStart}>
        {translate("issues.start.button" as never)}
      </ReasonButton>
    );
  }
  if (action.kind === "issueSettings") {
    return isAdmin
      ? (
        <ReasonButton
          onClick={() =>
            void navigate({ to: "/tasks/issues", search: { choose: true } })}
        >
          {translate("issues.choose.title" as never)}
        </ReasonButton>
      )
      : (
        <p className="m-0 text-sm text-subtle">
          {translate("issues.next.askAdmin" as never)}
        </p>
      );
  }
  if (action.kind === "defaultAgents") {
    return isAdmin
      ? (
        <ReasonButton
          onClick={() =>
            void navigate({ to: "/settings/organization/default-agents" })}
        >
          {translate("issues.next.setDefaultAgents" as never)}
        </ReasonButton>
      )
      : (
        <p className="m-0 text-sm text-subtle">
          {translate("issues.next.askAdminDefaultAgents" as never)}
        </p>
      );
  }
  if (action.kind === "askAdmin") {
    return (
      <p className="m-0 text-sm text-subtle">
        {translate("issues.next.askAdmin" as never)}
      </p>
    );
  }
  if (action.kind === "github") {
    return (
      <InlineLink
        href={row.safeUrl}
        target="_blank"
        rel="noreferrer"
      >
        {translate(`issues.next.${action.label}` as never)}
        <span aria-hidden="true">↗</span>
      </InlineLink>
    );
  }
  if (action.kind !== "integrations" && repositoryId !== null) {
    return <RepositorySetupButton repositoryId={repositoryId} />;
  }
  const to = action.kind === "integrations"
    ? "/settings/organization/integrations" as const
    : "/projects" as const;
  return (
    <ReasonButton onClick={() => void navigate({ to })}>
      {translate(
        (action.kind === "integrations"
          ? "issues.next.openIntegrations"
          : "issues.next.openProjects") as never,
      )}
    </ReasonButton>
  );
}

const NO_LANDING: LandingSearch = {};
const KEEP_ADDRESS = () => {};

export function IssuePage(
  { issueId, landing = NO_LANDING, stripLanding = KEEP_ADDRESS }: {
    readonly issueId: string;
    readonly landing?: LandingSearch;
    readonly stripLanding?: () => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { translate } = useI18n();
  useRestoreOrganizationScope();
  const phone = useShellViewport() === "phone";
  const wellFormed = isUuid(issueId);
  const ticket = useQuery({
    ...externalTicketQueryOptions(api, scope, issueId),
    enabled: wellFormed && Boolean(scope.organizationId),
  });
  const refuses = useAccessRefusal();
  const sources = useQuery(ticketSourcesListQueryOptions(api, scope));
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const isAdmin = access.data?.role === "admin";
  const offline = useConnectivity() === "offline";
  const [dialog, setDialog] = useState<TicketRequestIntent | null>(null);
  const [refusal, setRefusal] = useState<StartRefusal | null>(null);
  const [started, setStarted] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const openDialog = (intent: TicketRequestIntent) => {
    opener.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    setDialog(intent);
  };

  const row = ticket.data;
  const source = sources.data?.items.find((item) =>
    item.id === row?.ticketSourceId
  );
  const policyRevision = source?.policyRevision ?? null;
  const sourcePreset = presetOfPolicy(source?.policy);
  const check = useMutation({
    mutationKey: ["ticketReadiness.create"],
    mutationFn: async () => {
      const result = await api.tickets.check({
        organizationId: scope.organizationId as string,
        id: issueId,
        expectedSourcePolicyRevision: policyRevision as number,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
    },
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: ["protected"] }),
  });

  const refresh = useMutation({
    mutationKey: ["ticketSources.sync"],
    mutationFn: async () => {
      if (!source) return;
      const result = await api.tickets.sync({
        organizationId: scope.organizationId as string,
        sourceId: source.id,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["protected"] }),
  });

  const arrival = useLandingArrival({
    search: landing,
    ready: !ticket.isError && row !== undefined,
    strip: stripLanding,
  });

  const refused = ticket.isError && refuses(ticket.error);
  const notFound = !wellFormed ||
    (!refused && ticket.isError && failureStatus(ticket.error) === 404);
  const back = (
    <InlineLink
      href="/tasks/issues"
      className="inline-flex w-fit items-center gap-1 no-underline pointer-coarse:min-h-11"
      onClick={(event) => {
        event.preventDefault();
        void navigate({ to: "/tasks/issues", search: { choose: undefined } });
      }}
    >
      <ChevronLeftIcon aria-hidden="true" className="size-4" />
      {translate("issues.back" as never)}
    </InlineLink>
  );

  if (ticket.isPending && wellFormed) {
    return (
      <>
        <div className="flex min-w-0 flex-col gap-4">
          <h1 className="m-0 pt-2 text-3xl leading-9 font-semibold tracking-tight wrap-anywhere text-foreground">
            {translate("issues.title" as never)}
          </h1>
          {back}
          <LoadingArea page>
            <div className="flex min-w-0 flex-col gap-4" aria-busy="true">
              <p className="m-0 text-sm text-subtle" role="status">
                {translate("issues.loading" as never)}
              </p>
              <LoadingRows
                label={translate("issues.loading" as never)}
                rows={3}
              />
            </div>
          </LoadingArea>
        </div>
      </>
    );
  }
  if (ticket.isError || row === undefined) {
    return (
      <>
        <div className="flex min-w-0 flex-col gap-4">
          <h1 className="m-0 pt-2 text-3xl leading-9 font-semibold tracking-tight wrap-anywhere text-foreground">
            {translate("issues.title" as never)}
          </h1>
          {notFound || refused ? null : back}
          {refused
            ? <IssueNoAccess page={translate("issues.title" as never)} />
            : notFound
            ? (
              <Notice
                tone="information"
                action={
                  <Button
                    className="pointer-coarse:h-11"
                    variant="outline"
                    onClick={() =>
                      void navigate(leaveDeadEnd({
                        to: "/tasks/issues",
                        search: { choose: undefined },
                      }))}
                  >
                    {translate("issues.back" as never)}
                  </Button>
                }
              >
                {translate("issues.notFound" as never)}
              </Notice>
            )
            : (
              <LoadFailed
                error={ticket.error}
                title={translate("issues.error.title" as never)}
                description={translate("issues.error.description" as never)}
                action={
                  <Button
                    className="pointer-coarse:h-11"
                    variant="outline"
                    onClick={() => void ticket.refetch()}
                  >
                    {translate("issues.retry" as never)}
                  </Button>
                }
              />
            )}
        </div>
      </>
    );
  }

  const number = issueNumber(row);
  const snapshot = issueSnapshot(row);
  const repositoryOff = source !== undefined && !source.enabled;
  const trouble = source?.enabled
    ? unreadableOf(troubleOf([source.syncHealth]))
    : null;
  const sourcesUnread = sources.isError;
  const guarded = trouble !== null || sourcesUnread;
  const verdict = issueStatus(row, repositoryOff);
  const status: IssueStatus = guarded && verdict.status !== "closed" &&
      verdict.status !== "inProgress"
    ? "unknown"
    : verdict.status;
  const shown = shownStatus(row, status);
  const lineShown = row.delivery
    ? pageDeliveryLine(row.delivery, translate) !== null
    : false;
  const reason = guarded && status === "unknown" ? null : verdict.reason;
  const offer = guarded || repositoryOff || offline ? "none" : startOffer(row);
  const verdictHidden = guarded || status === "repositoryOff";
  const links = issueLinks(row);
  const description = issueBody(row);
  const checks = issueChecks(row);
  const failing = verdictHidden
    ? []
    : checks.filter((entry) => entry.status !== "pass").map((entry) => ({
      ...entry,
      reason: checkReason(entry) ?? entry.reason,
    }));
  const passing = verdictHidden ? 0 : checks.length - failing.length;
  const cardReasonLine = failing.length === 0 && status !== "canStart" &&
      status !== "closed" && status !== "waitingToStart" && reason !== null
    ? reason
    : null;
  const cardReasons = [
    ...failing.map((entry) => entry.reason),
    ...(cardReasonLine === null ? [] : [cardReasonLine]),
    ...(status === "repositoryOff" ? ["source_disabled"] : []),
  ];
  const closed = snapshot.state === "closed";
  const checkedAt = issueCheckedAt(row);
  const checkedAge = verdictHidden ? null : ageOf(checkedAt, Date.now());
  const headerRefresh = isAdmin && trouble === "degraded"
    ? (
      <Button
        className="pointer-coarse:h-11"
        variant="outline"
        disabled={refresh.isPending || offline}
        onClick={() => refresh.mutate()}
      >
        {translate("issues.refresh" as never)}
      </Button>
    )
    : null;
  const canAsk = !offline && !check.isPending && policyRevision !== null &&
    !closed;
  const startLocked = refusal === "changed";
  const waitingOn = (() => {
    const open = links.dependencies.filter((dependency) =>
      dependency.state === "open" || dependency.state === "unknown"
    );
    return (open.length > 0 ? open : links.dependencies)
      .map((dependency) => `${dependency.repository}#${dependency.number}`)
      .join(", ");
  })();
  const dependsOnSaid = (code: string) =>
    code === "predecessor_open" &&
    (waitingOn !== "" || offer === "startWhenReady");
  const hasRelations = links.dependencies.length > 0 || links.parent !== null ||
    links.subIssues > 0;

  const cardHeader = (
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="m-0 text-base font-semibold">
        {translate("issues.card.title" as never)}
      </h2>
      <HelpTip label={translate("issues.card.title" as never)}>
        {translate("issues.card.help" as never)}
      </HelpTip>
    </div>
  );
  const cardContent = (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-2" aria-live="polite">
        <div className="flex flex-wrap items-center gap-2">
          <ToneBadge tone={BADGE_TONE[shown]}>
            {translate(`issues.status.${shown}`)}
          </ToneBadge>
        </div>
        {shown === "inProgress" && !lineShown
          ? (
            <p className="m-0 text-sm">
              {translate("issues.line.inProgress" as never)}
            </p>
          )
          : null}
        {status === "waitingToStart" && waitingOn !== ""
          ? (
            <p className="m-0 text-sm">
              {translate("issues.card.startsWhen" as never, {
                dependency: waitingOn,
              })}
            </p>
          )
          : null}
        {offer === "startWhenReady"
          ? (
            <p className="m-0 text-sm text-subtle">
              {translate("issues.card.startWhenReadyNote" as never)}
            </p>
          )
          : null}
        {failing.map((entry) => (
          <div className="flex min-w-0 flex-col gap-2" key={entry.id}>
            {dependsOnSaid(entry.reason) ? null : (
              <p className="m-0 text-sm">
                {reasonSentence(row, entry.reason, translate)}
              </p>
            )}
            <ReasonNext
              code={entry.reason}
              row={row}
              disabled={!canAsk}
              isAdmin={isAdmin}
              repositoryId={source?.repositoryId ?? null}
              onCheck={() =>
                check.mutate()}
              onStart={() =>
                openDialog("start")}
            />
          </div>
        ))}
        {cardReasonLine !== null && !dependsOnSaid(cardReasonLine)
          ? (
            <p className="m-0 text-sm">
              {reasonSentence(row, cardReasonLine, translate)}
            </p>
          )
          : null}
        {status === "repositoryOff"
          ? (
            <div className="flex min-w-0 flex-col gap-2">
              <p className="m-0 text-sm">
                {translate("issues.card.repositoryOff" as never, {
                  repository: snapshot.repository,
                })}
              </p>
              <ReasonNext
                code="source_disabled"
                row={row}
                disabled={!canAsk}
                isAdmin={isAdmin}
                repositoryId={source?.repositoryId ?? null}
                onCheck={() => check.mutate()}
                onStart={() => openDialog("start")}
              />
            </div>
          )
          : null}
      </div>
      {offer !== "none"
        ? (
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                className="pointer-coarse:h-11"
                variant="default"
                disabled={startLocked}
                onClick={() => openDialog("start")}
              >
                {translate(
                  (offer === "start"
                    ? "issues.start.button"
                    : "issues.start.whenReady") as never,
                )}
              </Button>
              {offer === "start"
                ? (
                  <>
                    <Button
                      className="pointer-coarse:h-11"
                      variant="outline"
                      disabled={startLocked}
                      onClick={() => openDialog("plan")}
                    >
                      {translate("issues.start.planFirst" as never)}
                    </Button>
                    <HelpTip
                      label={translate("issues.start.planHelpLabel" as never)}
                    >
                      {translate("issues.start.planHelp" as never)}
                    </HelpTip>
                  </>
                )
                : null}
            </div>
            <p className="m-0 text-xs text-subtle">
              {offer === "startWhenReady" && waitingOn !== ""
                ? translate("issues.card.startWhenReadyCaption" as never, {
                  dependency: waitingOn,
                })
                : sourcePreset === null
                ? translate("issues.card.workflowNone" as never, {
                  repository: snapshot.repository,
                })
                : translate("issues.card.workflow" as never, {
                  repository: snapshot.repository,
                  workflow: presetCopy(translate, sourcePreset).title,
                })}
            </p>
          </div>
        )
        : offline
        ? (
          <p className="m-0 text-xs text-subtle">
            {translate("issues.card.offline" as never)}
          </p>
        )
        : null}
      {passing > 0
        ? (
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <p className="m-0 text-sm text-subtle">
                {translate("issues.card.passed" as never, {
                  count: passing,
                })}
              </p>
              <Button
                className="pointer-coarse:h-11"
                variant="ghost"
                aria-expanded={showAll}
                onClick={() => setShowAll(!showAll)}
              >
                {translate(
                  (showAll
                    ? "issues.card.hide"
                    : "issues.card.showAll") as never,
                )}
              </Button>
            </div>
            {showAll
              ? checks.filter((entry) => entry.status === "pass").map((
                entry,
              ) => (
                <p className="m-0 text-sm text-subtle" key={entry.id}>
                  {translate(`issues.check.${entry.id}` as never)}
                </p>
              ))
              : null}
          </div>
        )
        : null}
      {verdictHidden
        ? null
        : (
          <div className="flex flex-wrap items-center gap-2">
            {checkedAge !== null
              ? (
                <p className="m-0 text-sm text-subtle">
                  {checkedAge === "now"
                    ? translate("issues.card.checkedNow" as never)
                    : translate("issues.card.checked" as never, {
                      age: translate(`issues.age.${checkedAge.unit}` as never, {
                        count: checkedAge.count,
                      }),
                    })}
                </p>
              )
              : null}
            <Button
              className="pointer-coarse:h-11"
              variant="ghost"
              disabled={!canAsk}
              aria-busy={check.isPending || undefined}
              onClick={() => check.mutate()}
            >
              {translate("issues.card.checkAgain" as never)}
            </Button>
          </div>
        )}
      {check.isError && !verdictHidden
        ? (
          <Notice tone="error">
            {translate("issues.card.checkFailed" as never)}
          </Notice>
        )
        : null}
    </div>
  );
  const cardLoading = sources.isPending || access.isPending;
  const cardBody = cardLoading
    ? (
      <LoadingArea>
        <div
          aria-busy="true"
          aria-label={translate("issues.card.loading")}
          data-testid="issue-card-loading"
          className="flex min-w-0 flex-col gap-2"
          role="status"
        >
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-6 w-full" />
        </div>
      </LoadingArea>
    )
    : cardContent;
  const card = phone
    ? (
      <div
        className="flex min-w-0 flex-col gap-4"
        role="region"
        aria-label={translate("issues.card.title" as never)}
      >
        {cardHeader}
        {cardBody}
      </div>
    )
    : (
      <aside
        aria-label={translate("issues.card.title" as never)}
        className="flex min-w-0 flex-col gap-4 p-4"
      >
        {cardHeader}
        {cardBody}
      </aside>
    );

  return (
    <>
      <div aria-live="polite" role="status" className="sr-only">
        {arrival}
      </div>
      <ShellSlot name="breadcrumbs">
        <Breadcrumb aria-label={translate("shell.navigation.breadcrumb")}>
          <BreadcrumbList>
            <BreadcrumbItem>
              <BreadcrumbLink href="/tasks">
                {translate("tasks.tabs.tasks" as never)}
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbLink href={ISSUES_HOME}>
                {translate("issues.title" as never)}
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage>
                {number === null ? snapshot.title : "#" + number}
              </BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      </ShellSlot>
      {phone ? null : <ShellSlot name="inspector">{card}</ShellSlot>}
      {headerRefresh !== null && !phone
        ? <ShellSlot name="actions">{headerRefresh}</ShellSlot>
        : null}
      <div className="flex min-w-0 flex-col gap-6" data-testid="issue-page">
        {back}
        {headerRefresh !== null && phone
          ? (
            <div className="flex flex-wrap items-center gap-2">
              {headerRefresh}
            </div>
          )
          : null}
        {sourcesUnread
          ? (
            <IssuesSourcesUnreadBanner
              retrying={sources.isFetching}
              onRetry={() => void sources.refetch()}
            />
          )
          : trouble !== null
          ? (
            <IssuesTroubleBanner
              trouble={trouble}
              subject="issue"
              admin={isAdmin}
              refreshRefused={refresh.isError}
            />
          )
          : null}
        <IssueWorkBanner
          issueId={issueId}
          issueUrl={row.safeUrl}
          isAdmin={isAdmin}
          onStartAgain={() => openDialog("start")}
        />
        <StartWorkNotices
          number={number}
          started={started}
          refusal={status === "inProgress" ? null : refusal}
          onDismiss={() => setRefusal(null)}
        />
        <div className="flex min-w-0 flex-col gap-2">
          <h1 className="m-0 pt-2 text-3xl leading-9 font-semibold tracking-tight wrap-anywhere text-foreground">
            {number === null ? snapshot.title : `#${number} ${snapshot.title}`}
          </h1>
          <p className="m-0 text-sm text-subtle">
            {snapshot.repository} · {translate(
              (closed ? "issues.page.closed" : "issues.page.open") as never,
            )} ·{" "}
            <InlineLink
              href={row.safeUrl}
              target="_blank"
              rel="noreferrer"
              aria-label={translate("issues.row.openNamed" as never, {
                title: number === null
                  ? snapshot.title
                  : `#${number} ${snapshot.title}`,
              })}
            >
              {translate("issues.row.open" as never)}
              <span aria-hidden="true">↗</span>
            </InlineLink>
          </p>
        </div>
        {phone ? card : null}
        <IssueWork
          delivery={row.delivery ?? null}
          issueId={issueId}
          issueNumber={number}
          issueUrl={row.safeUrl}
          canWrite={access.data?.role === "admin" ||
            access.data?.role === "developer"}
          cardReasons={cardReasons}
          reasonSentence={(code) => reasonSentence(row, code, translate)}
        />
        {description.body !== ""
          ? (
            <div
              className="flex min-w-0 max-w-[72ch] flex-col gap-2"
              data-testid="issue-description"
            >
              <IssueDescription text={description.body} />
              {description.truncated
                ? (
                  <p className="m-0 text-sm text-subtle">
                    {translate("issues.page.partial" as never)} ·{" "}
                    <InlineLink
                      href={row.safeUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {translate("issues.page.readAll" as never)}
                      <span aria-hidden="true">↗</span>
                    </InlineLink>
                  </p>
                )
                : null}
            </div>
          )
          : null}
        {hasRelations || links.incomplete
          ? (
            <div className="flex min-w-0 flex-col gap-2">
              {links.dependencies.length > 0
                ? (
                  <>
                    <h2 className="m-0 text-base font-semibold">
                      {translate("issues.page.dependsOn" as never)}
                    </h2>
                    <DetailList>
                      {links.dependencies.map((dependency) => {
                        const reference =
                          `${dependency.repository}#${dependency.number}`;
                        return (
                          <DetailItem
                            key={reference}
                            title={
                              <InlineLink
                                href={`https://github.com/${dependency.repository}/issues/${dependency.number}`}
                                target="_blank"
                                rel="noreferrer"
                                aria-label={translate(
                                  "issues.dependency.openNamed" as never,
                                  { reference },
                                )}
                              >
                                {reference}
                                <span aria-hidden="true">↗</span>
                              </InlineLink>
                            }
                            action={
                              <ToneBadge
                                tone={DEPENDENCY_TONE[dependency.state]}
                              >
                                {translate(
                                  `issues.dependency.${dependency.state}` as never,
                                )}
                              </ToneBadge>
                            }
                          />
                        );
                      })}
                    </DetailList>
                  </>
                )
                : null}
              {links.parent !== null || links.subIssues > 0
                ? (
                  <p className="m-0 text-sm text-subtle">
                    {[
                      links.parent
                        ? translate("issues.page.parent" as never, {
                          reference:
                            `${links.parent.repository}#${links.parent.number}`,
                        })
                        : null,
                      links.subIssues > 0
                        ? translate("issues.page.subIssues" as never, {
                          count: links.subIssues,
                        })
                        : null,
                    ].filter(Boolean).join(" · ")}
                  </p>
                )
                : null}
              {links.incomplete
                ? (
                  <Notice
                    tone="warning"
                    action={
                      <Button
                        className="pointer-coarse:h-11"
                        variant="outline"
                        onClick={() => check.mutate()}
                      >
                        {translate("issues.card.checkAgain" as never)}
                      </Button>
                    }
                  >
                    {translate("issues.page.linksIncomplete" as never)}
                  </Notice>
                )
                : null}
            </div>
          )
          : null}
      </div>
      {dialog !== null
        ? (
          <StartWorkDialog
            intent={dialog}
            row={row}
            policyRevision={policyRevision}
            repositoryId={source?.repositoryId ?? null}
            sourcePreset={sourcePreset}
            onClose={() => {
              setDialog(null);
              focusAfterPaint(() => opener.current);
            }}
            onDone={() => {
              setDialog(null);
              focusAfterPaint(() =>
                document.querySelector<HTMLElement>("[data-start-notice]")
              );
              setRefusal(null);
              setStarted(true);
            }}
            onRefused={(why) => {
              setDialog(null);
              focusAfterPaint(() =>
                document.querySelector<HTMLElement>("[data-start-notice]")
              );
              setStarted(false);
              setRefusal(why);
            }}
          />
        )
        : null}
    </>
  );
}
