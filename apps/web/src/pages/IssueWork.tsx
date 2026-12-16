import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InlineLink } from "@/components/ui/inline-link";
import { Skeleton } from "@/components/ui/skeleton";
import { DetailItem, DetailList, Notice } from "../components/page-layout.tsx";
import { ToneBadge } from "./issues/d-status-dot.tsx";
import { useBakeryApi } from "../api/context.tsx";
import type {
  TicketRequestViewResponse,
  TicketTaskLinkResponse,
} from "../api/client.ts";
import {
  openQuestionsQueryOptions,
  organizationMembersQueryOptions,
  pullRequestsQueryOptions,
  questionsQueryOptions,
  repositoryQueryOptions,
  runControlCapabilitiesQueryOptions,
  taskQueryOptions,
  ticketLinksByIssueQueryOptions,
  ticketRequestsQueryOptions,
} from "../api/query.ts";
import { failureStatus } from "../app/async-state.ts";
import { focusAfterPaint } from "../app/focus.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { useSession } from "../app/session-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ageOf } from "./issue-state.ts";
import { presetCopy } from "./task-composer-labels.ts";
import {
  currentRequest,
  noteView,
  overtakenByDelivery,
  PROGRESS_TONE,
  progressNext,
  progressReason,
  questionRow,
  type QuestionRowView,
  startedBy,
  STOP_POLL_MS,
  stoppableRunId,
  stoppableWithoutRun,
  stopsBeforeStart,
  waitsOnAnswer,
  workFinished,
  type WorkProgress,
  type WorkStartedBy,
} from "./issues/work-model.ts";
import { DeliveryLine } from "./issues/DeliveryLine.tsx";
import type { IssueDeliveryView } from "./issues/delivery-line.ts";
import { LoadingArea } from "../shell/offline-read.tsx";

function focusTestId(testId: string): void {
  focusAfterPaint(() =>
    document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  );
}

type Translate = ReturnType<typeof useI18n>["translate"];

function byKey(by: WorkStartedBy): string {
  if (by.kind === "member" && by.name !== null) return "named";
  if (by.kind === "memberAdopted" && by.name !== null) return "namedAdopted";
  return by.kind;
}

function ProgressBadge(
  { asking, overtaken, progress }: {
    readonly asking: boolean;
    readonly overtaken: "stopped" | "deliveryPaused" | null;
    readonly progress: WorkProgress;
  },
) {
  const { translate } = useI18n();
  if (asking) {
    return (
      <ToneBadge tone="warning">
        {translate("issues.work.progress.needsAnswer")}
      </ToneBadge>
    );
  }
  return overtaken === null
    ? (
      <ToneBadge tone={PROGRESS_TONE[progress]}>
        {translate(`issues.work.progress.${progress}`)}
      </ToneBadge>
    )
    : (
      <ToneBadge tone="warning">
        {translate(`issues.status.${overtaken}`)}
      </ToneBadge>
    );
}

function ago(at: string, translate: Translate): string {
  const age = ageOf(at, Date.now());
  if (age === null) return "";
  if (age === "now") return translate("issues.work.justNow" as never);
  return translate("issues.work.ago" as never, {
    age: translate(`issues.age.${age.unit}` as never, { count: age.count }),
  });
}

function PullRequests({ taskId }: { readonly taskId: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const pulls = useQuery({
    ...pullRequestsQueryOptions(api, scope, taskId),
    enabled: scope.organizationId !== null,
  });
  const items = pulls.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <>
      {items.map((pull) => (
        <div className="flex flex-wrap items-center gap-2" key={pull.id}>
          {pull.url.startsWith("https://")
            ? (
              <InlineLink
                href={pull.url}
                target="_blank"
                rel="noreferrer"
                aria-label={translate("issues.work.pullNamed" as never, {
                  number: pull.providerNumber,
                })}
              >
                #{pull.providerNumber}
                <span aria-hidden="true">↗</span>
              </InlineLink>
            )
            : <p className="m-0 text-sm">#{pull.providerNumber}</p>}
          <ToneBadge
            tone={pull.status === "merged"
              ? "success"
              : pull.status === "open"
              ? "information"
              : "neutral"}
          >
            {translate(`issues.work.pull.${pull.status}` as never)}
          </ToneBadge>
        </div>
      ))}
    </>
  );
}

function QuestionRow(
  { row, taskId, canWrite, phone }: {
    readonly row: QuestionRowView;
    readonly taskId: string;
    readonly canWrite: boolean;
    readonly phone: boolean;
  },
) {
  const navigate = useNavigate();
  const { translate } = useI18n();
  if (row.kind === "expired") {
    return (
      <Notice tone="information">
        {translate("issues.work.question.expired" as never)}
      </Notice>
    );
  }
  const answer = canWrite
    ? (
      <Button
        className={phone ? "w-full pointer-coarse:h-11" : "pointer-coarse:h-11"}
        variant="default"
        onClick={() =>
          void navigate({ to: "/tasks/$taskId", params: { taskId } })}
      >
        {translate("issues.work.question.answer" as never)}
      </Button>
    )
    : undefined;
  return (
    <Notice
      tone="warning"
      data-testid="issue-question"
    >
      <div className="flex min-w-0 items-start justify-between gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <p className="m-0 text-sm font-semibold">
            {translate(
              (row.count === 1
                ? "issues.work.question.one"
                : "issues.work.question.many") as never,
              { count: row.count },
            )}
          </p>
          {row.lines.map((line, index) => (
            <p key={index} className="m-0 line-clamp-2 text-sm">{line}</p>
          ))}
          <p className="m-0 text-xs text-muted-foreground">
            {translate("issues.work.question.asked" as never, {
              when: ago(row.askedAt, translate),
            })}
          </p>
          {canWrite ? null : (
            <p className="m-0 text-xs text-muted-foreground">
              {translate("issues.work.question.cannot" as never)}
            </p>
          )}
          {phone ? answer : null}
        </div>
        {phone ? null : answer}
      </div>
    </Notice>
  );
}

const TASK_TONE = {
  draft: "neutral",
  queued: "information",
  active: "information",
  waiting_input: "warning",
  blocked: "warning",
  completed: "success",
  failed: "danger",
  canceled: "neutral",
} as const;

function RepositoryLine(
  { target }: { readonly target: TicketRequestViewResponse["targets"][number] },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const repository = useQuery({
    ...repositoryQueryOptions(api, scope, target.repositoryId),
    enabled: scope.organizationId !== null,
  });
  const task = useQuery({
    ...taskQueryOptions(api, scope, target.childTaskId ?? ""),
    enabled: scope.organizationId !== null && target.childTaskId !== null,
  });
  return (
    <DetailItem
      title={
        <div className="flex flex-wrap items-center gap-2">
          <p className="m-0 text-sm">{target.role}</p>
          <p className="m-0 text-sm text-muted-foreground">
            {repository.data
              ? `${repository.data.owner}/${repository.data.name}`
              : translate("issues.work.repositoryLoading" as never)}
          </p>
        </div>
      }
      action={
        <div className="flex flex-wrap items-center gap-2">
          {task.data
            ? (
              <ToneBadge tone={TASK_TONE[task.data.status]}>
                {translate(`issues.work.task.${task.data.status}` as never)}
              </ToneBadge>
            )
            : null}
          {target.childTaskId !== null
            ? <PullRequests taskId={target.childTaskId} />
            : null}
        </div>
      }
    />
  );
}

function MentionedTask({ link }: { readonly link: TicketTaskLinkResponse }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate } = useI18n();
  const task = useQuery({
    ...taskQueryOptions(api, scope, link.taskId),
    enabled: scope.organizationId !== null,
  });
  if (!task.data) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <InlineLink
        href={`/tasks/${link.taskId}`}
        onClick={(event) => {
          event.preventDefault();
          void navigate({
            to: "/tasks/$taskId",
            params: { taskId: link.taskId },
          });
        }}
      >
        {task.data.title}
      </InlineLink>
      <ToneBadge tone={TASK_TONE[task.data.status]}>
        {translate(`issues.work.task.${task.data.status}` as never)}
      </ToneBadge>
    </div>
  );
}

function NoteLine(
  { link, issueUrl, canWrite }: {
    readonly link: TicketTaskLinkResponse;
    readonly issueUrl: string;
    readonly canWrite: boolean;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const { translate } = useI18n();
  const resync = useMutation({
    mutationKey: ["ticketTaskLinks.resyncNote", link.id],
    mutationFn: async () => {
      const result = await api.tickets.resyncNote({
        organizationId: scope.organizationId as string,
        linkId: link.id,
        version: link.version,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok && failureStatus(result.error) !== 409) throw result.error;
    },
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: ["protected"] }),
  });
  const view = noteView(link);
  const updating = resync.isPending || view.state === "pending";
  const words = updating
    ? translate("issues.work.note.pending" as never)
    : view.state === "failed"
    ? translate("issues.work.note.failed" as never, {
      reason: translate(`issues.work.note.reason.${view.reason}` as never),
    })
    : translate(`issues.work.note.${view.state}` as never);
  const action = updating
    ? null
    : view.state === "healthy" || view.state === "recreated"
    ? "view"
    : view.state === "unknown"
    ? "post"
    : "retry";
  return (
    <div className="flex flex-wrap items-center gap-2" aria-live="polite">
      <p className="m-0 text-sm text-muted-foreground">
        {translate("issues.work.note.label" as never)}: {words}
      </p>
      {action === "view"
        ? (
          <InlineLink
            href={issueUrl}
            target="_blank"
            rel="noreferrer"
          >
            {translate("issues.work.note.view" as never)}
            <span aria-hidden="true">↗</span>
          </InlineLink>
        )
        : null}
      {(action === "post" || action === "retry") && canWrite
        ? (
          <Button
            className="pointer-coarse:h-11"
            variant="ghost"
            disabled={resync.isPending}
            onClick={() => resync.mutate()}
          >
            {translate(
              (action === "post"
                ? "issues.work.note.post"
                : "issues.work.note.retry") as never,
            )}
          </Button>
        )
        : null}
    </div>
  );
}

export function IssueWork(
  {
    cardReasons,
    delivery,
    issueId,
    issueNumber,
    issueUrl,
    canWrite,
    reasonSentence,
  }: {
    readonly issueId: string;
    readonly delivery: IssueDeliveryView | null;
    readonly issueNumber: number | null;
    readonly issueUrl: string;
    readonly canWrite: boolean;
    readonly reasonSentence: (code: string) => string;
    readonly cardReasons: readonly string[];
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate } = useI18n();
  const viewer = useSession().identity?.principalId ?? null;
  const queryClient = useQueryClient();
  const [stopped, setStopped] = useState<
    { readonly requestId: string; readonly at: number } | null
  >(null);
  const [confirming, setConfirming] = useState(false);
  const [outran, setOutran] = useState(false);
  const requests = useQuery({
    ...ticketRequestsQueryOptions(api, scope, issueId),
    refetchInterval: (query) => {
      if (stopped === null) return false;
      const latest = currentRequest(query.state.data?.items ?? []);
      return latest?.id === stopped.requestId && !workFinished(latest.progress)
        ? STOP_POLL_MS
        : false;
    },
  });
  const links = useQuery(ticketLinksByIssueQueryOptions(api, scope, issueId));
  const members = useQuery(organizationMembersQueryOptions(api, scope));
  const nameOf = (principalId: string) =>
    members.data?.items.find((member) => member.principalId === principalId)
      ?.displayName ?? null;
  const request = currentRequest(requests.data?.items ?? []);
  const runId = request === null ? null : stoppableRunId(request);
  const withoutRun = request !== null && stoppableWithoutRun(request);
  const stopping = request !== null && stopped?.requestId === request.id &&
    !workFinished(request.progress);
  const capabilities = useQuery({
    ...runControlCapabilitiesQueryOptions(api, scope, runId ?? ""),
    enabled: scope.organizationId !== null && runId !== null &&
      stopped === null,
  });
  const mayStop = runId !== null
    ? capabilities.data?.actions.some((item) =>
      item.action === "cancel" && item.canRequest
    ) ?? false
    : withoutRun && canWrite;
  const stop = useMutation({
    mutationKey: ["runs.control", "cancel"],
    mutationFn: async (
      target: {
        requestId: string;
        runId: string | null;
        version: number;
      },
    ) => {
      const result = target.runId === null
        ? await api.tickets.cancelRequest({
          organizationId: scope.organizationId as string,
          requestId: target.requestId,
          version: target.version,
          idempotencyKey: crypto.randomUUID(),
        })
        : await api.controlRun({
          organizationId: scope.organizationId as string,
          runId: target.runId,
          input: { action: "cancel" },
          idempotencyKey: crypto.randomUUID(),
        });
      if (!result.ok) {
        const status = failureStatus(result.error);
        if (target.runId === null && (status === 409 || status === 412)) {
          return "moved" as const;
        }
        throw result.error;
      }
      return "asked" as const;
    },
    onSuccess: (outcome, target) => {
      if (outcome === "asked") {
        setStopped({ requestId: target.requestId, at: Date.now() });
      }
      setOutran(outcome === "moved");
    },
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: ["protected"] }),
  });
  const stoppedAndEnded = stopped !== null && request !== null &&
    request.id === stopped.requestId && workFinished(request.progress);
  useEffect(() => {
    if (!stoppedAndEnded) return;
    void queryClient.invalidateQueries({ queryKey: ["protected"] });
  }, [stoppedAndEnded, queryClient]);
  const linkItems = links.data?.items ?? [];
  const own = request === null
    ? undefined
    : linkItems.find((link) => link.id === request.ticketTaskLinkId);
  const mentioned = linkItems.filter((link) => link.id !== own?.id);
  const task = useQuery({
    ...taskQueryOptions(api, scope, own?.taskId ?? ""),
    enabled: scope.organizationId !== null && own !== undefined,
  });
  const phone = useShellViewport() === "phone";
  const openQuestions = useQuery({
    ...openQuestionsQueryOptions(api, scope, own?.taskId ?? ""),
    enabled: scope.organizationId !== null && own !== undefined,
  });
  const noneOpen = openQuestions.data?.items.length === 0;
  const newestQuestions = useQuery({
    ...questionsQueryOptions(api, scope, own?.taskId ?? ""),
    enabled: scope.organizationId !== null && own !== undefined && noneOpen,
  });
  const questions = openQuestions.isError ? openQuestions : newestQuestions;
  const asking = questionRow(openQuestions.data?.items ?? []) ??
    (noneOpen ? questionRow(newestQuestions.data?.items ?? []) : null);

  if (requests.isPending || links.isPending) {
    return (
      <LoadingArea>
        <Skeleton className="h-6 w-full" />
      </LoadingArea>
    );
  }
  if (requests.isError || links.isError) {
    return (
      <Notice
        tone="error"
        action={
          <Button
            className="pointer-coarse:h-11"
            variant="outline"
            onClick={() => {
              void requests.refetch();
              void links.refetch();
            }}
          >
            {translate("issues.retry" as never)}
          </Button>
        }
      >
        {translate("issues.work.loadFailed" as never)}
      </Notice>
    );
  }
  if (request === null && linkItems.length === 0) return null;

  const by = request === null ? null : startedBy(request, viewer, nameOf);
  const reason = request === null ? null : progressReason(request);
  const next = request === null ? "none" : progressNext(request.progress);
  const repositoryTargets = request?.targets ?? [];
  const stopButton = (
    <Button
      className="pointer-coarse:h-11"
      variant="outline"
      data-testid="issue-stop-work"
      onClick={() => {
        stop.reset();
        setOutran(false);
        setConfirming(true);
      }}
    >
      {translate("issues.work.stop.button" as never)}
    </Button>
  );

  const openTaskButton = next === "openTask" && own !== undefined && !stopping
    ? (
      <Button
        className="pointer-coarse:h-11"
        variant="outline"
        onClick={() =>
          void navigate({
            to: "/tasks/$taskId",
            params: { taskId: own.taskId },
          })}
      >
        {translate("issues.work.openTask" as never)}
      </Button>
    )
    : null;
  const openAndStopTogether = phone && openTaskButton !== null && mayStop &&
    !stopping;

  return (
    <div
      className="flex min-w-0 flex-col gap-4"
      role="region"
      aria-label={translate("issues.work.title" as never)}
    >
      <h2 className="m-0 text-base font-semibold">
        {translate("issues.work.title" as never)}
      </h2>
      {delivery === null ? null : <DeliveryLine delivery={delivery} />}
      {own !== undefined && questions.isError
        ? (
          <Notice
            tone="error"
            action={
              <Button
                className="pointer-coarse:h-11"
                variant="outline"
                onClick={() => void questions.refetch()}
              >
                {translate("issues.retry" as never)}
              </Button>
            }
          >
            {translate("issues.work.question.loadFailed" as never)}
          </Notice>
        )
        : null}
      {own !== undefined && asking !== null
        ? (
          <QuestionRow
            row={asking}
            taskId={own.taskId}
            canWrite={canWrite}
            phone={phone}
          />
        )
        : null}
      {request !== null && by !== null
        ? (
          <div
            className="flex min-w-0 flex-col gap-2"
            aria-live="polite"
            data-testid="issue-work-progress"
          >
            <div className="flex flex-wrap items-center gap-2">
              {stopping
                ? (
                  <ToneBadge tone="neutral">
                    {translate("issues.work.progress.stopping" as never)}
                  </ToneBadge>
                )
                : (
                  <ProgressBadge
                    asking={waitsOnAnswer(request.progress, asking)}
                    overtaken={overtakenByDelivery(request, delivery)}
                    progress={request.progress}
                  />
                )}
              {reason !== null && !stopping && !cardReasons.includes(reason)
                ? <p className="m-0 text-sm">{reasonSentence(reason)}</p>
                : null}
              <p className="m-0 text-sm text-muted-foreground">
                {[
                  translate(`issues.work.by.${byKey(by)}` as never, {
                    label: by.kind === "label" ? by.label ?? "" : "",
                    name: by.kind === "member" || by.kind === "memberAdopted"
                      ? by.name ?? ""
                      : "",
                  }),
                  request.presetId === undefined ||
                    request.presetRevision === undefined
                    ? ""
                    : translate("issues.work.workflow" as never, {
                      name: presetCopy(translate, request.presetId).title,
                      version: request.presetRevision,
                    }),
                  ago(request.createdAt, translate),
                  request.progress === "canceled" &&
                    request.stoppedByName !== null &&
                    request.stoppedByName !== undefined
                    ? request.stoppedByPrincipalId === viewer
                      ? translate("issues.work.stoppedByYou" as never)
                      : translate("issues.work.stoppedBy" as never, {
                        name: request.stoppedByName,
                      })
                    : "",
                ].filter(Boolean).join(" · ")}
              </p>
              {!openAndStopTogether ? openTaskButton : null}
              {mayStop && !stopping && !phone ? stopButton : null}
            </div>
            {openAndStopTogether
              ? (
                <div className="grid grid-cols-2 gap-2 *:w-full">
                  {openTaskButton}
                  {stopButton}
                </div>
              )
              : mayStop && !stopping && phone
              ? stopButton
              : null}
            {outran && mayStop && !stopping
              ? (
                <Notice tone="warning">
                  {translate("issues.work.stop.changed" as never)}
                </Notice>
              )
              : null}
            {stop.isError && !stopping
              ? (
                <Notice tone="error">
                  {translate("issues.work.stop.failed" as never)}
                </Notice>
              )
              : null}
            {stopsBeforeStart(request)
              ? (
                <p className="m-0 text-xs text-muted-foreground">
                  {translate("issues.work.stop.beforeStart" as never)}
                </p>
              )
              : null}
            {confirming && (runId !== null || withoutRun)
              ? (
                <Dialog
                  open
                  onOpenChange={(open) => {
                    if (!open && !stop.isPending) {
                      setConfirming(false);
                      focusTestId("issue-stop-work");
                    }
                  }}
                >
                  <DialogContent
                    role="alertdialog"
                    aria-describedby={undefined}
                    aria-busy={stop.isPending || undefined}
                    showCloseButton={false}
                    onInteractOutside={(event) => event.preventDefault()}
                    onEscapeKeyDown={(event) => {
                      if (stop.isPending) event.preventDefault();
                    }}
                  >
                    <DialogHeader>
                      <DialogTitle>
                        {issueNumber === null
                          ? translate("issues.work.stop.titleNoNumber" as never)
                          : translate("issues.work.stop.title" as never, {
                            number: issueNumber,
                          })}
                      </DialogTitle>
                    </DialogHeader>
                    <p className="m-0 text-sm">
                      {translate("issues.work.stop.body" as never)}
                    </p>
                    <DialogFooter className="sm:flex-col sm:items-stretch">
                      <Button
                        className="pointer-coarse:h-11"
                        variant="destructive"
                        disabled={stop.isPending}
                        aria-busy={stop.isPending || undefined}
                        onClick={() =>
                          stop.mutateAsync({
                            requestId: request.id,
                            runId,
                            version: request.version,
                          }).then(
                            () => {
                              setConfirming(false);
                              focusTestId("issue-work-progress");
                            },
                            () => setConfirming(false),
                          )}
                      >
                        {translate("issues.work.stop.confirm" as never)}
                      </Button>
                      <Button
                        className="pointer-coarse:h-11"
                        variant="outline"
                        disabled={stop.isPending}
                        onClick={() => {
                          setConfirming(false);
                          focusTestId("issue-stop-work");
                        }}
                      >
                        {translate("issues.work.stop.keep" as never)}
                      </Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
              )
              : null}
          </div>
        )
        : null}
      {task.data !== undefined && own !== undefined
        ? (
          <InlineLink
            href={`/tasks/${own.taskId}`}
            onClick={(event) => {
              event.preventDefault();
              void navigate({
                to: "/tasks/$taskId",
                params: { taskId: own.taskId },
              });
            }}
          >
            {task.data.title}
          </InlineLink>
        )
        : null}
      {repositoryTargets.length > 1
        ? (
          <DetailList>
            {repositoryTargets.map((target) => (
              <RepositoryLine
                key={target.repositoryId + target.role}
                target={target}
              />
            ))}
          </DetailList>
        )
        : repositoryTargets.length === 1 &&
            repositoryTargets[0]!.childTaskId !== null
        ? <PullRequests taskId={repositoryTargets[0]!.childTaskId} />
        : own !== undefined
        ? <PullRequests taskId={own.taskId} />
        : null}
      {own !== undefined
        ? <NoteLine link={own} issueUrl={issueUrl} canWrite={canWrite} />
        : null}
      {mentioned.length > 0
        ? (
          <div className="flex min-w-0 flex-col gap-2">
            <h2 className="m-0 text-base font-semibold">
              {translate("issues.work.mentionedBy" as never)}
            </h2>
            {mentioned.map((link) => (
              <MentionedTask
                key={link.id}
                link={link}
              />
            ))}
          </div>
        )
        : null}
    </div>
  );
}
