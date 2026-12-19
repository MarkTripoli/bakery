import {
  type ComponentProps,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { createLink, useNavigate } from "@tanstack/react-router";
import { isUuid } from "@bakery/contracts/contracts";
import { ListFilterIcon, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  TaskList,
  type TaskListGroup,
  type TaskListProps,
} from "@/components/task-list/task-list";
import { ArtifactPreview } from "@/components/ui/artifact-preview";
import { Notice } from "./task-conversation/Notice.tsx";
import { LoadFailedState, NothingHereState } from "@/components/states";
import { useBakeryApi } from "../api/context.tsx";
import {
  approvalsQueryOptions,
  artifactsListQueryOptions,
  conversationMessagesQueryOptions,
  repositoriesListQueryOptions,
  workflowPresetsQueryOptions,
  taskQueryOptions,
  tasksListQueryOptions,
} from "../api/query.ts";
import type { DurableSyncConnectivity } from "../api/durable-sync.ts";
import type { ArtifactResponse, TaskResponse } from "../api/client.ts";
import { leaveDeadEnd } from "../app/dead-end.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import {
  type OrganizationScopeRestore,
  useRestoreOrganizationScope,
} from "../app/restore-organization.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";

import { useConnectivity } from "../app/connectivity.ts";
import { useShellViewport } from "../app/responsive.ts";
import {
  NoAccess,
  OutputsNoAccess,
  useAccessRefusal,
} from "../app/no-access.tsx";
import { type ComposerDraft, NewTaskComposer } from "./NewTaskComposer.tsx";
import type { TaskTargetFile } from "./task-targets/target-search.ts";
import { TaskRunSection } from "./TaskRunSection.tsx";
import { runArtifactCard, runArtifactsInStepOrder } from "./task-timeline.ts";
import { useTaskStepNames } from "./use-task-step-names.ts";
import { StepApprovalPane } from "./task-step-approval/StepApprovalPane.tsx";
import { RunMediaPanel, VideoReadNotice } from "./task-media/RunMediaPanel.tsx";
import { TaskArtifactPane } from "./TaskArtifactPane.tsx";
import { TaskRunFiles } from "./TaskRunArtifactCard.tsx";
import { openInViewer } from "./file-viewer/open-in-viewer.ts";
import { useOpenArtifactInPanel } from "./task-tools/open-artifact.ts";
import { preferredDeliverPreset } from "./task-delivery/run-after-finish.ts";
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
import { TaskSessionView } from "./task-session-view.tsx";
import { isContentTask } from "./task-conversation/model.ts";
import type { PlanReviewAsk } from "./task-conversation/WorkflowPlan.tsx";

import { useTaskReadSync } from "./task-read-sync.ts";
import { scopeFailureState } from "./scope-failure.ts";
import {
  type TaskListOlder,
  type TaskListToolbar,
  useTaskList,
} from "./task-list/use-task-list.ts";
import { WORK_VIEWS, type WorkView } from "./work-address.ts";
import { WorkTabs } from "./WorkTabs.tsx";
import { PageWithRail } from "@/components/page-rail/page-rail";
import { TasksRail } from "./page-rails.tsx";
import { DeliveryReportMenu } from "./DeliveryReportMenu.tsx";
import { type LandingSearch, parseLanding } from "../notifications/landing.ts";
import { openStepApproval } from "./task-step-approval/model.ts";
import { useLandingArrival } from "../notifications/useLandingArrival.ts";
import { useTaskLanding } from "../notifications/useTaskLanding.ts";
import {
  LoadFailed,
  LoadingArea,
  OfflineRead,
} from "../shell/offline-read.tsx";

const ArtifactLink = createLink(ArtifactPreview);

const TaskConversation = lazy(() =>
  import("./task-conversation/TaskConversation.tsx").then((module) => ({
    default: module.TaskConversation,
  }))
);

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
  const scope = useProtectedScope();
  const scopeRestore = useRestoreOrganizationScope();
  const scopeKey = `${scope.sessionGeneration}:${scope.organizationId}`;
  const draft = useMemo(
    (): { current: ComposerDraft | null } => ({ current: null }),
    [scopeKey, composing, target?.versionId],
  );
  useEffect(() => () => draft.current?.uploads.close(), [draft]);
  if (composing) {
    return (
      <NewTaskComposer
        key={`${scopeKey}:${target?.versionId}`}
        draft={draft}
        target={target}
      />
    );
  }
  return taskId === undefined
    ? (
      <TaskListPage
        key={scopeKey}
        scopeRestore={scopeRestore}
      />
    )
    : (
      <ResolvedDetail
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

const SHORT_TASK_ID = /^[0-9a-f]{8}$/i;

function ResolvedDetail(props: ComponentProps<typeof Detail>) {
  const scope = useProtectedScope();
  const api = useBakeryApi();
  const short = SHORT_TASK_ID.test(props.id);
  const lookup = useQuery({
    ...tasksListQueryOptions(api, scope, { search: props.id }),
    enabled: short && scope.organizationId !== null,
  });
  if (short && lookup.isPending && scope.organizationId !== null) {
    return <Skeleton className="m-6 h-24" />;
  }
  const prefix = props.id.toLowerCase();
  const match = short
    ? lookup.data?.items.find((task) => task.id.startsWith(prefix))
    : undefined;
  return <Detail {...props} id={match?.id ?? props.id} />;
}

function useOnline() {
  return useConnectivity() === "online";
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
  const [reviewAsk, setReviewAsk] = useState<PlanReviewAsk>(null);
  const [shownArtifactId, setShownArtifactId] = useState<string | null>(null);
  const reviewStep = () => {
    setReviewingStep(true);
    globalThis.setTimeout(() => {
      const heading = document.getElementById("step-approval-heading");
      heading?.scrollIntoView({ block: "start" });
      heading?.focus();
    }, 0);
  };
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
  const landingApprovalId = landingStep?.kind === "approval"
    ? landingStep.id
    : null;
  const landingRunId = query.data?.currentRunId ?? null;
  const landingApprovals = useQuery({
    ...approvalsQueryOptions(api, scope, id),
    enabled: landingApprovalId !== null && landingRunId !== null &&
      scope.organizationId !== null,
  });
  const landsOnStepApproval = landingApprovalId !== null &&
    landingRunId !== null &&
    openStepApproval(landingApprovals.data?.items ?? [], landingRunId)?.id ===
      landingApprovalId;
  useEffect(() => {
    if (landsOnStepApproval) setReviewingStep(true);
  }, [landsOnStepApproval]);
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
  const loadingRows = (
    <div
      aria-busy="true"
      aria-label={t("tasks.detail.loading")}
      className="flex flex-col gap-4"
    >
      {[0, 1, 2].map((row) => <Skeleton className="h-10 w-full" key={row} />)}
    </div>
  );
  const detailFrame = (
    state: ComponentProps<typeof TaskSessionView>["state"],
    body: ReactNode,
  ) => (
    <TaskSessionView
      layout={viewport === "phone" ? "sheet" : "rail"}
      title={t("tasks.detail.pageTitle")}
      breadcrumbs={[
        { label: t("tasks.queue.title"), href: "/tasks" },
        { label: t("tasks.detail.pageTitle") },
      ]}
      state={state}
      messages={[]}
    >
      {body}
    </TaskSessionView>
  );
  const task = query.data;
  if (task && !missing && !forbidden) {
    return (
      <Suspense fallback={detailFrame("loading", loadingRows)}>
        <TaskConversation
          task={task}
          references={references}
          questionDefaults={questionDefaults}
          planOpen={landingStep?.kind === "question" ||
            landingStep?.kind === "approval"}
          arrivedToReply={landingStep?.kind === "message"}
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
                <Notice tone="information">
                  {t("notifications.landing.partGone")}
                </Notice>
              )}
            </>
          }
          onReviewStep={() => {
            setReviewAsk(null);
            reviewStep();
          }}
          onReviewPlan={(ask) => {
            setReviewAsk(ask);
            reviewStep();
          }}
          state={syncConnectivity === "reconnecting" ? "reconnecting" : "ready"}
          renderStepReview={() =>
            reviewingStep && task.currentRunId
              ? (
                <StepApprovalPane
                  key={`${task.currentRunId}-${reviewAsk ?? "review"}`}
                  initialAsk={reviewAsk}
                  content={isContentTask(task)}
                  description={task.description}
                  taskId={id}
                  runId={task.currentRunId}
                  online={online}
                  onClose={() => setReviewingStep(false)}
                  onDecided={(decision, announcement) => {
                    setReviewingStep(false);
                    setDecisionNote(
                      announcement ??
                        t(`tasks.stepApproval.announce.${decision}`),
                    );
                    globalThis.setTimeout(
                      () =>
                        document.getElementById("task-run-heading")?.focus(),
                      0,
                    );
                  }}
                />
              )
              : null}
          taskContent={task.currentRunId && isContentTask(task)
            ? (
              <>
                {reviewingStep ? null : (
                  <RunMediaPanel
                    key={`video-${task.currentRunId}`}
                    taskId={id}
                    runId={task.currentRunId}
                  />
                )}
                <TaskArtifactPane
                  key={task.currentRunId}
                  taskId={id}
                  runId={task.currentRunId}
                  drafts={contentDrafts(t)}
                  connectivity={syncConnectivity}
                  onShown={setShownArtifactId}
                />
              </>
            )
            : undefined}
          extras={
            <>
              <div aria-live="polite" role="status" className="sr-only">
                {arrival}
              </div>
              <div
                aria-live="polite"
                role="status"
                className="sr-only"
                data-ui-region="step-approval-announcement"
              >
                {decisionNote}
              </div>
              {!online && (
                <Notice tone="warning">
                  {t("tasks.live.offline")}
                </Notice>
              )}
              {query.isError && (
                <Notice
                  tone="warning"
                  action={
                    <Button
                      variant="outline"
                      onClick={() => void query.refetch()}
                    >
                      {t("tasks.live.retry")}
                    </Button>
                  }
                >
                  {t("tasks.detail.refreshFailed")}
                </Notice>
              )}
              <TaskLiveReads
                task={task}
                enabled={!query.isError && valid}
                landingStepId={landingStepId}
                onReviewStep={reviewStep}
                onConnectivity={setSyncConnectivity}
                artifacts={task.currentRunId
                  ? (
                    <TaskArtifacts
                      hideEmpty
                      taskId={id}
                      presentation="run"
                      runId={task.currentRunId}
                      drafts={isContentTask(task)
                        ? contentDrafts(t)
                        : undefined}
                      shownAbove={shownArtifactId}
                    />
                  )
                  : undefined}
              />
              {task.currentRunId
                ? null
                : <TaskArtifacts hideEmpty taskId={id} />}
            </>
          }
        />
      </Suspense>
    );
  }
  return detailFrame(
    forbidden
      ? "forbidden"
      : missing || query.isError || scopeFailure !== null
      ? "error"
      : query.isPending && online
      ? "loading"
      : "ready",
    forbidden
      ? <NoAccess page={t("tasks.queue.title")} />
      : missing
      ? (
        <NothingHereState
          title={t("tasks.detail.unavailable.title")}
          description={t("tasks.detail.unavailable.body")}
          action={{
            label: t("tasks.detail.unavailable.back"),
            onClick: () => void navigate(leaveDeadEnd({ to: "/tasks" })),
          }}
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
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                disabled={query.isFetching}
                aria-busy={query.isFetching || undefined}
                onClick={scopeFailure !== null
                  ? scopeRestore.retry
                  : () => void query.refetch()}
              >
                {t(
                  query.isFetching ? "tasks.live.retrying" : "tasks.live.retry",
                )}
              </Button>
              <Button
                variant="ghost"
                onClick={() => void navigate({ to: "/tasks" })}
              >
                {t("tasks.detail.unavailable.back")}
              </Button>
            </div>
          }
        />
      )
      : loadingRows,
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
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const repositories = useQuery({
    ...repositoriesListQueryOptions(api, scope, { limit: 100 }),
    enabled: enabled && runId !== null && task.repositoryId !== null,
  });
  const defaultBranch = repositories.data?.items.find((item) =>
    item.id === task.repositoryId
  )?.defaultBranch;
  const presets = useQuery({
    ...workflowPresetsQueryOptions(api, scope, task.repositoryId),
    enabled: enabled && runId !== null && task.repositoryId !== null,
  });
  const deliverPresetId = preferredDeliverPreset(
    presets.data?.items.map((item) => item.id) ?? [],
  );
  const observed = useTaskReadSync(task.id, runId);
  useEffect(() => {
    onConnectivity(observed);
  }, [observed, onConnectivity]);
  return runId
    ? (
      <TaskRunSection
        key={runId}
        content={isContentTask(task)}
        deliverPresetId={deliverPresetId}
        startRun={(onCancel, preselect, restart) => (
          <TaskStartRun
            key={restart === undefined ? task.id : `${task.id}:restart`}
            task={task}
            previousRun
            preselectPresetId={preselect}
            onCancel={onCancel}
            {...(restart === undefined ? {} : { restart })}
          />
        )}
        startFresh={task.repositoryId === null ? undefined : {
          branch: defaultBranch,
          loading: repositories.isLoading,
          form: (onCancel) => (
            <TaskStartRun
              key={task.id}
              task={task}
              previousRun
              onCancel={onCancel}
              startFresh={{ branch: defaultBranch }}
            />
          ),
        }}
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

export function TaskListScreen(
  { actions, busy, children, groups, older, onOpen, shown, tabs, toolbar }: {
    actions?: ReactNode;
    busy?: boolean;
    tabs?: ReactNode;
    shown?: number;
    toolbar?: TaskListToolbar;
    groups?: readonly TaskListGroup[];
    onOpen?: TaskListProps["onOpen"];
    older?: TaskListOlder;
    children?: ReactNode;
  },
) {
  const { translate: t } = useI18n();
  const viewLabel = (view: WorkView) => {
    const label = t(`tasks.list.view.${view}`);
    const count = toolbar?.counts[view];
    return count === undefined || count === "0" ? label : `${label} ${count}`;
  };
  return (
    <TaskList
      actions={actions}
      busy={busy}
      data-testid="task-list"
      footer={older
        ? (
          <Button
            aria-busy={older.busy || undefined}
            disabled={older.busy}
            onClick={older.onClick}
            variant="ghost"
          >
            {t("tasks.list.older")}
          </Button>
        )
        : undefined}
      groups={groups}
      onOpen={onOpen}
      tabs={tabs}
      summary={shown === undefined
        ? undefined
        : t("tasks.list.shown", { count: shown })}
      lead={t("tasks.queue.lead")}
      title={t("tasks.queue.title")}
      toolbar={toolbar
        ? (
          <>
            <TaskSearch
              clearLabel={t("core.actions.clearSearch")}
              label={t("tasks.list.search")}
              onSearch={toolbar.onSearch}
              value={toolbar.search}
            />
            <ToggleGroup
              aria-label={t("tasks.list.show")}
              type="single"
              variant="outline"
              value={toolbar.view}
              onValueChange={(value) => {
                if (value === "") return;
                toolbar.onView(
                  WORK_VIEWS.find((view) => view === value) ?? "all",
                );
              }}
              className="w-full flex-wrap sm:w-auto"
            >
              {[
                { value: "all", label: t("tasks.list.view.all") },
                ...WORK_VIEWS.map((view) => ({
                  value: view,
                  label: viewLabel(view),
                })),
              ].map((option) => (
                <ToggleGroupItem
                  key={option.value}
                  value={option.value}
                  className="flex-auto pointer-coarse:h-11 sm:flex-none"
                >
                  {option.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <TaskFilter toolbar={toolbar} />
          </>
        )
        : undefined}
    >
      {children}
    </TaskList>
  );
}

function TaskFilter({ toolbar }: { toolbar: TaskListToolbar }) {
  const { translate: t } = useI18n();
  const mineId = useId();
  const repositoryId = useId();
  const active = (toolbar.mine ? 1 : 0) + (toolbar.repository ? 1 : 0);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" className="pointer-coarse:h-11">
          <ListFilterIcon aria-hidden="true" />
          {t("tasks.list.filter")}
          {active === 0
            ? null
            : (
              <Badge variant="secondary" className="tabular-nums">
                {active}
              </Badge>
            )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-72 flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor={repositoryId}>{t("tasks.list.repository")}</Label>
          <NativeSelect
            id={repositoryId}
            className="w-full"
            value={toolbar.repository ?? ""}
            onChange={(event) =>
              toolbar.onRepository(event.target.value || undefined)}
          >
            <NativeSelectOption value="">
              {t("tasks.list.anyRepository")}
            </NativeSelectOption>
            {toolbar.repositories.map((repository) => (
              <NativeSelectOption key={repository.id} value={repository.id}>
                {repository.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex items-center gap-2">
          <Checkbox
            id={mineId}
            checked={toolbar.mine}
            onCheckedChange={(checked) => toolbar.onMine(checked === true)}
          />
          <Label htmlFor={mineId}>{t("tasks.list.mine")}</Label>
        </div>
        {active === 0 ? null : (
          <Button
            variant="ghost"
            size="sm"
            className="self-start pointer-coarse:h-11"
            onClick={() => {
              toolbar.onRepository(undefined);
              toolbar.onMine(false);
            }}
          >
            {t("tasks.list.clearFilters")}
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}

function TaskSearch(
  { clearLabel, label, onSearch, value }: {
    clearLabel: string;
    label: string;
    onSearch: (value: string) => void;
    value: string;
  },
) {
  const field = useRef<HTMLInputElement>(null);
  return (
    <div className="relative min-w-0 flex-[1_1_16rem]">
      <Input
        ref={field}
        type="search"
        aria-label={label}
        maxLength={200}
        placeholder={label}
        value={value}
        onChange={(event) => onSearch(event.target.value)}
        className="pe-9 pointer-coarse:h-11 [&::-webkit-search-cancel-button]:hidden"
      />
      {value === "" ? null : (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={clearLabel}
          onClick={() => {
            onSearch("");
            field.current?.focus();
          }}
          className="absolute inset-y-0 end-1 my-auto"
        >
          <XIcon aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}

function TaskListPage(
  { scopeRestore }: { scopeRestore: OrganizationScopeRestore },
) {
  const { translate: t } = useI18n();
  const navigate = useNavigate();
  const list = useTaskList(scopeRestore);
  const { state } = list;
  const phone = useShellViewport() === "phone";
  const newTask = (
    <Button
      variant="default"
      onClick={() => void navigate({ to: "/tasks/new" })}
    >
      {t("tasks.queue.newTask")}
    </Button>
  );
  const skeleton = (
    <div
      aria-busy="true"
      aria-label={t("tasks.inbox.loading")}
      className="flex flex-col gap-4"
    >
      {[0, 1, 2, 3, 4].map((row) => (
        <Skeleton className="h-10 w-full" key={row} />
      ))}
    </div>
  );
  const offline = state === "offline" || state === "reconnecting";
  const outOfDate = (
    <Notice tone="warning">
      {t(
        state === "offline"
          ? "tasks.inbox.offline"
          : "tasks.inbox.reconnecting",
      )}
    </Notice>
  );
  const failure = (
    <LoadFailedState
      scene="server-error"
      title={t("tasks.error.title")}
      description={t("tasks.error.description")}
      action={{
        label: t(list.retrying ? "tasks.live.retrying" : "tasks.live.retry"),
        onClick: list.retry,
        busy: list.retrying,
      }}
    />
  );
  const noneText = list.term
    ? t("tasks.list.none.search", { term: list.term })
    : list.view !== "all"
    ? t(`tasks.list.none.${list.view}`)
    : list.toolbar.mine
    ? t("tasks.list.none.mine")
    : list.toolbar.repository
    ? t("tasks.list.none.repository")
    : null;
  const nothing = list.firstUse
    ? (
      <div
        data-slot="tasks-empty"
        className="flex flex-col items-center gap-4 pb-6"
      >
        <NothingHereState
          scene="empty-tasks"
          title={t("tasks.queue.empty.none.title")}
          description={t("tasks.queue.empty.none.body")}
        />
        {newTask}
      </div>
    )
    : noneText === null
    ? skeleton
    : (
      <p role="status" className="text-sm text-muted-foreground">
        {noneText}
      </p>
    );
  const block = state === "forbidden"
    ? <NoAccess page={t("tasks.queue.title")} />
    : state === "error"
    ? failure
    : list.unread
    ? state === "offline"
      ? <OfflineRead message={t("shell.states.areaOfflineWork")} page />
      : skeleton
    : list.none
    ? offline
      ? <div className="flex flex-col gap-4">{outOfDate}{nothing}</div>
      : nothing
    : offline
    ? outOfDate
    : null;
  const bare = list.broken || list.firstUse;
  const screen = (
    <TaskListScreen
      actions={bare ? undefined : (
        <>
          {phone ? null : newTask}
          <DeliveryReportMenu />
        </>
      )}
      tabs={<WorkTabs selected="tasks" />}
      busy={list.refreshing}
      groups={list.groups}
      older={list.older}
      onOpen={list.open}
      shown={bare || list.unread ? undefined : list.shown}
      toolbar={bare ? undefined : list.toolbar}
    >
      {block}
    </TaskListScreen>
  );
  return bare
    ? screen
    : <PageWithRail rail={<TasksRail />}>{screen}</PageWithRail>;
}

function TaskOutputLink(
  { taskId, artifact, onView }: {
    taskId: string;
    artifact: ArtifactResponse;
    onView: () => void;
  },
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
      onClick={(event) => openInViewer(event, onView)}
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
    shownAbove = null,
  }: {
    shownAbove?: string | null;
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
  const openInPanel = useOpenArtifactInPanel();
  const view = (artifact: ArtifactResponse) => openInPanel?.(artifact.id);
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
    <div
      className="flex flex-col gap-2"
      aria-label={t("tasks.live.artifacts")}
      id={presentation === "run" ? "task-run-artifacts" : undefined}
      tabIndex={presentation === "run" ? -1 : undefined}
    >
      {isPending
        ? (
          <LoadingArea>
            <div
              aria-busy="true"
              aria-label={t("tasks.live.artifactsLoading")}
              className="flex flex-col gap-2"
            >
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          </LoadingArea>
        )
        : failed
        ? forbidden ? <OutputsNoAccess /> : (
          <LoadFailedState
            size="panel"
            title={t("tasks.live.artifactsError")}
            action={{
              label: t("tasks.live.retry"),
              onClick: () => {
                if (query.isError) void query.refetch();
                attached.retry();
              },
            }}
          />
        )
        : (
          <>
            {empty && <p className="text-sm">{t("tasks.live.noArtifacts")}</p>}
            {attached.items.length > 0 && (
              <AttachedFiles
                taskId={taskId}
                artifacts={attached.items}
                hasMore={attached.hasMore}
                loadingMore={attached.loadingMore}
                onLoadMore={attached.loadMore}
              />
            )}
            {presentation === "run"
              ? outputs.length > 0 && (
                <TaskRunFiles
                  artifactShownAbove={shownAbove}
                  artifacts={outputs}
                  onView={view}
                  taskId={taskId}
                  titleOf={titleOf}
                />
              )
              : outputs.map((artifact) => (
                <TaskOutputLink
                  key={artifact.id}
                  taskId={taskId}
                  artifact={artifact}
                  onView={() => view(artifact)}
                />
              ))}
          </>
        )}
      {(cursors.length > 1 || !!query.data?.nextCursor) && (
        <nav
          aria-label={t("tasks.live.controls")}
          className="flex items-center gap-2"
        >
          <Button
            variant="outline"
            size="sm"
            disabled={cursors.length <= 1 || query.isFetching || !online}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            {t("projects.onboarding.pagination.previous")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!query.data?.nextCursor || query.isError ||
              query.isFetching || !online}
            onClick={() => {
              if (query.data?.nextCursor) {
                setCursors([...cursors, query.data.nextCursor]);
              }
            }}
          >
            {t(
              query.isFetching || !online
                ? "projects.onboarding.pagination.loading"
                : "projects.onboarding.pagination.next",
            )}
          </Button>
        </nav>
      )}
    </div>
  );
}

// Work queue presentation, shared with the /__fixtures__/work/queue design
// fixture so the fixture renders this production view.
