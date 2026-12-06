import { type ReactNode, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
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
import { ISSUES_HOME, WORK_HOME } from "../shell/breadcrumb-paths.ts";
import { ShellSlot } from "../shell/shell-slots.tsx";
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
  type ListedStatus,
  reasonAction,
  shownStatus,
  startOffer,
  troubleOf,
  unreadableOf,
} from "./issue-state.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

const BADGE_TONE = {
  canStart: "success",
  waiting: "warning",
  cannotStart: "neutral",
  inProgress: "information",
  waitingToStart: "warning",
  paused: "danger",
  closed: "neutral",
  repositoryOff: "neutral",
  unknown: "neutral",
  needsAnswer: "warning",
  stopped: "warning",
  deliveryPaused: "warning",
} as const satisfies Record<
  ListedStatus,
  "neutral" | "success" | "warning" | "danger" | "information"
>;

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
    <UI.Inline gap="compact">
      <UI.Button variant="secondary" disabled={disabled} onClick={onClick}>
        {children}
      </UI.Button>
    </UI.Inline>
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
            void navigate({ to: "/issues", search: { choose: true } })}
        >
          {translate("issues.choose.title" as never)}
        </ReasonButton>
      )
      : (
        <UI.Text variant="muted">
          {translate("issues.next.askAdmin" as never)}
        </UI.Text>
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
        <UI.Text variant="muted">
          {translate("issues.next.askAdminDefaultAgents" as never)}
        </UI.Text>
      );
  }
  if (action.kind === "askAdmin") {
    return (
      <UI.Text variant="muted">
        {translate("issues.next.askAdmin" as never)}
      </UI.Text>
    );
  }
  if (action.kind === "github") {
    return (
      <UI.Link
        href={row.safeUrl}
        variant="quiet"
        target="_blank"
        rel="noreferrer"
      >
        {translate(`issues.next.${action.label}` as never)}
        <span aria-hidden="true">↗</span>
      </UI.Link>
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

/**
 * One issue: what it says, what it depends on and, in the side card, whether
 * Bakery can start it and why not. The card holds the answer and the button, so
 * on a phone it comes first.
 */
export function IssuePage({ issueId }: { readonly issueId: string }) {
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
    // An address that is not an issue id is not asked about: it is "not found".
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
  // The control that opened the confirmation, so focus can return to it.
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

  const refused = ticket.isError && refuses(ticket.error);
  const notFound = !wellFormed ||
    (!refused && ticket.isError && failureStatus(ticket.error) === 404);
  const back = (
    <UI.Link
      href="/issues"
      variant="back"
      onClick={(event) => {
        event.preventDefault();
        void navigate({ to: "/issues", search: { choose: undefined } });
      }}
    >
      {translate("issues.back" as never)}
    </UI.Link>
  );

  if (ticket.isPending && wellFormed) {
    return (
      <>
        <UI.Stack gap="standard">
          <UI.Heading level="page">
            {translate("issues.title" as never)}
          </UI.Heading>
          {back}
          <LoadingArea page>
            <UI.Stack gap="standard" aria-busy="true">
              <UI.Text variant="muted" role="status">
                {translate("issues.loading" as never)}
              </UI.Text>
              <UI.Skeleton shape="row" />
              <UI.Skeleton shape="surface" />
            </UI.Stack>
          </LoadingArea>
        </UI.Stack>
      </>
    );
  }
  if (ticket.isError || row === undefined) {
    return (
      <>
        <UI.Stack gap="standard">
          <UI.Heading level="page">
            {translate("issues.title" as never)}
          </UI.Heading>
          {notFound || refused ? null : back}
          {refused
            ? <NoAccess page={translate("issues.title" as never)} />
            : notFound
            ? (
              <UI.AlertBanner
                tone="information"
                action={
                  <UI.Button
                    variant="secondary"
                    onClick={() =>
                      void navigate(leaveDeadEnd({
                        to: "/issues",
                        search: { choose: undefined },
                      }))}
                  >
                    {translate("issues.back" as never)}
                  </UI.Button>
                }
              >
                {translate("issues.notFound" as never)}
              </UI.AlertBanner>
            )
            : (
              <LoadFailed
                error={ticket.error}
                title={translate("issues.error.title" as never)}
                description={translate("issues.error.description" as never)}
                action={
                  <UI.Button
                    variant="secondary"
                    onClick={() => void ticket.refetch()}
                  >
                    {translate("issues.retry" as never)}
                  </UI.Button>
                }
              />
            )}
        </UI.Stack>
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
  // The reason line the card shows when no check names one itself.
  const cardReasonLine = failing.length === 0 && status !== "canStart" &&
      status !== "closed" && status !== "waitingToStart" && reason !== null
    ? reason
    : null;
  // Every reason the card already says, so Bakery's work does not say it again.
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
      <UI.Button
        variant="secondary"
        disabled={refresh.isPending || offline}
        onClick={() => refresh.mutate()}
      >
        {translate("issues.refresh" as never)}
      </UI.Button>
    )
    : null;
  const canAsk = !offline && !check.isPending && policyRevision !== null &&
    !closed;
  // A refused start because the issue changed leaves nothing started and the
  // buttons off until the person reloads and reviews it.
  const startLocked = refusal === "changed";
  const waitingOn = (() => {
    const open = links.dependencies.filter((dependency) =>
      dependency.state === "open" || dependency.state === "unknown"
    );
    return (open.length > 0 ? open : links.dependencies)
      .map((dependency) => `${dependency.repository}#${dependency.number}`)
      .join(", ");
  })();
  // The dependency is said once: by the line above when it is known by name
  // ("Bakery will start this when … is done", #61 revision 9), and by the Start
  // when ready note whether or not it is (revision 10). It is not said again
  // as "Depends on".
  const dependsOnSaid = (code: string) =>
    code === "predecessor_open" &&
    (waitingOn !== "" || offer === "startWhenReady");
  const hasRelations = links.dependencies.length > 0 || links.parent !== null ||
    links.subIssues > 0;

  const cardHeader = (
    <UI.Inline gap="compact">
      <UI.Heading level="section">
        {translate("issues.card.title" as never)}
      </UI.Heading>
      <UI.HelpTip label={translate("issues.card.title" as never)}>
        {translate("issues.card.help" as never)}
      </UI.HelpTip>
    </UI.Inline>
  );
  const cardContent = (
    <UI.Stack gap="standard">
      <UI.Stack gap="compact" aria-live="polite">
        <UI.Inline gap="compact">
          <UI.Badge tone={BADGE_TONE[shown]}>
            {translate(`issues.status.${shown}`)}
          </UI.Badge>
        </UI.Inline>
        {shown === "inProgress" && !lineShown
          ? <UI.Text>{translate("issues.line.inProgress" as never)}</UI.Text>
          : null}
        {status === "waitingToStart" && waitingOn !== ""
          ? (
            <UI.Text>
              {translate("issues.card.startsWhen" as never, {
                dependency: waitingOn,
              })}
            </UI.Text>
          )
          : null}
        {offer === "startWhenReady"
          ? (
            <UI.Text variant="muted">
              {translate("issues.card.startWhenReadyNote" as never)}
            </UI.Text>
          )
          : null}
        {failing.map((entry) => (
          <UI.Stack gap="compact" key={entry.id}>
            {dependsOnSaid(entry.reason) ? null : (
              <UI.Text>
                {reasonSentence(row, entry.reason, translate)}
              </UI.Text>
            )}
            <ReasonNext
              code={entry.reason}
              row={row}
              disabled={!canAsk}
              isAdmin={isAdmin}
              repositoryId={source?.repositoryId ?? null}
              onCheck={() => check.mutate()}
              onStart={() => openDialog("start")}
            />
          </UI.Stack>
        ))}
        {cardReasonLine !== null && !dependsOnSaid(cardReasonLine)
          ? <UI.Text>{reasonSentence(row, cardReasonLine, translate)}</UI.Text>
          : null}
        {status === "repositoryOff"
          ? (
            <UI.Stack gap="compact">
              <UI.Text>
                {translate("issues.card.repositoryOff" as never, {
                  repository: snapshot.repository,
                })}
              </UI.Text>
              <ReasonNext
                code="source_disabled"
                row={row}
                disabled={!canAsk}
                isAdmin={isAdmin}
                repositoryId={source?.repositoryId ?? null}
                onCheck={() => check.mutate()}
                onStart={() => openDialog("start")}
              />
            </UI.Stack>
          )
          : null}
      </UI.Stack>
      {offer !== "none"
        ? (
          <UI.Stack gap="compact">
            <UI.Inline gap="compact">
              <UI.Button
                variant="primary"
                disabled={startLocked}
                onClick={() => openDialog("start")}
              >
                {translate(
                  (offer === "start"
                    ? "issues.start.button"
                    : "issues.start.whenReady") as never,
                )}
              </UI.Button>
              {offer === "start"
                ? (
                  <>
                    <UI.Button
                      variant="secondary"
                      disabled={startLocked}
                      onClick={() => openDialog("plan")}
                    >
                      {translate("issues.start.planFirst" as never)}
                    </UI.Button>
                    <UI.HelpTip
                      label={translate("issues.start.planHelpLabel" as never)}
                    >
                      {translate("issues.start.planHelp" as never)}
                    </UI.HelpTip>
                  </>
                )
                : null}
            </UI.Inline>
            <UI.Text variant="caption">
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
            </UI.Text>
          </UI.Stack>
        )
        : offline
        ? (
          <UI.Text variant="caption">
            {translate("issues.card.offline" as never)}
          </UI.Text>
        )
        : null}
      {passing > 0
        ? (
          <UI.Stack gap="compact">
            <UI.Inline gap="compact">
              <UI.Text variant="muted">
                {translate("issues.card.passed" as never, {
                  count: passing,
                })}
              </UI.Text>
              <UI.Button
                variant="quiet"
                aria-expanded={showAll}
                onClick={() => setShowAll(!showAll)}
              >
                {translate(
                  (showAll
                    ? "issues.card.hide"
                    : "issues.card.showAll") as never,
                )}
              </UI.Button>
            </UI.Inline>
            {showAll
              ? checks.filter((entry) => entry.status === "pass").map((
                entry,
              ) => (
                <UI.Text variant="muted" key={entry.id}>
                  {translate(`issues.check.${entry.id}` as never)}
                </UI.Text>
              ))
              : null}
          </UI.Stack>
        )
        : null}
      {verdictHidden ? null : (
        <UI.Inline gap="compact">
          {checkedAge !== null
            ? (
              <UI.Text variant="muted">
                {checkedAge === "now"
                  ? translate("issues.card.checkedNow" as never)
                  : translate("issues.card.checked" as never, {
                    age: translate(`issues.age.${checkedAge.unit}` as never, {
                      count: checkedAge.count,
                    }),
                  })}
              </UI.Text>
            )
            : null}
          <UI.Button
            variant="quiet"
            disabled={!canAsk}
            aria-busy={check.isPending || undefined}
            onClick={() => check.mutate()}
          >
            {translate("issues.card.checkAgain" as never)}
          </UI.Button>
        </UI.Inline>
      )}
      {check.isError && !verdictHidden
        ? (
          <UI.InlineNotice tone="error">
            {translate("issues.card.checkFailed" as never)}
          </UI.InlineNotice>
        )
        : null}
    </UI.Stack>
  );
  const cardLoading = sources.isPending || access.isPending;
  const cardBody = cardLoading
    ? (
      <LoadingArea>
        <UI.Stack
          aria-busy="true"
          aria-label={translate("issues.card.loading")}
          data-testid="issue-card-loading"
          gap="compact"
          role="status"
        >
          <UI.Skeleton shape="row" />
          <UI.Skeleton shape="row" />
        </UI.Stack>
      </LoadingArea>
    )
    : cardContent;
  // On a phone the card is a plain section of the page at the page's own left
  // edge; beside the page it is the inspector column.
  const card = phone
    ? (
      <UI.Stack
        gap="standard"
        role="region"
        aria-label={translate("issues.card.title" as never)}
      >
        {cardHeader}
        {cardBody}
      </UI.Stack>
    )
    : (
      <UI.InspectorPanel
        label={translate("issues.card.title" as never)}
        variant="column"
        header={cardHeader}
      >
        {cardBody}
      </UI.InspectorPanel>
    );

  return (
    <>
      <ShellSlot name="breadcrumbs">
        <UI.Breadcrumbs
          aria-label={translate("shell.navigation.breadcrumb")}
          items={[
            {
              href: WORK_HOME,
              label: translate("shell.navigation.workspace"),
            },
            {
              href: ISSUES_HOME,
              label: translate("shell.navigation.issues"),
            },
            { label: number === null ? snapshot.title : `#${number}` },
          ]}
        />
      </ShellSlot>
      {phone ? null : <ShellSlot name="inspector">{card}</ShellSlot>}
      {headerRefresh !== null && !phone
        ? <ShellSlot name="actions">{headerRefresh}</ShellSlot>
        : null}
      <UI.Stack gap="spacious" data-testid="issue-page">
        {back}
        {headerRefresh !== null && phone
          ? <UI.Inline gap="compact">{headerRefresh}</UI.Inline>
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
          // Pressed twice, or by two people: the work is under way, which the
          // card now says; that is not a refusal to report.
          refusal={status === "inProgress" ? null : refusal}
          onDismiss={() => setRefusal(null)}
        />
        <UI.Stack gap="compact">
          <UI.Heading level="page">
            {number === null ? snapshot.title : `#${number} ${snapshot.title}`}
          </UI.Heading>
          <UI.Text variant="muted">
            {snapshot.repository} · {translate(
              (closed ? "issues.page.closed" : "issues.page.open") as never,
            )} ·{" "}
            <UI.Link
              href={row.safeUrl}
              variant="quiet"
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
            </UI.Link>
          </UI.Text>
        </UI.Stack>
        {phone ? card : null}
        <IssueWork
          delivery={row.delivery ?? null}
          issueId={issueId}
          issueNumber={number}
          issueUrl={row.safeUrl}
          canWrite={access.data?.role === "admin" ||
            access.data?.role === "developer"}
          // The card above already says why the issue waits; the row says it
          // only when its own reason differs (#61 revision 8).
          cardReasons={cardReasons}
          reasonSentence={(code) => reasonSentence(row, code, translate)}
        />
        {description.body !== ""
          ? (
            <UI.Stack gap="compact">
              {description.body.split(/\n{2,}/).map((paragraph, index) => (
                <UI.Text key={index}>{paragraph}</UI.Text>
              ))}
              {description.truncated
                ? (
                  <UI.Text variant="muted">
                    {translate("issues.page.partial" as never)} ·{" "}
                    <UI.Link
                      href={row.safeUrl}
                      variant="quiet"
                      target="_blank"
                      rel="noreferrer"
                    >
                      {translate("issues.page.readAll" as never)}
                      <span aria-hidden="true">↗</span>
                    </UI.Link>
                  </UI.Text>
                )
                : null}
            </UI.Stack>
          )
          : null}
        {hasRelations || links.incomplete
          ? (
            <UI.Stack gap="compact">
              {links.dependencies.length > 0
                ? (
                  <>
                    <UI.Heading level="section">
                      {translate("issues.page.dependsOn" as never)}
                    </UI.Heading>
                    <UI.DescriptionList>
                      {links.dependencies.map((dependency) => {
                        const reference =
                          `${dependency.repository}#${dependency.number}`;
                        return (
                          <UI.DescriptionItem
                            key={reference}
                            title={
                              <UI.Link
                                href={`https://github.com/${dependency.repository}/issues/${dependency.number}`}
                                variant="quiet"
                                target="_blank"
                                rel="noreferrer"
                                aria-label={translate(
                                  "issues.dependency.openNamed" as never,
                                  { reference },
                                )}
                              >
                                {reference}
                                <span aria-hidden="true">↗</span>
                              </UI.Link>
                            }
                            action={
                              <UI.Badge
                                tone={DEPENDENCY_TONE[dependency.state]}
                              >
                                {translate(
                                  `issues.dependency.${dependency.state}` as never,
                                )}
                              </UI.Badge>
                            }
                          />
                        );
                      })}
                    </UI.DescriptionList>
                  </>
                )
                : null}
              {links.parent !== null || links.subIssues > 0
                ? (
                  <UI.Text variant="muted">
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
                  </UI.Text>
                )
                : null}
              {links.incomplete
                ? (
                  <UI.InlineNotice
                    tone="warning"
                    action={
                      <UI.Button
                        variant="secondary"
                        onClick={() => check.mutate()}
                      >
                        {translate("issues.card.checkAgain" as never)}
                      </UI.Button>
                    }
                  >
                    {translate("issues.page.linksIncomplete" as never)}
                  </UI.InlineNotice>
                )
                : null}
            </UI.Stack>
          )
          : null}
      </UI.Stack>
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
              // Cancel or Escape: back to the button that opened it.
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
