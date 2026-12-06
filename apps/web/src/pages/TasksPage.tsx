import {
  type MouseEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  createLink,
  useLocation,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { isUuid } from "@bakery/contracts/contracts";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../api/context.tsx";
import {
  artifactsListQueryOptions,
  conversationMessagesQueryOptions,
  questionsQueryOptions,
  repositoriesAllQueryOptions,
  taskQueryOptions,
  tasksListQueryOptions,
} from "../api/query.ts";
import type { DurableSyncConnectivity } from "../api/durable-sync.ts";
import type {
  ArtifactResponse,
  TaskCursorQuery,
  TaskResponse,
} from "../api/client.ts";
import { leaveDeadEnd } from "../app/dead-end.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import {
  type OrganizationScopeRestore,
  useRestoreOrganizationScope,
} from "../app/restore-organization.ts";
import { RouterLink } from "../app/router-link.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";

import { useConnectivity } from "../app/connectivity.ts";
import { useShellViewport } from "../app/responsive.ts";
import {
  NoAccess,
  OutputsNoAccess,
  useAccessRefusal,
} from "../app/no-access.tsx";
import { ShellFlushMain, ShellSlot } from "../shell/shell-slots.tsx";
import { focusAfterPaint } from "../app/focus.ts";
import { type ComposerDraft, NewTaskComposer } from "./NewTaskComposer.tsx";
import type { TaskTargetFile } from "./task-targets/target-search.ts";
import { MenuPicker } from "../screens/MenuPicker.tsx";
import { TaskArtifactPane } from "./TaskArtifactPane.tsx";
import { TaskRunSection } from "./TaskRunSection.tsx";
import { runArtifactCard, runArtifactsInStepOrder } from "./task-timeline.ts";
import { useTaskStepNames } from "./use-task-step-names.ts";
import { StepApprovalPane } from "./task-step-approval/StepApprovalPane.tsx";
import { RunMediaPanel, VideoReadNotice } from "./task-media/RunMediaPanel.tsx";
import { TaskRunArtifactCard } from "./TaskRunArtifactCard.tsx";
import { AttachedFiles } from "./task-attachments/AttachedFiles.tsx";
import {
  currentVersionOf,
  currentVersionQueryOptions,
} from "./task-attachments/current-version.ts";
import {
  ATTACHMENT_TYPE,
  useAttachedFiles,
} from "./task-attachments/use-attached-files.ts";
import { kindText } from "./files/files-state.ts";
import { TaskStartRun } from "./TaskStartRun.tsx";
import { RunPreviewCard } from "./RunPreviewCard.tsx";
import { TaskSessionView } from "./task-session-view.tsx";
import { isContentTask, questionOptions } from "./task-conversation/model.ts";
import {
  QuestionAnswer,
  type QuestionAnswerProps,
  type QuestionPhase,
} from "./task-conversation/QuestionAnswer.tsx";
import type { QuestionOption } from "./task-conversation/model.ts";
import { useQuestionAnswers } from "./task-conversation/useQuestionAnswers.ts";
import { TaskConversation } from "./task-conversation/TaskConversation.tsx";

const ArtifactLink = createLink(UI.ArtifactPreview);
import { useTaskReadSync } from "./task-read-sync.ts";
import { useKeptScroll } from "./work-scroll.ts";
import {
  leavesAddress,
  WORK_STATUSES,
  type WorkSearch,
  workSearch,
  type WorkStatus,
} from "./work-address.ts";
import { type LandingSearch, parseLanding } from "../notifications/landing.ts";
import { useLandingArrival } from "../notifications/useLandingArrival.ts";
import { useTaskLanding } from "../notifications/useTaskLanding.ts";
import {
  LoadFailed,
  LoadingArea,
  OfflineRead,
} from "../shell/offline-read.tsx";

/** Restore the same authenticated organization used by the existing composer. */
export function TasksPage(
  {
    composing = false,
    target,
    landing,
    questionDefaults,
    references,
    stripLanding,
    taskId,
  }: {
    composing?: boolean;
    target?: TaskTargetFile;
    /** Where a notification landed on this task (see notifications/landing.ts). */
    landing?: LandingSearch;
    /** Takes the read marker out of the address once the landing is done. */
    stripLanding?: () => void;
    /** Option preselected per question id; a design fixture supplies it. */
    questionDefaults?: Readonly<Record<string, string>>;
    /** Task reference text by id; a design fixture supplies Paper's keys. */
    references?: Readonly<Record<string, string>>;
    taskId?: string;
  },
) {
  const { translate: t } = useI18n();
  const scope = useProtectedScope();
  const scopeRestore = useRestoreOrganizationScope();
  const phone = useShellViewport() === "phone";
  const scopeKey = `${scope.sessionGeneration}:${scope.organizationId}`;
  const draft = useMemo(
    (): { current: ComposerDraft | null } => ({ current: null }),
    [scopeKey, composing, target?.versionId],
  );
  useEffect(() => () => draft.current?.uploads.close(), [draft]);
  if (composing && phone) {
    // Phones get the composer as a full page, not a panel beside the queue.
    return (
      <NewTaskComposer
        key={`${scopeKey}:${target?.versionId}`}
        draft={draft}
        layout="sheet"
        target={target}
        actions={
          <RouterLink
            to="/tasks/new"
            activeProps={{}}
            inactiveProps={{}}
            variant="primaryIcon"
            aria-label={t("tasks.queue.newTask")}
          >
            <UI.IconGlyph name="plus" size="large" />
          </RouterLink>
        }
      />
    );
  }
  return taskId === undefined
    ? (
      <Inbox
        key={scopeKey}
        composer={composing
          ? (
            <NewTaskComposer
              key={target?.versionId}
              draft={draft}
              layout="rail"
              target={target}
            />
          )
          : undefined}
        scopeRestore={scopeRestore}
      />
    )
    : (
      <Detail
        key={`${scope.sessionGeneration}:${scope.organizationId}:${taskId}`}
        id={taskId}
        landing={landing}
        stripLanding={stripLanding}
        scopeRestore={scopeRestore}
        references={references}
        questionDefaults={questionDefaults}
      />
    );
}

/**
 * How a failed organization lookup reads while no organization is selected:
 * `forbidden` for a 403, `offline` when the network failed, `error` for
 * anything else, and `null` while no lookup has failed or an organization is
 * already selected (the task queries own their own failures then).
 */
function scopeFailureState(
  scope: { readonly organizationId: string | null },
  restore: OrganizationScopeRestore,
): "forbidden" | "offline" | "error" | null {
  if (scope.organizationId !== null || restore.failure === null) return null;
  const failure = restore.failure as {
    kind?: string;
    problem?: { status?: number };
  };
  if (failure.kind === "problem" && failure.problem?.status === 403) {
    return "forbidden";
  }
  return failure.kind === "network" ? "offline" : "error";
}

function useOnline() {
  return useConnectivity() === "online";
}

type TaskStatus = WorkStatus;
type QueueStage = TaskStatus | "stopped";

/** Queue group order: what needs a person first, then live, then waiting. */
const groupOrder: readonly QueueStage[] = [
  "waiting_input",
  "blocked",
  "active",
  "queued",
  "draft",
  "failed",
  "stopped",
  "canceled",
  "completed",
];
const endedStatuses: ReadonlySet<QueueStage> = new Set([
  "completed",
  "failed",
  "stopped",
  "canceled",
]);
const viewStatuses: readonly TaskStatus[] = [
  "waiting_input",
  "active",
  "queued",
];
const stageTones: Record<QueueStage, UI.StatusDotTone> = {
  draft: "neutral",
  queued: "neutral",
  active: "information",
  waiting_input: "warning",
  blocked: "warning",
  completed: "success",
  failed: "destructive",
  canceled: "neutral",
  stopped: "neutral",
};

function useTaskAge() {
  const { translate: t } = useI18n();
  return (createdAt: string) => {
    const minutes = Math.max(
      0,
      Math.floor((Date.now() - Date.parse(createdAt)) / 60_000),
    );
    if (minutes < 1) return t("tasks.queue.age.now");
    if (minutes < 60) {
      return t("tasks.queue.age.minutes", { count: String(minutes) });
    }
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return t("tasks.queue.age.hours", { count: String(hours) });
    return t("tasks.queue.age.days", { count: String(Math.floor(hours / 24)) });
  };
}

function InboxResults(
  {
    composer,
    cursors,
    entryKey,
    filters,
    filtersContent,
    layout,
    onClear,
    onCursors,
    onStatus,
    scopeRestore,
  }: {
    composer?: ReactNode;
    scopeRestore: OrganizationScopeRestore;
    cursors: readonly (string | undefined)[];
    entryKey: string | undefined;
    onCursors: (values: (string | undefined)[], replace?: boolean) => void;
    filters: TaskCursorQuery;
    filtersContent: React.ReactNode;
    layout: "rail" | "sheet";
    /** Drops the search, the repository and the status in one step. */
    onClear: () => void;
    onStatus: (status: TaskCursorQuery["status"]) => void;
  },
) {
  const { translate: t } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const age = useTaskAge();
  const [selectedId, setSelectedId] = useState<string>();
  const setCursors = (values: (string | undefined)[]) =>
    onCursors(values, false);
  const query = useQuery({
    ...tasksListQueryOptions(api, scope, {
      ...filters,
      cursor: cursors.at(-1),
      limit: 25,
    }),
    enabled: scope.organizationId !== null,
    placeholderData: (previous) => previous,
  });
  const connectivity = useConnectivity({
    refetch: scope.organizationId !== null ? query.refetch : undefined,
    refetching: query.isFetching,
    dataUpdatedAt: query.dataUpdatedAt,
  });
  const refuses = useAccessRefusal();
  const forbidden = query.isError && refuses(query.error);
  const refusedPage = cursors.length > 1 && query.error?.kind === "problem" &&
    [400, 404, 422].includes(query.error.problem.status);
  useEffect(() => {
    if (refusedPage) onCursors([undefined], true);
  }, [refusedPage]);
  const cursorBusy = query.isFetching || query.isPlaceholderData ||
    query.isError || connectivity !== "online";
  const scopeFailure = scopeFailureState(scope, scopeRestore);
  const state = scopeFailure !== null
    ? scopeFailure
    : forbidden
    ? "forbidden"
    : query.isError
    ? "error"
    : connectivity === "offline"
    ? "offline"
    : connectivity === "reconnecting"
    ? "reconnecting"
    : query.isPending || query.isFetching
    ? "loading"
    : query.data.items.length === 0
    ? "empty"
    : "ready";
  useKeptScroll(entryKey, state === "ready");
  // A failed load has nothing to filter: one error block, no controls above it.
  const failed = state === "error" ||
    (scopeFailure !== null && scopeFailure !== "forbidden");
  // Nothing is filtered, so "no tasks" means none exist yet, not "none match".
  const noFilters = !filters.search && !filters.repositoryId && !filters.status;
  const items = query.isError ? [] : query.data?.items ?? [];
  const rows = items.map((task) => {
    const status: QueueStage = task.stopped ? "stopped" : task.status;
    return {
      id: task.id,
      status,
      title: task.title,
      stage: {
        label: t(`tasks.queue.stage.${status}`),
        tone: stageTones[status],
      },
      age: age(task.createdAt),
    };
  });
  const groups = groupOrder.map((status) => ({
    id: status,
    label: t(`tasks.queue.stage.${status}`),
    rows: rows.filter((row) => row.status === status),
  })).filter((group) => group.rows.length > 0);
  const unread = query.data === undefined ||
    (query.isPlaceholderData && rows.length === 0);
  // Counts are only shown when the loaded page is the whole unfiltered set.
  const complete = !filters.status && cursors.length === 1 &&
    !query.data?.nextCursor && state === "ready";
  const counted = (label: string, count: number) =>
    complete
      ? t("tasks.queue.counted", { label, count: String(count) })
      : label;
  const selected = rows.find((row) => row.id === selectedId) ??
    groups[0]?.rows[0];
  const pageable = !!query.data?.nextCursor || cursors.length > 1;
  const questions = useQuery({
    ...questionsQueryOptions(api, scope, selected?.id ?? "", "open"),
    enabled: layout === "rail" && selected !== undefined &&
      isUuid(selected.id) && scope.organizationId !== null,
  });
  const openQuestion = questions.data?.items.find((question) =>
    question.kind !== "approval" && question.status === "open"
  );
  const answers = useQuestionAnswers(scope.organizationId);
  const hasRows = rows.length > 0;
  const retrying = query.isFetching;
  const clearFilters = (
    <UI.Button variant="secondary" onClick={onClear}>
      {t("tasks.queue.clearFilters")}
    </UI.Button>
  );
  const skeleton = (
    <UI.Stack
      aria-busy="true"
      aria-label={t("tasks.inbox.loading")}
      gap="standard"
    >
      {[0, 1, 2, 3, 4].map((row) => <UI.Skeleton shape="row" key={row} />)}
    </UI.Stack>
  );
  const emptyBlock = noFilters
    ? (
      <UI.EmptyState
        scene="empty-tasks"
        title={t("tasks.queue.empty.none.title")}
        description={t("tasks.queue.empty.none.body")}
        action={
          <UI.Button
            variant="primary"
            onClick={() => void navigate({ to: "/tasks/new" })}
          >
            {t("tasks.queue.newTask")}
          </UI.Button>
        }
        variant="firstUse"
      />
    )
    : (
      <UI.EmptyState
        scene="empty-search"
        title={t("tasks.queue.empty.match.title")}
        description={t("tasks.queue.empty.match.body")}
        action={clearFilters}
        variant="firstUse"
      />
    );
  const outOfDate = (
    <UI.InlineNotice tone="warning">
      {t(
        state === "offline"
          ? "tasks.inbox.offline"
          : "tasks.inbox.reconnecting",
      )}
    </UI.InlineNotice>
  );
  const stateBlock = failed
    ? (
      <UI.ErrorState
        scene="server-error"
        title={t("tasks.error.title")}
        description={t("tasks.error.description")}
        action={
          <UI.Button
            variant="secondary"
            disabled={retrying}
            aria-busy={retrying || undefined}
            onClick={scopeFailure !== null
              ? scopeRestore.retry
              : () => void query.refetch()}
          >
            {t(retrying ? "tasks.live.retrying" : "tasks.live.retry")}
          </UI.Button>
        }
      />
    )
    : state === "forbidden"
    ? <NoAccess page={t("tasks.queue.title")} />
    : state === "offline" || state === "reconnecting"
    ? !unread
      ? hasRows
        ? outOfDate
        : <UI.Stack gap="standard">{outOfDate}{emptyBlock}</UI.Stack>
      : state === "offline"
      ? <OfflineRead message={t("shell.states.areaOfflineWork")} page />
      : skeleton
    : state === "loading"
    ? (hasRows ? undefined : skeleton)
    : state === "empty"
    ? emptyBlock
    : undefined;
  const hideFilters = failed || state === "forbidden" ||
    ((state === "empty" || state === "offline") && !unread && !hasRows &&
      noFilters);
  return (
    <WorkQueueView
      layout={layout}
      inspector={state === "forbidden" ? undefined : composer}
      state={state}
      filters={hideFilters ? undefined : filtersContent}
      groups={groups}
      selectedId={selected?.id}
      onSelect={setSelectedId}
      onOpen={(event, row) => {
        if (
          event.button !== 0 || event.metaKey || event.ctrlKey ||
          event.shiftKey || event.altKey
        ) return;
        event.preventDefault();
        void navigate({ to: "/tasks/$taskId", params: { taskId: row.id } });
      }}
      answers={{
        offline: connectivity !== "online",
        onAnswer: (id, answer) => void answers.answer(id, answer),
        onRetry: answers.retry,
        phases: answers.phases,
      }}
      detail={selected
        ? {
          description: items.find((task) => task.id === selected.id)
            ?.description,
          question: openQuestion
            ? {
              allowFreeText: openQuestion.allowFreeText ?? false,
              id: openQuestion.id,
              options: questionOptions(openQuestion),
              prompt: openQuestion.prompt,
              status: openQuestion.status,
            }
            : undefined,
        }
        : undefined}
      summary={complete
        ? t("tasks.queue.summary", {
          count: rows.filter((row) => !endedStatuses.has(row.status)).length,
        })
        : undefined}
      views={[
        {
          id: "all",
          // Wide layouts carry the total in the header summary instead.
          label: layout === "sheet"
            ? counted(t("tasks.queue.view.all"), rows.length)
            : t("tasks.queue.view.all"),
        },
        ...viewStatuses.map((status) => ({
          id: status,
          label: counted(
            t(`tasks.queue.stage.${status}`),
            rows.filter((row) => row.status === status).length,
          ),
        })),
      ]}
      selectedView={filters.status && viewStatuses.includes(filters.status)
        ? filters.status
        : "all"}
      onSelectView={(id) =>
        onStatus(viewStatuses.find((status) => status === id))}
      stateContent={stateBlock}
      cursorControls={pageable && (
        <UI.CursorControls
          variant="previousNext"
          state={query.isFetching ? "loading" : "ready"}
          hasNext={!cursorBusy && !!query.data?.nextCursor}
          hasPrevious={!cursorBusy && cursors.length > 1}
          onNext={() => {
            if (cursorBusy || !query.data?.nextCursor) return;
            setCursors([
              ...cursors,
              query.data.nextCursor,
            ]);
          }}
          onPrevious={() => {
            if (cursorBusy || cursors.length <= 1) return;
            setCursors(cursors.slice(0, -1));
          }}
          labels={{
            controls: t("tasks.live.controls"),
            end: t("projects.onboarding.pagination.endOfResults"),
            loadMore: t("projects.onboarding.pagination.loadMore"),
            loading: t("projects.onboarding.pagination.loading"),
            next: t("projects.onboarding.pagination.next"),
            previous: t("projects.onboarding.pagination.previous"),
            retry: t("projects.onboarding.pagination.retry"),
          }}
        />
      )}
    />
  );
}

const NO_LANDING: LandingSearch = Object.freeze({});
const NO_STRIP = () => {};

function Detail(
  {
    id,
    landing = NO_LANDING,
    questionDefaults,
    references,
    scopeRestore,
    stripLanding = NO_STRIP,
  }: {
    id: string;
    landing?: LandingSearch;
    stripLanding?: () => void;
    scopeRestore: OrganizationScopeRestore;
    questionDefaults?: Readonly<Record<string, string>>;
    references?: Readonly<Record<string, string>>;
  },
) {
  const { translate: t } = useI18n();
  const viewport = useShellViewport();
  const navigate = useNavigate();
  const scope = useProtectedScope();
  const api = useBakeryApi();
  const online = useOnline();
  const [reviewingStep, setReviewingStep] = useState(false);
  const [decisionNote, setDecisionNote] = useState("");
  const [syncConnectivity, setSyncConnectivity] = useState<
    DurableSyncConnectivity
  >("unknown");
  const valid = isUuid(id);
  const query = useQuery({
    ...taskQueryOptions(api, scope, id),
    enabled: valid && scope.organizationId !== null,
  });
  const scopeFailure = scopeFailureState(scope, scopeRestore);
  const refuses = useAccessRefusal();
  const forbidden = scopeFailure === "forbidden" ||
    (query.isError && refuses(query.error));
  const missing = !valid ||
    (!forbidden && query.error?.kind === "problem" &&
      query.error.problem.status === 404);
  // A notification's landing: bring its part into view, say when it is gone,
  // mark the notification read once the part is on screen.
  const landingStep = parseLanding(landing.at);
  const landingStepId = landingStep?.kind === "step" ? landingStep.id : null;
  const landingMessageId =
    landing.gone === true || landingStep?.kind !== "message"
      ? null
      : landingStep.id;
  const {
    data: earlierMessages,
    fetchNextPage,
    hasNextPage,
    isError: earlierFailed,
    isFetchingNextPage,
  } = useInfiniteQuery({
    ...conversationMessagesQueryOptions(
      api,
      scope,
      query.data?.conversationId ?? "",
    ),
    enabled: landingMessageId !== null && query.data !== undefined &&
      scope.organizationId !== null,
  });
  const messageLoaded =
    earlierMessages?.pages.some((page) =>
      page.items.some((message) => message.id === landingMessageId)
    ) ?? false;
  const everyPageRead = earlierMessages !== undefined && !hasNextPage &&
    !earlierFailed;
  const searchingEarlier = landingMessageId !== null && !messageLoaded &&
    !everyPageRead;
  useEffect(() => {
    if (
      landingMessageId === null || messageLoaded || !hasNextPage ||
      isFetchingNextPage || earlierFailed
    ) return;
    void fetchNextPage();
  }, [
    earlierFailed,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    landingMessageId,
    messageLoaded,
  ]);
  const landed = useTaskLanding(
    landing,
    valid && !query.isPending && query.data !== undefined,
    searchingEarlier,
  );
  const partGone = landing.gone === true || landed.missing;
  const arrival = useLandingArrival({
    search: landing,
    ready: partGone || landed.settled,
    strip: stripLanding,
  });
  // A failed refresh keeps the last good read mounted, so the run controls
  // keep their uncertain receipt.
  const task = query.data;
  if (task && !missing && !forbidden) {
    return (
      <TaskConversation
        task={task}
        references={references}
        questionDefaults={questionDefaults}
        banner={
          <>
            {viewport === "phone" && isContentTask(task) &&
              task.currentRunId && (
              <VideoReadNotice
                key={`video-read-${task.currentRunId}`}
                runId={task.currentRunId}
              />
            )}
            {partGone && (
              <UI.InlineNotice tone="information">
                {t("notifications.landing.partGone")}
              </UI.InlineNotice>
            )}
          </>
        }
        onReviewStep={() => setReviewingStep(true)}
        state={syncConnectivity === "reconnecting" ? "reconnecting" : "ready"}
        renderStepReview={(layout) =>
          reviewingStep && task.currentRunId
            ? (
              <StepApprovalPane
                key={task.currentRunId}
                content={isContentTask(task)}
                description={task.description}
                taskId={id}
                runId={task.currentRunId}
                layout={layout}
                online={online}
                onClose={() => setReviewingStep(false)}
                onDecided={(decision, announcement) => {
                  setReviewingStep(false);
                  setDecisionNote(
                    announcement ??
                      t(`tasks.stepApproval.announce.${decision}`),
                  );
                  globalThis.setTimeout(
                    () => document.getElementById("task-run-heading")?.focus(),
                    0,
                  );
                }}
              />
            )
            : null}
        aside={task.currentRunId
          ? (
            <UI.Stack gap="standard">
              {isContentTask(task)
                ? (
                  <RunMediaPanel
                    key={`video-${task.currentRunId}`}
                    taskId={id}
                    runId={task.currentRunId}
                  />
                )
                : null}
              <RunPreviewCard
                key={`preview-${task.currentRunId}`}
                runId={task.currentRunId}
                taskId={id}
                connectivity={syncConnectivity}
              />
              <TaskArtifactPane
                key={task.currentRunId}
                taskId={id}
                runId={task.currentRunId}
                drafts={isContentTask(task) ? contentDrafts(t) : undefined}
                connectivity={syncConnectivity}
              />
            </UI.Stack>
          )
          : undefined}
        extras={
          <>
            <UI.VisuallyHidden aria-live="polite" as="div" role="status">
              {arrival}
            </UI.VisuallyHidden>
            <UI.VisuallyHidden
              aria-live="polite"
              as="div"
              role="status"
              data-ui-region="step-approval-announcement"
            >
              {decisionNote}
            </UI.VisuallyHidden>
            {!online && (
              <UI.InlineNotice tone="warning">
                {t("tasks.live.offline")}
              </UI.InlineNotice>
            )}
            {query.isError && (
              <UI.InlineNotice
                tone="warning"
                action={
                  <UI.Button
                    variant="outline"
                    onClick={() => void query.refetch()}
                  >
                    {t("tasks.live.retry")}
                  </UI.Button>
                }
              >
                {t("tasks.detail.refreshFailed")}
              </UI.InlineNotice>
            )}
            <TaskLiveReads
              task={task}
              enabled={!query.isError && valid}
              landingStepId={landingStepId}
              onReviewStep={() => setReviewingStep(true)}
              onConnectivity={setSyncConnectivity}
              artifacts={task.currentRunId
                ? (
                  <TaskArtifacts
                    hideEmpty
                    taskId={id}
                    presentation="run"
                    runId={task.currentRunId}
                    drafts={isContentTask(task) ? contentDrafts(t) : undefined}
                  />
                )
                : undefined}
            />
            {task.currentRunId ? null : <TaskArtifacts hideEmpty taskId={id} />}
          </>
        }
      />
    );
  }
  return (
    <TaskSessionView
      layout={viewport === "phone" ? "sheet" : "rail"}
      title={t("tasks.detail.pageTitle")}
      breadcrumbs={[
        { label: t("tasks.queue.title"), href: "/tasks" },
        { label: t("tasks.detail.pageTitle") },
      ]}
      state={forbidden
        ? "forbidden"
        : missing || query.isError || scopeFailure !== null
        ? "error"
        : query.isPending && online
        ? "loading"
        : "ready"}
      messages={[]}
    >
      {forbidden
        ? <NoAccess page={t("tasks.queue.title")} />
        : missing
        ? (
          <UI.EmptyState
            title={t("tasks.detail.unavailable.title")}
            description={t("tasks.detail.unavailable.body")}
            action={
              <UI.Button
                variant="secondary"
                onClick={() => void navigate(leaveDeadEnd({ to: "/tasks" }))}
              >
                {t("tasks.detail.unavailable.back")}
              </UI.Button>
            }
            variant="firstUse"
          />
        )
        : !online
        ? <OfflineRead message={t("shell.states.areaOfflineTask")} page />
        : query.isError || scopeFailure !== null
        ? (
          <LoadFailed
            error={query.error}
            title={t("tasks.detail.failed.title")}
            description={t("tasks.error.description")}
            action={
              <UI.Inline gap="compact">
                <UI.Button
                  variant="secondary"
                  disabled={query.isFetching}
                  aria-busy={query.isFetching || undefined}
                  onClick={scopeFailure !== null
                    ? scopeRestore.retry
                    : () => void query.refetch()}
                >
                  {t(
                    query.isFetching
                      ? "tasks.live.retrying"
                      : "tasks.live.retry",
                  )}
                </UI.Button>
                <UI.Button
                  variant="quiet"
                  onClick={() => void navigate({ to: "/tasks" })}
                >
                  {t("tasks.detail.unavailable.back")}
                </UI.Button>
              </UI.Inline>
            }
          />
        )
        : (
          <UI.Stack
            aria-busy="true"
            aria-label={t("tasks.detail.loading")}
            gap="standard"
          >
            {[0, 1, 2].map((row) => <UI.Skeleton shape="row" key={row} />)}
          </UI.Stack>
        )}
    </TaskSessionView>
  );
}

function TaskLiveReads(
  { task, enabled, landingStepId, onConnectivity, onReviewStep, artifacts }: {
    task: TaskResponse;
    onReviewStep: () => void;
    enabled: boolean;
    landingStepId?: string | null;
    onConnectivity: (connectivity: DurableSyncConnectivity) => void;
    artifacts?: ReactNode;
  },
) {
  const runId = task.currentRunId;
  const observed = useTaskReadSync(task.id, runId);
  useEffect(() => {
    onConnectivity(observed);
  }, [observed, onConnectivity]);
  return runId
    ? (
      <TaskRunSection
        key={runId}
        content={isContentTask(task)}
        startRun={<TaskStartRun key={task.id} task={task} previousRun />}
        taskId={task.id}
        runId={runId}
        enabled={enabled}
        connectivity={observed}
        artifacts={artifacts}
        landingStepId={landingStepId}
        onReviewStep={onReviewStep}
      />
    )
    : enabled && task.status === "draft"
    ? <TaskStartRun key={task.id} task={task} />
    : null;
}

function Inbox(
  { composer, scopeRestore }: {
    composer?: ReactNode;
    scopeRestore: OrganizationScopeRestore;
  },
) {
  const viewport = useShellViewport();
  const layout = viewport === "phone" ? "sheet" : "rail";
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const rawSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const entryKey = useLocation({
    select: (location) => (location.state as { __TSR_key?: string }).__TSR_key,
  });
  const address = workSearch(rawSearch);
  const write = (next: Partial<WorkSearch>, replace = true) =>
    void navigate({
      to: pathname,
      search: ((previous: Record<string, unknown>) => ({
        ...previous,
        ...next,
      })) as never,
      replace,
    });
  const [search, setSearch] = useState(address.q ?? "");
  const writtenTerms = useRef<(string | undefined)[]>([]);
  useEffect(() => {
    const own = writtenTerms.current.indexOf(address.q);
    if (own >= 0) {
      writtenTerms.current.splice(0, own + 1);
      return;
    }
    writtenTerms.current = [];
    setSearch(address.q ?? "");
  }, [address.q]);
  const onSearch = (value: string) => {
    const term = value || undefined;
    setSearch(value);
    writtenTerms.current.push(term);
    write({ q: term, pages: undefined });
  };
  useEffect(() => {
    if (!leavesAddress(rawSearch)) return;
    write({
      q: address.q,
      status: address.status,
      repository: address.repository,
      pages: address.pages,
    });
  }, [rawSearch.q, rawSearch.status, rawSearch.repository, rawSearch.pages]);
  const repository = address.repository ?? "";
  const status = address.status;
  const cursors: (string | undefined)[] = [undefined, ...(address.pages ?? [])];
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const repositories = useQuery({
    ...repositoriesAllQueryOptions(api, scope),
    enabled: scope.organizationId !== null,
  });
  const filters = {
    search: address.q,
    repositoryId: address.repository,
    status,
  };
  return (
    <InboxResults
      composer={composer}
      scopeRestore={scopeRestore}
      filters={filters}
      entryKey={entryKey}
      cursors={cursors}
      onCursors={(values, replace) =>
        write({
          pages: values.length > 1 ? values.slice(1) as string[] : undefined,
        }, replace)}
      layout={layout}
      onStatus={(next) => write({ status: next, pages: undefined })}
      onClear={() => {
        setSearch("");
        writtenTerms.current = [];
        write({
          q: undefined,
          repository: undefined,
          status: undefined,
          pages: undefined,
        });
      }}
      filtersContent={
        <WorkQueueFilters
          layout={layout}
          repository={repository}
          onRepository={(next) =>
            write({ repository: next || undefined, pages: undefined })}
          repositories={(repositories.data ?? []).map((item) => ({
            id: item.id,
            name: `${item.owner}/${item.name}`,
          }))}
          repositoriesLoading={repositories.isLoading}
          search={search}
          onSearch={onSearch}
          status={status}
          onStatus={(next) => write({ status: next, pages: undefined })}
          statuses={WORK_STATUSES}
        />
      }
    />
  );
}

function TaskOutputLink(
  { taskId, artifact }: { taskId: string; artifact: ArtifactResponse },
) {
  const { translate: t } = useI18n();
  const scope = useProtectedScope();
  const api = useBakeryApi();
  const current = currentVersionOf(
    artifact,
    useQuery(currentVersionQueryOptions(api, scope, taskId, artifact)),
  );
  const kind = kindText(artifact.artifactType, t);
  return (
    <ArtifactLink
      to="/tasks/$taskId/artifacts/$artifactId"
      params={{ taskId, artifactId: artifact.id }}
      title={artifact.name}
      meta={current.state === "ready"
        ? t("tasks.session.artifactMeta", {
          type: kind,
          version: String(current.version.revision),
        })
        : kind}
    />
  );
}

function contentDrafts(t: ReturnType<typeof useI18n>["translate"]) {
  return [
    { stepKey: "draft", label: t("tasks.artifactPane.draft.first") },
    { stepKey: "revise", label: t("tasks.artifactPane.draft.revised") },
  ];
}

function TaskArtifacts(
  {
    hideEmpty = false,
    taskId,
    presentation = "default",
    runId = null,
    drafts,
  }: {
    /** Show nothing instead of the empty message when no artifact exists. */
    hideEmpty?: boolean;
    taskId: string;
    presentation?: "default" | "run";
    runId?: string | null;
    drafts?: readonly Readonly<{ stepKey: string; label: string }>[];
  },
) {
  const { translate: t } = useI18n();
  const scope = useProtectedScope();
  const api = useBakeryApi();
  const madeBy = useTaskStepNames(
    taskId,
    runId !== null && presentation === "run",
  );
  const stepNames = drafts && [
    { stepKey: "brief", label: t("tasks.run.artifact.brief") },
    ...drafts,
    { stepKey: "review", label: t("tasks.run.artifact.review") },
  ];
  const titleOf = (
    artifact: ArtifactResponse,
    version: Parameters<typeof runArtifactCard>[1],
  ) => runArtifactCard(artifact, version, madeBy, stepNames);
  const online = useOnline();
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const query = useQuery(
    artifactsListQueryOptions(api, scope, {
      taskId,
      cursor: cursors.at(-1),
      limit: 25,
    }),
  );
  const attached = useAttachedFiles(taskId);
  const refuses = useAccessRefusal();
  const forbidden = (query.isError && refuses(query.error)) ||
    (attached.error !== null && refuses(attached.error));
  const failed = query.isError || attached.error !== null;
  const isPending = query.isPending || attached.isPending;
  const listed =
    query.data?.items.filter((artifact) =>
      artifact.artifactType !== ATTACHMENT_TYPE
    ) ?? [];
  const outputs = presentation === "run"
    ? runArtifactsInStepOrder(listed)
    : listed;
  const empty = query.data !== undefined && !attached.isPending && !failed &&
    outputs.length === 0 && !query.data.nextCursor &&
    attached.items.length === 0 && !attached.hasMore;
  if (hideEmpty && empty) return null;
  return (
    <UI.Stack
      gap="compact"
      aria-label={t("tasks.live.artifacts")}
      id={presentation === "run" ? "task-run-artifacts" : undefined}
      tabIndex={presentation === "run" ? -1 : undefined}
    >
      {isPending
        ? (
          <LoadingArea>
            <UI.Stack
              aria-busy="true"
              aria-label={t("tasks.live.artifactsLoading")}
              gap="compact"
            >
              <UI.Skeleton shape="row" />
              <UI.Skeleton shape="row" />
            </UI.Stack>
          </LoadingArea>
        )
        : failed
        ? forbidden ? <OutputsNoAccess /> : (
          <UI.ErrorState
            title={t("tasks.live.artifactsError")}
            action={
              <UI.Button
                variant="secondary"
                onClick={() => {
                  if (query.isError) void query.refetch();
                  attached.retry();
                }}
              >
                {t("tasks.live.retry")}
              </UI.Button>
            }
          />
        )
        : (
          <>
            {empty && <UI.Text>{t("tasks.live.noArtifacts")}</UI.Text>}
            {attached.items.length > 0 && (
              <AttachedFiles
                taskId={taskId}
                artifacts={attached.items}
                hasMore={attached.hasMore}
                loadingMore={attached.loadingMore}
                onLoadMore={attached.loadMore}
              />
            )}
            {outputs.map((artifact) =>
              presentation === "run"
                ? (
                  <TaskRunArtifactCard
                    key={artifact.id}
                    taskId={taskId}
                    artifact={artifact}
                    titleOf={titleOf}
                  />
                )
                : (
                  <TaskOutputLink
                    key={artifact.id}
                    taskId={taskId}
                    artifact={artifact}
                  />
                )
            )}
          </>
        )}
      {(cursors.length > 1 || !!query.data?.nextCursor) && (
        <UI.CursorControls
          variant="previousNext"
          state={query.isFetching || !online ? "loading" : "ready"}
          hasPrevious={cursors.length > 1}
          hasNext={!!query.data?.nextCursor && !query.isError}
          onPrevious={() => setCursors(cursors.slice(0, -1))}
          onNext={() => {
            if (query.data?.nextCursor) {
              setCursors([
                ...cursors,
                query.data.nextCursor,
              ]);
            }
          }}
          labels={{
            controls: t("tasks.live.controls"),
            end: t("projects.onboarding.pagination.endOfResults"),
            loadMore: t("projects.onboarding.pagination.loadMore"),
            loading: t("projects.onboarding.pagination.loading"),
            next: t("projects.onboarding.pagination.next"),
            previous: t("projects.onboarding.pagination.previous"),
            retry: t("projects.onboarding.pagination.retry"),
          }}
        />
      )}
    </UI.Stack>
  );
}

// Work queue presentation, shared with the /__fixtures__/work/queue design
// fixture so the fixture renders this production view.
export type WorkQueueStage = {
  label: string;
  tone: UI.StatusDotTone;
};

export type WorkQueueTask = {
  id: string;
  reference?: string;
  title: string;
  application?: string;
  harness?: string;
  stage: WorkQueueStage;
  age: string;
};

export type WorkQueueGroup = {
  id: string;
  label: string;
  rows: readonly WorkQueueTask[];
};

/**
 * Selected-task detail the inspector can show. Every field is optional: a
 * field without an authoritative source stays absent rather than invented.
 */
export type WorkQueueInspectorDetail = {
  activity?: readonly UI.RunTimelineEvent[];
  description?: string;
  model?: string;
  participants?: readonly string[];
  /** The task's open question, read from the questions API (or a fixture). */
  question?: WorkQueueQuestion;
};

/** One answerable question shown in the queue inspector. */
export type WorkQueueQuestion = {
  allowFreeText: boolean;
  id: string;
  options: readonly QuestionOption[];
  /** Option chosen before the reader picks one; a design fixture sets it. */
  defaultOptionId?: string;
  prompt: string;
  status: QuestionAnswerProps["status"];
};

/** Answer action and state the queue inspector forwards to the question. */
export type WorkQueueQuestionAnswers = {
  offline: boolean;
  onAnswer: (
    id: string,
    answer: { optionId?: string; text?: string },
  ) => void;
  onRetry: (id: string) => void;
  phases: Readonly<Record<string, QuestionPhase>>;
};

export type WorkQueueViewProps = {
  /** Answer action for the selected task's question. */
  answers?: WorkQueueQuestionAnswers;
  cursorControls?: ReactNode;
  detail?: WorkQueueInspectorDetail;
  filters?: ReactNode;
  groups: readonly WorkQueueGroup[];
  /** Replaces the selected-task inspector, e.g. with the new-task composer. */
  inspector?: ReactNode;
  layout: "rail" | "sheet";
  onOpen?: (event: MouseEvent<HTMLAnchorElement>, row: UI.TaskQueueRow) => void;
  onSelect?: (id: string) => void;
  onSelectView?: (id: string) => void;
  selectedId?: string;
  selectedView?: string;
  state: UI.TaskInboxState;
  stateContent?: ReactNode;
  /** Worker readiness for the shell status strip, when a source exists. */
  statusStrip?: ReactNode;
  summary?: string;
  views?: readonly UI.TaskInboxView[];
};

/** Presentational Work queue shared by `/tasks` and its design fixture. */
export function WorkQueueView(
  {
    answers,
    cursorControls,
    detail,
    filters,
    groups,
    inspector,
    layout,
    onOpen,
    onSelect,
    onSelectView,
    selectedId,
    selectedView,
    state,
    stateContent,
    statusStrip,
    summary,
    views,
  }: WorkQueueViewProps,
) {
  const { translate: t } = useI18n();
  const unknown = t("tasks.queue.unknown");
  // Told there is no access, a person is not offered the primary action or tabs.
  const noAccess = state === "forbidden";
  const selected = groups.flatMap((group) => group.rows).find((row) =>
    row.id === selectedId
  );
  return (
    <>
      <ShellFlushMain />
      {!noAccess && (
        <ShellSlot name="actions">
          <UI.Inline gap="compact">
            <RouterLink
              to="/tasks/new"
              activeProps={{}}
              inactiveProps={{}}
              variant={layout === "sheet" ? "primaryIcon" : "primaryButton"}
              aria-label={layout === "sheet"
                ? t("tasks.queue.newTask")
                : undefined}
            >
              <UI.IconGlyph
                name="plus"
                size={layout === "sheet" ? "large" : "medium"}
              />
              {layout === "rail" && t("tasks.queue.newTask")}
            </RouterLink>
          </UI.Inline>
        </ShellSlot>
      )}
      {/* E8-0 has no worker strip on phones; readiness stays a desktop footer. */}
      {statusStrip && layout === "rail" && (
        <ShellSlot name="statusStrip">{statusStrip}</ShellSlot>
      )}
      {layout === "rail" && inspector && (
        <ShellSlot name="inspector">
          <UI.InspectorPanel label={t("tasks.composer.heading")}>
            {inspector}
          </UI.InspectorPanel>
        </ShellSlot>
      )}
      {layout === "rail" && !inspector && selected && (
        <ShellSlot name="inspector">
          <UI.InspectorPanel
            label={selected.title}
            footer={
              <WorkQueueInspectorActions detail={detail} task={selected} />
            }
          >
            <WorkQueueInspector
              answers={answers}
              detail={detail}
              task={selected}
            />
          </UI.InspectorPanel>
        </ShellSlot>
      )}
      <UI.TaskInbox
        title={t("tasks.queue.title")}
        filtersLabel={t("tasks.inbox.title")}
        filters={filters}
        state={state}
        stateContent={stateContent}
        resultSummary={layout === "rail" ? summary : undefined}
        variant={layout === "sheet" ? "sheet" : "queue"}
        views={noAccess ? undefined : views}
        viewsLabel={t("tasks.queue.views")}
        maxVisibleViews={layout === "sheet" ? 2 : undefined}
        moreViewsLabel={t("tasks.queue.moreViews")}
        selectedView={selectedView}
        onSelectView={onSelectView}
        cursorControls={cursorControls}
      >
        {groups.length > 0 && (
          <UI.TaskQueue
            columns={{
              application: groups.some((group) =>
                group.rows.some((row) => row.application != null)
              ),
              harness: groups.some((group) =>
                group.rows.some((row) => row.harness != null)
              ),
              stage: groups.some((group) =>
                group.rows.some((row) => row.stage.label !== group.label)
              ),
            }}
            variant={layout === "sheet" ? "list" : "table"}
            labels={{
              caption: t("tasks.queue.caption"),
              task: t("tasks.queue.column.task"),
              application: t("tasks.queue.column.application"),
              stage: t("tasks.queue.column.stage"),
              harness: t("tasks.queue.column.harness"),
              age: t("tasks.queue.column.age"),
            }}
            selectedId={selectedId}
            onOpen={onOpen}
            onPreview={(row) => onSelect?.(row.id)}
            groups={groups.map((group, index) => ({
              id: group.id,
              label: t("tasks.queue.counted", {
                label: group.label,
                count: String(group.rows.length),
              }),
              // Phones fold everything after the first two groups.
              defaultCollapsed: layout === "sheet" && index >= 2
                ? true
                : undefined,
              rows: group.rows.map((row) => ({
                id: row.id,
                reference: row.reference,
                title: row.title,
                href: `/tasks/${row.id}`,
                application: row.application ?? unknown,
                harness: row.harness ?? unknown,
                age: row.age,
                stage: (
                  <UI.StatusDot tone={row.stage.tone}>
                    {row.stage.label}
                  </UI.StatusDot>
                ),
              })),
            }))}
          />
        )}
      </UI.TaskInbox>
    </>
  );
}

function WorkQueueInspector(
  { answers, detail, task }: {
    answers?: WorkQueueQuestionAnswers;
    detail?: WorkQueueInspectorDetail;
    task: WorkQueueTask;
  },
) {
  const { translate: t } = useI18n();
  const question = detail?.question;
  return (
    <UI.TaskInspector
      title={task.title}
      status={
        <UI.StatusDot tone={task.stage.tone}>{task.stage.label}</UI.StatusDot>
      }
      participantsLabel={t("tasks.queue.inspector.participants")}
      participants={detail?.participants?.length
        ? detail.participants.map((name) => <UI.Avatar alt={name} key={name} />)
        : undefined}
      activity={detail?.activity?.length
        ? (
          <UI.RunTimeline
            events={[...detail.activity]}
            label={t("tasks.queue.inspector.activity")}
            variant="activity"
          />
        )
        : undefined}
    >
      {question && (
        <QuestionAnswer
          key={question.id}
          id={question.id}
          layout="inline"
          prompt={question.prompt}
          status={question.status}
          options={question.options}
          allowFreeText={question.allowFreeText}
          answered=""
          defaultOptionId={question.defaultOptionId}
          phase={answers?.phases[question.id] ?? "idle"}
          offline={answers?.offline ?? false}
          onAnswer={(input) => answers?.onAnswer(question.id, input)}
          onRetry={() => answers?.onRetry(question.id)}
        />
      )}
      {detail?.description && <UI.Text>{detail.description}</UI.Text>}
    </UI.TaskInspector>
  );
}

export type WorkQueueFiltersProps = {
  layout: "rail" | "sheet";
  onRepository: (value: string) => void;
  onSearch: (value: string) => void;
  onStatus: (value: TaskStatus | undefined) => void;
  repositories: readonly { id: string; name: string }[];
  repositoriesLoading?: boolean;
  repository: string;
  search: string;
  status: TaskStatus | undefined;
  statuses: readonly TaskStatus[];
};

export function WorkQueueFilters(
  {
    layout,
    onRepository,
    onSearch,
    onStatus,
    repositories,
    repositoriesLoading = false,
    repository,
    search,
    status,
    statuses,
  }: WorkQueueFiltersProps,
) {
  const { translate: t } = useI18n();
  const statusFilter = (
    <UI.Combobox
      appearance={layout === "rail" ? "filter" : "field"}
      label={t("tasks.live.status")}
      value={status ?? ""}
      onChange={(event) =>
        onStatus(statuses.find((item) => item === event.target.value))}
      options={[
        {
          value: "",
          label: t(
            layout === "rail" ? "tasks.queue.filter.status" : "tasks.live.all",
          ),
        },
        ...statuses.map((value) => ({
          value,
          label: t(`tasks.live.status.${value}`),
        })),
      ]}
    />
  );
  const chosen = repositories.find((item) => item.id === repository);
  const repositoryName = chosen?.name ??
    t("tasks.queue.filter.allRepositories");
  const repositoryLabel = `${
    t("tasks.queue.filter.repository")
  }: ${repositoryName}`;
  return (
    <>
      {(repositories.length > 1 || repositoriesLoading) && (
        <MenuPicker
          align="start"
          items={[
            {
              id: "",
              label: t("tasks.queue.filter.allRepositories"),
              selected: chosen === undefined,
            },
            ...repositories.map((item) => ({
              id: item.id,
              label: item.name,
              selected: item.id === repository,
            })),
          ]}
          label={repositoryLabel}
          onSelect={onRepository}
          title={search || chosen ? repositoryLabel : undefined}
          word={t("tasks.queue.filter.repository")}
        >
          <UI.IconGlyph name="applications" />
          <UI.DataText
            data-collapse-narrow={search ? "" : undefined}
            truncate
          >
            {layout === "sheet" && search ? repositoryName : repositoryLabel}
          </UI.DataText>
        </MenuPicker>
      )}
      {layout === "rail" && statusFilter}
      {layout === "rail"
        ? (
          <UI.SearchField
            aria-label={t("tasks.queue.searchTasks")}
            id="tasks-search"
            maxLength={200}
            onChange={(event) => onSearch(event.target.value)}
            placeholder={t("tasks.live.search")}
            value={search}
          />
        )
        : (
          <UI.Inline data-search-filter="" gap="compact">
            <UI.Popover
              label={t("tasks.queue.filter.search")}
              variant="interactive"
              triggerAppearance="toolbar"
              triggerNamedByContent={search !== ""}
              // A filter that is on always says so: the search icon and the term,
              // which shrinks to fit; the name stays "Search: {term}".
              trigger={search
                ? (
                  <>
                    <UI.IconGlyph name="search" />
                    <UI.DataText aria-hidden="true" truncate>
                      {search}
                    </UI.DataText>
                    <UI.VisuallyHidden>
                      {t("tasks.queue.filter.searchWith", { term: search })}
                    </UI.VisuallyHidden>
                  </>
                )
                : t("tasks.queue.filter.more")}
            >
              <UI.Stack gap="compact">
                <UI.Field label={t("tasks.live.search")} htmlFor="tasks-search">
                  <UI.SearchField
                    id="tasks-search"
                    value={search}
                    maxLength={200}
                    onChange={(event) => onSearch(event.target.value)}
                  />
                </UI.Field>
                {statusFilter}
              </UI.Stack>
            </UI.Popover>
            {search
              ? (
                <UI.IconButton
                  label={t("tasks.queue.filter.clearSearchLabel")}
                  title={t("tasks.queue.filter.clearSearchLabel")}
                  onClick={() => {
                    onSearch("");
                    // Clear goes with the term: focus returns to the Search
                    // button, found in the wrapper that is always drawn (the
                    // popover's own content is drawn only while it is open).
                    focusAfterPaint(() =>
                      document.querySelector<HTMLElement>(
                        '[data-search-filter] button[aria-haspopup="dialog"]',
                      )
                    );
                  }}
                  type="button"
                >
                  <UI.IconGlyph name="close" size="small" />
                </UI.IconButton>
              )
              : null}
          </UI.Inline>
        )}
    </>
  );
}

function WorkQueueInspectorActions(
  { detail, task }: { detail?: WorkQueueInspectorDetail; task: WorkQueueTask },
) {
  const { translate: t } = useI18n();
  return (
    <>
      {detail?.model && (
        <UI.Button variant="outline">
          <UI.IconGlyph name="chevron-down" />
          {t("tasks.queue.inspector.model", { model: detail.model })}
        </UI.Button>
      )}
      <RouterLink
        to="/tasks/$taskId"
        params={{ taskId: task.id }}
        variant="button"
      >
        {t("tasks.queue.inspector.open")}
      </RouterLink>
    </>
  );
}
