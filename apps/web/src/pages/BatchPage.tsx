import { useState } from "react";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
} from "@/components/ui/empty";
import { InlineLink } from "@/components/ui/inline-link";
import { RadioGroup } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Notice, PageTitle } from "../components/page-layout.tsx";
import type { BatchIssueResponse, BatchResponse } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  batchQueryOptions,
  effectiveAccessQueryOptions,
  externalTicketQueryOptions,
} from "../api/query.ts";
import { failureStatus } from "../app/async-state.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useSession } from "../app/session-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import { reasonSentence } from "./IssuesList.tsx";
import { issueNumber, type IssueRow, issueSnapshot } from "./issue-state.ts";
import {
  type BannerAction,
  type BannerFacts,
  bannerFor,
  currentIssue,
  dollars,
  headerButtons,
  issueBadgeFor,
  lastWorkedOn,
  meters,
  stateBadgeFor,
  stopChoices,
  tableIssues,
  timeAgo,
  type WaitingFacts,
  waitingNames,
  waitingView,
} from "./batches/batch-display.ts";
import {
  type ControlRefusal,
  controlRefusal,
} from "./batches/batch-refusal.ts";
import { say } from "./batches/say.ts";
import { presetCopy } from "./task-composer-labels.ts";
import { BatchBreadcrumbs } from "./batches/BatchBreadcrumbs.tsx";
import { useBatchLookups } from "./batches/use-batch-lookups.ts";
import {
  ChoiceRadio,
  ConfirmDialog,
  TouchButton,
  UsageMeter,
} from "./batches/batch-parts.tsx";
import { ToneBadge } from "@/components/tone-badge";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

const BATCHES_PATH = "/tasks/issues/batches";
const NEW_BATCH_PATH = "/tasks/issues/batches/new";

type Control = "pause" | "resume" | "startNext" | "finish";

export function BatchPage({ batchId }: { batchId: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale } = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const phone = useShellViewport() === "phone";
  const lookups = useBatchLookups();
  const readerPrincipalId = useSession().identity?.principalId ?? null;

  const options = batchQueryOptions(api, scope, batchId);
  const query = useQuery(options);
  const batch = query.data;

  const tickets = useQueries({
    queries: (batch?.issues ?? []).map((issue) =>
      externalTicketQueryOptions(api, scope, issue.externalTicketId)
    ),
  });
  const ticketOf = (issue: BatchIssueResponse): IssueRow | null => {
    const index = (batch?.issues ?? []).findIndex((item) =>
      item.id === issue.id
    );
    return (tickets[index]?.data as IssueRow | undefined) ?? null;
  };
  const numberOf = (issue: BatchIssueResponse): string | null => {
    const row = ticketOf(issue);
    const number = row === null ? null : issueNumber(row);
    return number === null ? null : String(number);
  };
  const taskOf = (issue: BatchIssueResponse): string | null => {
    const ids = ticketOf(issue)?.linkedTaskIds ?? [];
    return ids.length === 0 ? null : ids[ids.length - 1]!;
  };

  const [notice, setNotice] = useState<ControlRefusal | null>(null);
  const [stopOpen, setStopOpen] = useState(false);
  const [stopChoice, setStopChoice] = useState<"after" | "cancel">("after");
  const [cancelNowOpen, setCancelNowOpen] = useState(false);
  const [resumedWithoutAgents, setResumedWithoutAgents] = useState(false);
  const access = useQuery(effectiveAccessQueryOptions(api, scope));

  const settle = (next: BatchResponse) => {
    queryClient.setQueryData(options.queryKey, next);
    void queryClient.invalidateQueries({ queryKey: ["protected"] });
    setNotice(null);
  };
  const refused = (error: unknown) => {
    setNotice(controlRefusal(error));
    void query.refetch();
  };
  const control = useMutation({
    mutationKey: ["batches.control"],
    mutationFn: async (action: Control) => {
      const result = await api.batches.control({
        organizationId: scope.organizationId as string,
        id: batchId,
        action,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: settle,
    onError: refused,
  });
  const stop = useMutation({
    mutationKey: ["batches.stop"],
    mutationFn: async (cancelCurrent: boolean) => {
      const result = await api.batches.stop({
        organizationId: scope.organizationId as string,
        id: batchId,
        cancelCurrent,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: (next) => {
      settle(next);
      setStopOpen(false);
      setCancelNowOpen(false);
    },
    onError: (error) => {
      refused(error);
      setStopOpen(false);
      setCancelNowOpen(false);
    },
  });
  const busy = control.isPending || stop.isPending;

  const back = (
    <TouchButton
      variant="outline"
      onClick={() =>
        void navigate({ to: BATCHES_PATH, search: { repository: undefined } })}
    >
      {translate("batches.page.back" as never)}
    </TouchButton>
  );

  if (query.isPending) {
    return (
      <>
        <ShellActiveNavigation id="work" />
        <LoadingArea page>
          <div
            className="flex flex-col gap-6"
            aria-busy="true"
            data-testid="batch-page-loading"
          >
            <Skeleton className="h-5 w-1/2" />
            <Skeleton className="h-24 w-full" />
            <div className="grid gap-4 md:grid-cols-3">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
            {[0, 1, 2].map((index) => (
              <Skeleton key={index} className="h-9 w-full" />
            ))}
          </div>
        </LoadingArea>
      </>
    );
  }
  if (query.isError || batch === undefined) {
    const notFound = failureStatus(query.error) === 404;
    return (
      <>
        <ShellActiveNavigation id="work" />
        {notFound
          ? (
            <BatchBreadcrumbs
              current={translate("batches.page.notFoundTitle" as never)}
            />
          )
          : null}
        {notFound
          ? (
            <Empty
              data-state="empty"
              data-testid="batch-not-found"
              className="gap-4 p-8 font-sans text-foreground"
            >
              <EmptyHeader>
                <h1 className="m-0 text-lg font-medium tracking-tight">
                  {translate("batches.page.notFoundTitle" as never)}
                </h1>
                <EmptyDescription>
                  {translate("batches.page.notFound" as never)}
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>{back}</EmptyContent>
            </Empty>
          )
          : (
            <LoadFailed
              error={query.error}
              headingLevel={1}
              title={translate("batches.page.error" as never)}
              action={
                <TouchButton
                  variant="outline"
                  onClick={() => void query.refetch()}
                >
                  {translate("batches.retry" as never)}
                </TouchButton>
              }
            />
          )}
      </>
    );
  }

  const repository = lookups.repositoryName(batch.repositoryId) ?? "—";
  const someone = translate("batches.someone" as never);
  const current = currentIssue(batch);
  const last = lastWorkedOn(batch);
  const number = (found: typeof current) =>
    found === null ? null : numberOf(found.row);
  const stopped = batch.state === "stopped";
  const paused = batch.state === "paused";
  const who = stopped
    ? lookups.personName(batch.stoppedBy) ?? someone
    : paused
    ? lookups.personName(batch.pausedBy) ?? someone
    : lookups.personName(batch.startedBy) ?? someone;
  const whenIso = stopped || batch.state === "finished"
    ? batch.finishedAt
    : batch.pausedAt;
  const waitingFor = waitingView(batch, readerPrincipalId);
  const waiting: WaitingFacts | null = waitingFor === null ? null : {
    view: waitingFor,
    ago: timeAgo(waitingFor.since, Date.now(), locale),
    names: waitingNames(
      waitingFor,
      translate("batches.waitingOn.you" as never),
      locale,
    ),
  };
  const stateBadge = stateBadgeFor(batch, waitingFor);
  const workflowSentence = translate("batches.page.workflow" as never, {
    name: "%%name%%",
  }).split("%%name%%");
  const workflowName = batch.presetId === null
    ? translate("batches.page.workflowNone" as never)
    : presetCopy(translate, batch.presetId).title;
  const facts: BannerFacts = {
    workflow: workflowName,
    repository,
    currentNumber: number(current),
    lastNumber: number(last),
    who,
    when: whenIso === null ? "" : lookups.time(whenIso),
    spent: lookups.money(dollars(batch.spentUsd)),
    limit: batch.maxSpendUsd === null
      ? ""
      : lookups.money(dollars(batch.maxSpendUsd)),
    waiting,
    isAdmin: access.data?.role === "admin",
    resumedWithoutAgents,
  };
  const banner = bannerFor(batch, facts);
  const reading = meters(batch);
  const rows = tableIssues(batch);
  const currentTask = waitingFor?.taskId ??
    (current === null ? null : taskOf(current.row));

  const openTask = (taskId: string | null) =>
    taskId === null
      ? undefined
      : () => void navigate({ to: "/tasks/$taskId", params: { taskId } });

  const actionButton = (action: BannerAction) => {
    switch (action) {
      case "openTask":
        return currentTask === null ? null : (
          <TouchButton
            key={action}
            variant={waitingFor !== null && batch.state === "running"
              ? "default"
              : "outline"}
            onClick={openTask(currentTask)}
          >
            {translate("batches.action.openTask" as never)}
          </TouchButton>
        );
      case "finishHere":
        return lookups.canControl
          ? (
            <TouchButton
              key={action}
              variant="outline"
              disabled={busy}
              onClick={() => control.mutate("finish")}
            >
              {translate("batches.action.finishHere" as never)}
            </TouchButton>
          )
          : null;
      case "startNext":
        return lookups.canControl
          ? (
            <TouchButton
              key={action}
              variant="default"
              disabled={busy}
              onClick={() => control.mutate("startNext")}
            >
              {translate("batches.action.startNext" as never)}
            </TouchButton>
          )
          : null;
      case "resume":
        return lookups.canControl
          ? (
            <TouchButton
              key={action}
              variant="default"
              disabled={busy}
              onClick={() => {
                const waitedForAgents =
                  batch.pauseReason === "default_agents_required";
                control.mutate("resume", {
                  onSuccess: () => setResumedWithoutAgents(waitedForAgents),
                });
              }}
            >
              {translate("batches.action.resume" as never)}
            </TouchButton>
          )
          : null;
      case "setDefaultAgents":
        return (
          <InlineLink
            key={action}
            className="self-center"
            href="/settings/organization/default-agents"
          >
            {translate("batches.action.setDefaultAgents" as never)}
          </InlineLink>
        );
      case "startAnother":
        return lookups.canControl
          ? (
            <TouchButton
              key={action}
              variant="default"
              onClick={() =>
                void navigate({
                  to: NEW_BATCH_PATH,
                  search: { repository: batch.repositoryId },
                })}
            >
              {translate("batches.action.startAnother" as never)}
            </TouchButton>
          )
          : null;
    }
  };
  const bannerButtons = banner.actions.map(actionButton).filter(Boolean);

  const headerAction = (button: ReturnType<typeof headerButtons>[number]) => {
    if (!lookups.canControl) return null;
    switch (button) {
      case "pause":
        return (
          <TouchButton
            key={button}
            variant="outline"
            disabled={busy}
            title={translate("batches.button.pauseTip" as never)}
            onClick={() => control.mutate("pause")}
          >
            {translate("batches.button.pause" as never)}
          </TouchButton>
        );
      case "stop":
        return (
          <TouchButton
            key={button}
            variant="destructive"
            disabled={busy}
            onClick={() => {
              setStopChoice("after");
              setStopOpen(true);
            }}
          >
            {translate("batches.button.stop" as never)}
          </TouchButton>
        );
      case "cancelNow":
        return (
          <TouchButton
            key={button}
            variant="destructive"
            disabled={busy}
            onClick={() => setCancelNowOpen(true)}
          >
            {translate("batches.button.cancelNow" as never, {
              number: facts.currentNumber ?? "",
            })}
          </TouchButton>
        );
    }
  };
  const headerNodes = headerButtons(batch).map(headerAction).filter(Boolean);

  const headerRow = (
    <div className="flex flex-wrap items-center gap-2">{headerNodes}</div>
  );
  const meterBlock = (
    kind: "issues" | "time" | "spend",
    label: string,
    help: string,
    valueText: string,
    value: number,
    limit: number,
    state: "ok" | "warning",
  ) => (
    <div
      className="flex flex-col gap-2"
      data-testid={`batch-meter-${kind}`}
    >
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-sm font-medium">{valueText}</span>
      <UsageMeter
        label={label}
        value={value}
        limit={limit}
        valueText={valueText}
        state={state}
      />
      <span className="text-xs text-muted-foreground">{help}</span>
    </div>
  );
  const spendText = reading.spend.over === null
    ? translate("batches.meter.of" as never, {
      value: lookups.money(reading.spend.value),
      limit: lookups.money(reading.spend.limit),
    })
    : translate("batches.meter.over" as never, {
      value: lookups.money(reading.spend.value),
      limit: lookups.money(reading.spend.limit),
      over: lookups.money(reading.spend.over),
    });

  const issueLink = (issue: BatchIssueResponse) => {
    const row = ticketOf(issue);
    const n = numberOf(issue);
    const title = row === null ? "" : issueSnapshot(row).title;
    const link = (
      <InlineLink
        href={`/tasks/issues/${issue.externalTicketId}`}
        onClick={(event) => {
          event.preventDefault();
          void navigate({
            to: "/tasks/issues/$issueId",
            params: { issueId: issue.externalTicketId },
          });
        }}
      >
        {[n === null ? null : `#${n}`, title].filter(Boolean).join(" ")}
      </InlineLink>
    );
    return link;
  };
  const passedOverReason = (issue: BatchIssueResponse): string | null => {
    const row = ticketOf(issue);
    return issue.state === "passed_over" && row !== null &&
        issue.reason !== null
      ? reasonSentence(row, issue.reason, translate)
      : null;
  };
  const issueCell = (issue: BatchIssueResponse) => {
    const reason = passedOverReason(issue);
    return reason === null ? issueLink(issue) : (
      <div className="flex flex-col">
        {issueLink(issue)}
        <span className="text-xs text-muted-foreground">{reason}</span>
      </div>
    );
  };
  const costCell = (issue: BatchIssueResponse) =>
    issue.state === "passed_over"
      ? ""
      : issue.state === "started"
      ? translate("batches.issues.cost.soFar" as never, {
        amount: lookups.money(dollars(issue.costUsd)),
      })
      : lookups.money(dollars(issue.costUsd));
  const taskButton = (issue: BatchIssueResponse) => {
    const taskId = taskOf(issue);
    return taskId === null || issue.state === "passed_over"
      ? null
      : (
        <TouchButton variant="outline" onClick={openTask(taskId)}>
          {translate("batches.action.openTask" as never)}
        </TouchButton>
      );
  };
  const issueBadge = (issue: BatchIssueResponse) => {
    const badge = issueBadgeFor(issue.state, waitingFor !== null);
    return (
      <ToneBadge tone={badge.tone}>{translate(badge.key as never)}</ToneBadge>
    );
  };

  type TableRow = { issue: BatchIssueResponse; position: number | null };
  const tableRows: TableRow[] = [
    ...rows.numbered.map(({ row, position }) => ({ issue: row, position })),
    ...rows.passedOver.map((issue) => ({ issue, position: null })),
  ];
  const merged = rows.numbered.filter(({ row }) => row.state === "merged")
    .length;

  const mode = translate(
    (batch.continueMode === "carry_on"
      ? "batches.page.mode.carryOn"
      : "batches.page.mode.askFirst") as never,
  );

  return (
    <>
      <ShellActiveNavigation id="work" />
      <BatchBreadcrumbs
        current={translate("batches.page.title" as never, { repository })}
      />
      {headerNodes.length > 0 && !phone
        ? <ShellSlot name="actions">{headerRow}</ShellSlot>
        : null}
      <div className="flex flex-col gap-6" data-testid="batch-page">
        <PageTitle
          title={
            <>
              {translate("batches.page.title" as never, { repository })}{" "}
              <ToneBadge tone={stateBadge.tone}>
                {translate(stateBadge.key as never)}
              </ToneBadge>
            </>
          }
          subtitle={
            <div className="flex flex-col gap-2">
              <p className="m-0 text-sm text-muted-foreground">
                {translate("batches.page.subtitle" as never, {
                  name: lookups.personName(batch.startedBy) ?? someone,
                  time: lookups.time(batch.startedAt),
                  mode,
                })}
              </p>
              {batch.presetId === null ? null : (
                <p
                  className="m-0 text-sm text-muted-foreground"
                  data-testid="batch-workflow"
                >
                  {workflowSentence[0]}
                  <InlineLink
                    href={`/library/built-in/${batch.presetId}`}
                    onClick={(event) => {
                      event.preventDefault();
                      void navigate({
                        to: "/library/built-in/$presetId",
                        params: { presetId: batch.presetId as string },
                      });
                    }}
                  >
                    {workflowName}
                  </InlineLink>
                  {workflowSentence[1]}
                </p>
              )}
            </div>
          }
          actions={headerNodes.length === 0 || !phone ? null : headerRow}
        />
        {notice === null ? null : (
          <Notice
            tone="error"
            action={
              <Button
                variant="ghost"
                size="sm"
                className="pointer-coarse:h-11"
                onClick={() => setNotice(null)}
              >
                {translate("core.actions.dismiss" as never)}
              </Button>
            }
          >
            {translate(
              (notice === "conflict"
                ? "batches.page.conflict"
                : notice === "notAllowed"
                ? "batches.start.error.forbidden"
                : "batches.page.actionFailed") as never,
            )}
          </Notice>
        )}
        <Notice
          tone={banner.tone === "neutral" ? "information" : banner.tone}
          action={bannerButtons.length === 0 ? undefined : bannerButtons}
          data-testid="batch-banner"
        >
          <div className="flex flex-col">
            <span className="font-medium text-foreground">
              {say(translate, banner.title)}
            </span>
            <span className="text-muted-foreground">
              {say(translate, banner.body)}
            </span>
            {banner.extra === undefined ? null : (
              <span
                className="text-muted-foreground"
                data-testid="batch-banner-waiting"
              >
                {say(translate, banner.extra)}
              </span>
            )}
          </div>
        </Notice>
        <div className="grid gap-4 md:grid-cols-3">
          {meterBlock(
            "issues",
            translate("batches.meter.issues.label" as never),
            translate("batches.meter.issues.help" as never),
            translate("batches.meter.of" as never, {
              value: reading.issues.value,
              limit: reading.issues.limit,
            }),
            reading.issues.value,
            reading.issues.limit,
            reading.issues.state,
          )}
          {meterBlock(
            "time",
            translate("batches.meter.time.label" as never),
            translate("batches.meter.time.help" as never),
            translate("batches.meter.of" as never, {
              value: lookups.duration(reading.time.value),
              limit: lookups.duration(reading.time.limit),
            }),
            reading.time.value,
            reading.time.limit,
            reading.time.state,
          )}
          {batch.maxSpendUsd === null
            ? (
              <div
                className="flex flex-col gap-2"
                data-testid="batch-meter-spend"
              >
                <span className="text-xs text-muted-foreground">
                  {translate("batches.meter.spend.label" as never)}
                </span>
                <span className="text-sm font-medium">
                  {lookups.money(reading.spend.value)}
                </span>
                <span className="text-xs text-muted-foreground">
                  {translate("batches.meter.spend.noLimit" as never)}
                </span>
              </div>
            )
            : meterBlock(
              "spend",
              translate("batches.meter.spend.label" as never),
              translate("batches.meter.spend.help" as never),
              spendText,
              reading.spend.value,
              reading.spend.limit,
              reading.spend.state,
            )}
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="m-0 text-base font-medium">
              {translate("batches.issues.heading" as never)}
            </h2>
            <p className="m-0 text-sm text-muted-foreground">
              {translate("batches.issues.summary" as never, {
                merged,
                passed: rows.passedOver.length,
              })}
            </p>
          </div>
          {tableRows.length === 0
            ? (
              <p className="m-0 text-sm text-muted-foreground">
                {translate("batches.issues.empty" as never)}
              </p>
            )
            : phone
            ? (
              <div
                className="flex flex-col divide-y border-y"
                role="list"
                aria-label={translate("batches.issues.caption" as never)}
              >
                {tableRows.map(({ issue, position }) => (
                  <div
                    key={issue.id}
                    role="listitem"
                    data-selected={issue.state === "started"
                      ? "true"
                      : undefined}
                    className="flex flex-col gap-2 px-2 py-3 data-selected:bg-muted"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="min-w-0 text-sm break-words">
                        {issueLink(issue)}
                      </span>
                      {issueBadge(issue)}
                    </div>
                    <div className="flex flex-col items-start gap-1">
                      {passedOverReason(issue) === null
                        ? null
                        : (
                          <span className="text-xs text-muted-foreground">
                            {passedOverReason(issue)}
                          </span>
                        )}
                      <span className="text-xs text-muted-foreground">
                        {[
                          position === null ? null : `${position}`,
                          issue.startedAt === null
                            ? null
                            : lookups.time(issue.startedAt),
                          costCell(issue),
                        ].filter(Boolean).join(" · ")}
                      </span>
                      {taskButton(issue)}
                    </div>
                  </div>
                ))}
              </div>
            )
            : (
              <table className="w-full border-collapse text-sm">
                <caption className="sr-only">
                  {translate("batches.issues.caption" as never)}
                </caption>
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th scope="col" className="w-14 px-2 py-2 font-medium">
                      {translate("batches.issues.col.position" as never)}
                    </th>
                    <th scope="col" className="px-2 py-2 font-medium">
                      {translate("batches.issues.col.issue" as never)}
                    </th>
                    <th scope="col" className="w-32 px-2 py-2 font-medium">
                      {translate("batches.issues.col.state" as never)}
                    </th>
                    <th scope="col" className="w-44 px-2 py-2 font-medium">
                      {translate("batches.issues.col.started" as never)}
                    </th>
                    <th
                      scope="col"
                      className="w-36 px-2 py-2 text-right font-medium"
                    >
                      {translate("batches.issues.col.cost" as never)}
                    </th>
                    <th scope="col" className="w-32 px-2 py-2 text-right">
                      <span className="sr-only">
                        {translate("batches.action.openTask" as never)}
                      </span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {tableRows.map(({ issue, position }) => (
                    <tr
                      key={issue.id}
                      data-batch-issue={issue.id}
                      data-selected={issue.state === "started"
                        ? "true"
                        : undefined}
                      className="border-b data-selected:bg-muted"
                    >
                      <td className="px-2 py-3 align-top">
                        {position === null ? "" : position}
                      </td>
                      <td className="px-2 py-3 align-top">
                        {issueCell(issue)}
                      </td>
                      <td className="px-2 py-3 align-top">
                        {issueBadge(issue)}
                      </td>
                      <td className="px-2 py-3 align-top">
                        {issue.startedAt === null
                          ? ""
                          : lookups.time(issue.startedAt)}
                      </td>
                      <td className="px-2 py-3 text-right align-top">
                        {costCell(issue)}
                      </td>
                      <td className="px-2 py-3 text-right align-top">
                        {taskButton(issue)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
        </div>
      </div>
      <ConfirmDialog
        open={stopOpen}
        pending={stop.isPending}
        onDismiss={() => setStopOpen(false)}
        title={translate("batches.stop.title" as never)}
        cancelAction={
          <TouchButton
            variant="outline"
            disabled={stop.isPending}
            onClick={() => setStopOpen(false)}
          >
            {translate("batches.stop.keep" as never)}
          </TouchButton>
        }
        confirmAction={
          <TouchButton
            variant="destructive"
            disabled={stop.isPending}
            aria-busy={stop.isPending || undefined}
            onClick={() =>
              stop.mutate(
                stopChoices(batch) === "choice" && stopChoice === "cancel",
              )}
          >
            {translate("batches.stop.confirm" as never)}
          </TouchButton>
        }
      >
        {stopChoices(batch) === "choice"
          ? (
            <div className="flex flex-col gap-2">
              <p className="m-0">{translate("batches.stop.body" as never)}</p>
              <RadioGroup
                className="gap-2"
                name="batch-stop-choice"
                value={stopChoice}
                onValueChange={(value) =>
                  setStopChoice(value === "cancel" ? "cancel" : "after")}
                aria-label={translate("batches.stop.title" as never)}
              >
                <ChoiceRadio
                  value="after"
                  title={translate("batches.stop.after" as never, {
                    number: facts.currentNumber ?? "",
                  })}
                  description={translate("batches.stop.afterHelp" as never, {
                    number: facts.currentNumber ?? "",
                  })}
                />
                <ChoiceRadio
                  value="cancel"
                  title={translate("batches.stop.cancel" as never, {
                    number: facts.currentNumber ?? "",
                  })}
                  description={translate("batches.stop.cancelHelp" as never, {
                    number: facts.currentNumber ?? "",
                  })}
                />
              </RadioGroup>
            </div>
          )
          : <p className="m-0">{translate("batches.stop.nothing" as never)}</p>}
      </ConfirmDialog>
      <ConfirmDialog
        open={cancelNowOpen}
        pending={stop.isPending}
        onDismiss={() => setCancelNowOpen(false)}
        title={translate("batches.cancelNow.title" as never, {
          number: facts.currentNumber ?? "",
        })}
        cancelAction={
          <TouchButton
            variant="outline"
            disabled={stop.isPending}
            onClick={() => setCancelNowOpen(false)}
          >
            {translate("batches.cancelNow.keep" as never)}
          </TouchButton>
        }
        confirmAction={
          <TouchButton
            variant="destructive"
            disabled={stop.isPending}
            aria-busy={stop.isPending || undefined}
            onClick={() => stop.mutate(true)}
          >
            {translate("batches.cancelNow.confirm" as never, {
              number: facts.currentNumber ?? "",
            })}
          </TouchButton>
        }
      >
        <p className="m-0">{translate("batches.cancelNow.body" as never)}</p>
      </ConfirmDialog>
    </>
  );
}
