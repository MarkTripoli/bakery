import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { createPortal } from "react-dom";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronUpIcon,
  ListChecksIcon,
  LoaderCircleIcon,
  SquarePenIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { NothingHereState } from "@/components/states";
import type { TaskResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  applicationQueryOptions,
  approvalsQueryOptions,
  conversationAccessQueryOptions,
  conversationMessagesQueryOptions,
  conversationParticipantsQueryOptions,
  conversationTurnsQueryOptions,
  coordinationPlansQueryOptions,
  effectiveAccessQueryOptions,
  planRevisionsQueryOptions,
  questionsQueryOptions,
  repositoryQueryOptions,
  runQueryOptions,
  everyRunStepQueryOptions,
  runStepsListQueryOptions,
  taskArtifactsAllQueryOptions,
} from "../../api/query.ts";
import { useLiveEvents } from "../../api/use-live-events.ts";
import { useConnectivity } from "../../app/connectivity.ts";
import { useShellViewport } from "../../app/responsive.ts";
import { WORK_HOME } from "../../shell/breadcrumb-paths.ts";
import { ShellFlushMain } from "../../shell/shell-slots.tsx";
import { NowLineOutlet, NowLineProvider } from "../now-line-slot.tsx";
import {
  RUN_START_HEADING_ID,
  RunDockOutlet,
  RunDockProvider,
} from "../task-run-dock/run-dock.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useSession } from "../../app/session-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { presetCopy } from "../task-composer-labels.ts";
import {
  LoadingArea,
  useOffline,
  waitsForConnection,
} from "../../shell/offline-read.tsx";
import { StartedByAgent } from "../task-activity/StartedByAgent.tsx";
import { TaskFromIssue } from "../TaskFromIssue.tsx";
import { latestFailedStep } from "./failed-step.ts";
import { TaskBrief } from "./TaskBrief.tsx";
import { useMentionField } from "../../mentions/useMentionField.tsx";
import { Composer, MESSAGE_FIELD_ID } from "./Composer.tsx";
import { PeopleAddedDialog } from "../../mentions/PeopleAddedDialog.tsx";
import {
  browserDraftStore,
  type Draft,
  type DraftIntent,
  draftKey,
  loadDraft,
  saveDraft,
} from "./draft.ts";
import {
  answerText,
  approvalFor,
  chronological,
  commandFailure,
  contentStage,
  currentStage,
  expiredApproval,
  isContentTask,
  latestRevision,
  participantsOf,
  planBody,
  type PlanRefusal,
  planRefusal,
  questionOptions,
  runStartedAfter,
  stageEnding,
  stageHold,
  stagesOf,
  stageWait,
  videoStage,
} from "./model.ts";
import { StageStrip } from "./StageStrip.tsx";
import {
  type PlanDecision,
  type PlanPhase,
  usePlanRevision,
} from "./PlanRevisionPanel.tsx";
import { Participants } from "./Participants.tsx";
import {
  MessageProposals,
  ProposalsProvider,
  UnplacedProposals,
} from "./ProposalSection.tsx";
import { QuestionAnswer } from "./QuestionAnswer.tsx";
import { RequestsForYou } from "../task-requests/RequestsForYou.tsx";
import { rereadRequests } from "../task-requests/reread.ts";

import { TASK_READS, useQuestionAnswers } from "./useQuestionAnswers.ts";
import {
  statusShowsStage,
  taskStatusOf,
  taskStatusTone,
} from "./task-status.ts";
import { TaskStatusBadge } from "./TaskStatusBadge.tsx";
import { TaskFrame, type TaskFrameState } from "./TaskFrame.tsx";
import { Notice } from "./Notice.tsx";
import { TranscriptMessage } from "./TranscriptMessage.tsx";
import { TaskCoordinationPage } from "../task-coordination/TaskCoordinationPage.tsx";
import { mediaUnreadable, useRunMedia } from "../task-media/use-run-media.ts";
import { stoppedAtRecutLimit } from "../task-media/recut-limit.ts";
import { TurnStatus } from "./TurnStatus.tsx";
import { useStepApproval } from "../task-step-approval/use-step-approval.ts";
import { othersSeatLine } from "../task-step-approval/others-seat-line.ts";
import { waitingStepOf } from "../task-waiting/agent-wait.ts";
import { stepTitle } from "../task-timeline.ts";
import { decisionOf, runOutcome } from "../task-step-approval/model.ts";
import { decidedPlanSignoff, planFooterPlace } from "./workflow-plan.ts";
import {
  type PlanReviewAsk,
  useWorkflowPlan,
  WORKFLOW_PLAN_ID,
  WorkflowPlan,
} from "./WorkflowPlan.tsx";
import { ToolButtons, ToolPanel } from "../task-tools/ToolPanel.tsx";
import { ToolContent } from "../task-tools/ToolContent.tsx";
import { TaskPreviewTool } from "../task-tools/TaskPreviewTool.tsx";
import { TaskArtifactsTool } from "../task-tools/TaskArtifactsTool.tsx";
import { TaskChatTool } from "../task-tools/TaskChatTool.tsx";
import { NoAnsweringAgentNotice } from "../task-tools/TaskChatViews.tsx";
import { NO_ANSWERING_AGENT } from "../task-tools/side-chat-model.ts";
import { TaskSimulatorTool } from "../task-tools/TaskSimulatorTool.tsx";
import {
  OpenArtifactInPanel,
  OpenArtifactsInPanel,
} from "../task-tools/open-artifact.ts";
import { OpenChangesInPanel } from "../task-tools/open-changes.ts";
import { DockedTool } from "../task-tools/DockedTool.tsx";
import { TaskMenu } from "../task-tools/TaskMenu.tsx";
import type { TaskTool } from "../task-tools/tools.ts";
import {
  decodePanelItem,
  encodePanelItem,
  OpenInPanel,
  PANEL_ITEM_TOOL,
  type PanelItem,
  taskPanelSearch,
} from "../task-tools/panel-item.ts";
import { PanelWide } from "../task-tools/PanelDetail.tsx";
import { PanelItemDetail } from "../task-tools/PanelItemDetail.tsx";
import { ReasoningBlock } from "./ReasoningBlock.tsx";
import { useTaskPatch } from "../task-tools/useTaskPatch.ts";

const POLL_MS = 3_000;
/** While the event stream is live it drives reads; polling is a slow backstop. */
const LIVE_POLL_MS = 10_000;

type Pending<Input> = { key: string; input: Input };

const FOCUS_TRIES = 30;

function focusWhenShown(id: string, tries = FOCUS_TRIES) {
  const target = globalThis.document.getElementById(id);
  if (target !== null && target.isConnected) {
    target.scrollIntoView({ block: "start" });
    target.focus({ preventScroll: true });
    return;
  }
  if (tries > 0) {
    globalThis.requestAnimationFrame(() => focusWhenShown(id, tries - 1));
  }
}

function useDetachedNode(slot: string, className: string) {
  const [node] = useState(() => {
    const element = globalThis.document.createElement("div");
    element.dataset.slot = slot;
    element.className = className;
    return element;
  });
  return node;
}

function NodeHost({ node }: Readonly<{ node: HTMLElement }>) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const parent = host.current;
    if (parent === null) return;
    parent.appendChild(node);
    return () => {
      if (node.parentElement === parent) parent.removeChild(node);
    };
  }, [node]);
  return <div ref={host} className="contents" />;
}

/**
 * The task conversation workspace: paged transcript, queued or active turn
 * status, plan revision decisions, durable questions, stage strip and the
 * private-draft composer. Every state shown here is read from the server; the
 * panel only sends the typed requests and re-reads.
 */
export function TaskConversation(
  {
    banner,
    onReviewStep,
    onReviewPlan,
    extras,
    taskContent,
    given,
    planOpen = false,
    arrivedToReply = false,
    questionDefaults,
    references,
    renderStepReview,
    state = "ready",
    task,
  }: {
    renderStepReview?: () => ReactNode;
    /** A notice that belongs right under the stages, such as a landing's. */
    banner?: ReactNode;
    onReviewStep?: () => void;
    onReviewPlan?: (ask: PlanReviewAsk) => void;
    planOpen?: boolean;
    arrivedToReply?: boolean;
    /** Transcript-end content: run controls, output and artifacts. */
    extras?: ReactNode;
    taskContent?: ReactNode;
    given?: ReactNode;
    /** Option preselected per question id; a design fixture supplies it. */
    questionDefaults?: Readonly<Record<string, string>>;
    /** Task reference text by id; a design fixture supplies Paper's keys. */
    references?: Readonly<Record<string, string>>;
    state?: TaskFrameState;
    task: TaskResponse;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const session = useSession();
  const cache = useQueryClient();
  const { translate: t, locale } = useI18n();
  const organizationId = scope.organizationId;
  const principalId = session.identity?.principalId ?? null;
  const conversationId = task.conversationId;
  const connectivity = useConnectivity();
  const online = connectivity === "online";
  const offline = useOffline();
  const enabled = organizationId !== null;
  const refreshRef = useRef<() => void>(() => {});
  const live = useLiveEvents(
    [{ type: "task", id: task.id }, {
      type: "conversation",
      id: conversationId,
    }],
    () => refreshRef.current(),
  );
  const poll = online ? (live === "live" ? LIVE_POLL_MS : POLL_MS) : false;

  const messages = useInfiniteQuery({
    ...conversationMessagesQueryOptions(api, scope, conversationId),
    enabled,
    refetchInterval: poll,
  });
  const turns = useQuery({
    ...conversationTurnsQueryOptions(api, scope, conversationId),
    enabled,
    refetchInterval: poll,
  });
  const plans = useQuery({
    ...planRevisionsQueryOptions(api, scope, task.id),
    enabled,
    refetchInterval: poll,
  });
  const approvals = useQuery({
    ...approvalsQueryOptions(api, scope, task.id),
    enabled,
    refetchInterval: poll,
  });
  const questions = useQuery({
    ...questionsQueryOptions(api, scope, task.id),
    enabled,
    refetchInterval: poll,
  });

  const participants = useQuery({
    ...conversationParticipantsQueryOptions(api, scope, conversationId),
    enabled,
    refetchInterval: poll,
  });
  const coordination = useQuery({
    ...coordinationPlansQueryOptions(api, scope, task.id),
    enabled,
    refetchInterval: poll,
  });

  const refresh = () => {
    void rereadRequests(cache, organizationId, task.currentRunId);
    return cache.invalidateQueries({
      predicate: ({ queryKey }) =>
        queryKey[0] === "protected" && queryKey[2] === organizationId &&
        TASK_READS.has(String(queryKey[3])),
    });
  };
  refreshRef.current = () => void refresh();

  // ---- draft -------------------------------------------------------------
  const store = useMemo(() => browserDraftStore(), []);
  const key = organizationId !== null && principalId !== null
    ? draftKey(organizationId, principalId, task.id)
    : null;
  const [draft, setDraftState] = useState<Draft>(() =>
    key === null ? loadDraft(undefined, "") : loadDraft(store, key)
  );
  const loadedKey = useRef(key);
  useEffect(() => {
    if (key !== null && loadedKey.current !== key) {
      loadedKey.current = key;
      setDraftState(loadDraft(store, key));
    }
  }, [key, store]);
  const setDraft = (next: Draft) => {
    setDraftState(next);
    if (key !== null) saveDraft(store, key, next);
  };
  const [sendPhase, setSendPhase] = useState<
    "idle" | "sending" | "unknown" | "forbidden" | "error"
  >(draft.sendId === null ? "idle" : "unknown");
  const moveToMessage = (text: string) => {
    setDraft({
      ...draft,
      body: draft.body.trim() === "" ? text : `${draft.body}\n\n${text}`,
      intent: "ask",
    });
    if (sendPhase === "error" || sendPhase === "forbidden") {
      setSendPhase("idle");
    }
    globalThis.document.getElementById(MESSAGE_FIELD_ID)?.focus();
  };
  const addToMessage = (text: string) => {
    const body = draft.body.trim() === ""
      ? text
      : `${draft.body.trimEnd()}\n\n${text}`;
    setDraft({ ...draft, body });
    if (sendPhase === "error" || sendPhase === "forbidden") {
      setSendPhase("idle");
    }
    if (phone) closeTool();
    globalThis.setTimeout(() => {
      const field = globalThis.document.getElementById(MESSAGE_FIELD_ID);
      if (!(field instanceof HTMLTextAreaElement)) return;
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
      field.scrollIntoView({ block: "nearest" });
    }, 0);
  };
  const sendToTaskState = sendPhase === "forbidden"
    ? "refused"
    : sendPhase === "sending" || sendPhase === "unknown"
    ? "pending"
    : "ready";
  const mentionField = useMentionField({
    source: { kind: "conversation", id: conversationId },
    value: draft.body,
    onValue: (body) => {
      setDraft({ ...draft, body });
      if (sendPhase === "error" || sendPhase === "forbidden") {
        setSendPhase("idle");
      }
    },
    offline: !online,
    disabled: sendPhase === "sending" || sendPhase === "unknown",
  });
  // The link to the people a mention added is for someone who may share the conversation.
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const canChooseAnsweringAgent = access.data?.role === "admin";
  const canShare = access.data?.capabilities.includes("conversation:share") ===
    true;
  const canWrite = access.data?.capabilities.includes("task:write") === true;
  const canDecideProposals =
    access.data?.capabilities.includes("workflow:manage") === true;
  const added = useQuery({
    ...conversationAccessQueryOptions(api, scope, conversationId),
    enabled: canShare && Boolean(scope.organizationId),
  });
  const [addedOpen, setAddedOpen] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const send = async () => {
    if (organizationId === null || draft.body.trim() === "") return;
    const sendId = draft.sendId !== null && draft.sendBody === draft.body
      ? draft.sendId
      : crypto.randomUUID();
    const frozen: Draft = { ...draft, sendId, sendBody: draft.body };
    setDraft(frozen);
    setSendPhase("sending");
    const result = await api.createMessage({
      organizationId,
      conversationId,
      idempotencyKey: sendId,
      input: {
        body: frozen.body.trim(),
        clientMessageId: sendId,
        intent: frozen.intent === "ask" ? "agent_request" : "discussion",
        ...(mentionField.mentions.length > 0
          ? {
            mentions: mentionField.mentions.map((mention) =>
              mention.principalId
            ),
          }
          : {}),
      },
    });
    if (!alive.current) return;
    if (result.ok) {
      mentionField.clear();
      setDraft({ ...frozen, body: "", sendId: null, sendBody: null });
      setSendPhase("idle");
      void refresh();
      return;
    }
    const failure = commandFailure(result.error);
    if (failure === "unknown") return setSendPhase("unknown");
    setDraft({ ...frozen, sendId: null, sendBody: null });
    // The server refused a mention and wrote nothing: the draft stays, the
    // refused names turn red and say why.
    if (mentionField.refuse(result.error)) return setSendPhase("idle");
    setSendPhase(failure === "forbidden" ? "forbidden" : "error");
  };

  // ---- turns -------------------------------------------------------------
  const turnItems = turns.data?.items ?? [];
  const liveTurn = turnItems.find((turn) =>
    turn.status === "queued" || turn.status === "active" ||
    turn.status === "cancel_requested"
  );
  const lastTurn = turnItems[0];
  const [canceling, setCanceling] = useState(false);
  const [cancelConflict, setCancelConflict] = useState(false);
  const cancelTurn = async () => {
    if (organizationId === null || !liveTurn) return;
    setCanceling(true);
    setCancelConflict(false);
    const result = await api.cancelConversationTurn({
      organizationId,
      turnId: liveTurn.id,
      version: liveTurn.version,
      idempotencyKey: `${liveTurn.id}:cancel:${liveTurn.version}`,
    });
    if (!alive.current) return;
    setCanceling(false);
    if (!result.ok && commandFailure(result.error) !== "unknown") {
      setCancelConflict(true);
    }
    void refresh();
  };

  // ---- plan revision -----------------------------------------------------
  const revision = latestRevision(plans.data?.items ?? []);
  const approval = revision
    ? approvalFor(revision, approvals.data?.items ?? [])
    : undefined;
  const [decision, setDecision] = useState<
    {
      revision: number;
      phase: PlanPhase;
      done: PlanDecision | null;
    } | null
  >(null);
  const [obsolete, setObsolete] = useState<number | null>(null);
  const [refusal, setRefusal] = useState<PlanRefusal | null>(null);
  // Pending decisions are scoped to the approval id and version they were
  // sent for; another approval always gets the person's current choice and a
  // fresh idempotency key.
  const pendingDecision = useRef<
    | (Pending<{ decision: PlanDecision; comment?: string }> & {
      approvalId: string;
      version: number;
    })
    | null
  >(null);
  const decide = async (choice: PlanDecision, comment: string | undefined) => {
    if (organizationId === null || !revision || !approval) return;
    const held = pendingDecision.current;
    const reusable = held !== null && held.approvalId === approval.id &&
      held.input.decision === choice &&
      (held.input.comment ?? undefined) === (comment || undefined);
    const next = reusable ? held : {
      key: crypto.randomUUID(),
      approvalId: approval.id,
      version: approval.version,
      input: { decision: choice, ...(comment ? { comment } : {}) },
    };
    pendingDecision.current = next;
    setRefusal(null);
    setDecision({ revision: revision.revision, phase: "deciding", done: null });
    const result = await api.decideApproval({
      organizationId,
      approvalId: approval.id,
      idempotencyKey: next.key,
      input: { ...next.input, expectedVersion: next.version },
    });
    if (!alive.current) return;
    if (result.ok) {
      pendingDecision.current = null;
      setObsolete(null);
      // Read the approval back before the decision shows as done. The start
      // form takes its approval id from the same read, so "approved" on screen
      // never leads a start that would go out without the approval it needs.
      await refresh();
      if (!alive.current) return;
      setDecision({
        revision: revision.revision,
        phase: "idle",
        done: next.input.decision,
      });
      return;
    }
    const failure = commandFailure(result.error);
    if (failure === "unknown") {
      setDecision({
        revision: revision.revision,
        phase: "unknown",
        done: null,
      });
      // The server may have applied it; the next read settles the notice.
      void refresh();
      return;
    }
    pendingDecision.current = null;
    setRefusal(planRefusal(result.error));
    if (failure === "conflict") setObsolete(revision.revision);
    setDecision({
      revision: revision.revision,
      phase: failure === "conflict"
        ? "conflict"
        : failure === "forbidden"
        ? "forbidden"
        : "error",
      done: null,
    });
    void refresh();
  };
  const retryDecision = () => {
    const pending = pendingDecision.current;
    if (pending && approval && pending.approvalId === approval.id) {
      void decide(pending.input.decision, pending.input.comment);
    }
  };

  // ---- questions ---------------------------------------------------------
  const { phases: answers, answer, retry: retryAnswer } = useQuestionAnswers(
    organizationId,
    refresh,
  );

  // ---- planning only -----------------------------------------------------
  const viewport = useShellViewport();
  const phone = viewport === "phone";
  const desktop = viewport === "desktop";
  const navigate = useNavigate();
  const panelSearch = taskPanelSearch({ ...useSearch({ strict: false }) });
  const tool = panelSearch.tool ?? null;
  const item = panelSearch.item === undefined
    ? null
    : decodePanelItem(panelSearch.item);
  const panelOpen = tool !== null;
  const showPanel = useCallback(
    (next: TaskTool | null, nextItem: PanelItem | null, push: boolean) => {
      void navigate({
        to: "/tasks/$taskId",
        params: { taskId: task.id },
        search: (previous) => ({
          ...previous,
          tool: next ?? undefined,
          item: next === null || nextItem === null
            ? undefined
            : encodePanelItem(nextItem),
        }),
        replace: !push,
        resetScroll: false,
      });
    },
    [navigate, task.id],
  );
  const setTool = useCallback(
    (next: TaskTool | null) =>
      showPanel(next, null, next !== null && !panelOpen),
    [panelOpen, showPanel],
  );
  const closeTool = useCallback(() => showPanel(null, null, false), [
    showPanel,
  ]);
  const openInPanel = useCallback(
    (next: PanelItem) => showPanel(PANEL_ITEM_TOOL[next.kind], next, true),
    [showPanel],
  );
  const closeItem = useCallback(
    () => showPanel(tool, null, false),
    [showPanel, tool],
  );
  const openRunTool = useCallback(() => setTool("run"), [setTool]);
  const openRunStart = useCallback(() => {
    if (tool !== "run") setTool("run");
    focusWhenShown(RUN_START_HEADING_ID);
  }, [setTool, tool]);
  const [wide, setWide] = useState(false);
  const panelWidth = useMemo(
    () => ({ wide, toggle: () => setWide((value) => !value) }),
    [wide],
  );
  const [changesAt, setChangesAt] = useState(0);
  const reviewChanges = useCallback((file: number) => {
    setChangesAt(file);
    setTool("changes");
  }, [setTool]);
  const openChanges = useCallback(() => reviewChanges(0), [reviewChanges]);
  const artifactAt = item?.kind === "artifact" ? item.id : null;
  const artifactVersion = item?.kind === "artifact"
    ? item.version ?? null
    : null;
  const openArtifact = useCallback(
    (artifactId: string, versionId?: string) =>
      openInPanel(
        versionId === undefined
          ? { kind: "artifact", id: artifactId }
          : { kind: "artifact", id: artifactId, version: versionId },
      ),
    [openInPanel],
  );
  const planNode = useDetachedNode("task-plan", "flex flex-col gap-4");
  const runNode = useDetachedNode(
    "task-run",
    "flex flex-col gap-5 empty:hidden",
  );
  const contentNode = useDetachedNode(
    "task-content",
    "flex flex-col gap-4 empty:hidden",
  );
  const taskArtifacts = useQuery(
    taskArtifactsAllQueryOptions(api, scope, task.id),
  );
  const hasArtifacts = (taskArtifacts.data?.items.length ?? 0) > 0;
  const openArtifacts = useCallback(() => setTool("artifacts"), [setTool]);
  const showArtifact = useCallback((artifactId: string | null) => {
    if (artifactId === null) closeItem();
    else openInPanel({ kind: "artifact", id: artifactId });
  }, [closeItem, openInPanel]);
  const [wantedQuestion, setWantedQuestion] = useState<string | null>(null);
  useEffect(() => {
    if (wantedQuestion === null) return;
    const card = globalThis.document.querySelector<HTMLElement>(
      `[data-ui-component="questionCard"][data-question-id="${wantedQuestion}"]`,
    );
    card?.scrollIntoView({ block: "center" });
    card?.focus();
    setWantedQuestion(null);
  }, [wantedQuestion]);
  const [planningPending, setPlanningPending] = useState<boolean | null>(null);
  const [planningFailed, setPlanningFailed] = useState(false);
  const setPlanningOnly = async (value: boolean) => {
    if (organizationId === null) return;
    setPlanningPending(value);
    setPlanningFailed(false);
    const result = await api.updateTask({
      organizationId,
      id: task.id,
      version: task.version,
      idempotencyKey: crypto.randomUUID(),
      input: { planningOnly: value },
    });
    if (!alive.current) return;
    setPlanningPending(null);
    if (!result.ok) setPlanningFailed(true);
    void refresh();
  };

  // ---- view --------------------------------------------------------------
  const time = (iso: string) =>
    new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" })
      .format(new Date(iso));
  const failed = messages.error?.kind === "problem" &&
    messages.error.problem.status === 403;
  const transcript = chronological(messages.data?.pages ?? []);
  const loading = messages.isPending && !messages.isError;
  const hardError = messages.isError && messages.data === undefined;
  const stale = messages.isError && messages.data !== undefined;
  const sectionReads = [plans, approvals, questions];
  const sectionsLoading = sectionReads.some((read) =>
    read.isLoading || waitsForConnection(read)
  );
  const sectionForbidden = sectionReads.some((read) =>
    read.error?.kind === "problem" && read.error.problem.status === 403
  );
  const sectionError = !sectionForbidden &&
    sectionReads.some((read) => read.isError);
  const content = isContentTask(task);
  const run = useQuery({
    ...runQueryOptions(api, scope, task.currentRunId ?? ""),
    enabled: enabled && task.currentRunId !== null,
    refetchInterval: poll,
  });
  const taskRun = run.data !== undefined && run.data.taskId === task.id
    ? run.data
    : undefined;
  const planRunId = content || taskRun === undefined ? null : task.currentRunId;
  const workflowPlan = useWorkflowPlan(planRunId, poll);
  const planDocument = content ? null : workflowPlan.document;
  const runApproval = useStepApproval(
    task.id,
    taskRun === undefined ? null : task.currentRunId,
  );
  const planSignoff = decidedPlanSignoff(
    taskRun?.planSignoff,
    runApproval.approval !== null,
    decisionOf(runApproval.latest),
  );
  const contentSteps = useQuery({
    ...runStepsListQueryOptions(api, scope, task.currentRunId ?? "", {
      cursor: undefined,
      limit: 25,
    }),
    enabled: enabled && content && task.currentRunId !== null,
    refetchInterval: poll,
  });
  const failedRunSteps = useQuery({
    ...everyRunStepQueryOptions(api, scope, task.currentRunId ?? ""),
    enabled: enabled && !content && task.currentRunId !== null &&
      taskRun?.status === "failed",
  });
  const failedStep = content
    ? undefined
    : latestFailedStep(failedRunSteps.data?.items ?? []);
  const videoRead = useRunMedia(
    content && enabled ? task.currentRunId : null,
  );
  const runStatus = taskRun?.status;
  const recutStopped = stoppedAtRecutLimit(videoRead.data, runStatus);
  const videoUnreadable = mediaUnreadable(videoRead);
  const stagesUnknown = content && enabled && task.currentRunId !== null &&
    (videoRead.isPending || videoUnreadable);
  const stage = videoRead.data !== undefined
    ? videoStage(videoRead.data.stages, recutStopped)
    : content
    ? contentStage(
      task,
      (contentSteps.data?.items ?? []).map((step) => step.stepKey),
    )
    : currentStage(
      task,
      revision,
      (questions.data?.items ?? []).some((question) =>
        question.kind !== "approval" && question.status === "open"
      ),
      taskRun,
    );
  const openQuestions = (questions.data?.items ?? []).filter((question) =>
    question.kind !== "approval"
  ).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const shownQuestions = [
    ...openQuestions.filter((question) => question.status === "open"),
    ...openQuestions.filter((question) => question.status !== "open").slice(-2),
  ];
  const runEnded = runStatus === "completed" || runStatus === "failed" ||
    runStatus === "canceled" || runStatus === "needs_human";
  const runBlocked = runStatus === "blocked";
  const runPaused = runStatus === "paused";
  const runActive = task.currentRunId !== null && !runBlocked &&
    (runStatus === undefined
      ? task.status !== "completed" && task.status !== "failed" &&
        task.status !== "canceled"
      : !runEnded);
  const signoffOpen = planSignoff === "needed" && runApproval.approval !== null;
  const approvalIsMine = runApproval.approval?.mayDecide === true;
  const hold = stageHold(task, questions.data?.items ?? [], Date.now()) ??
    (approvalIsMine ? "approval" : undefined);
  const waitingOnOthers = runApproval.approval !== null && !approvalIsMine;
  const othersSeatRoute = runApproval.approval?.route ?? null;
  const othersSeat = othersSeatRoute === null
    ? null
    : runApproval.step
    ? stepTitle(t, runApproval.step)
    : othersSeatRoute.seatTitle;
  const ending = content ? undefined : stageEnding(taskRun, task.stopped);
  const statusWord = taskStatusOf({
    status: task.status,
    stopped: task.stopped || recutStopped,
    ending,
    hold,
    waitingOnOthers,
    runStatus,
    runActive,
    runPaused,
    runBlocked,
    decision: runOutcome(runApproval.latest, runStatus)?.decision,
  });
  const statusText = statusWord === "needsYou" && hold !== undefined
    ? t(
      hold === "approval"
        ? "tasks.conversation.stage.waitingApproval"
        : "tasks.conversation.stage.waitingAnswer",
    )
    : statusWord === "waitingOnOthers" && othersSeat !== null &&
        othersSeatRoute !== null
    ? othersSeatLine(
      t,
      locale,
      othersSeat,
      waitingStepOf(runApproval.steps)?.waitingFor ?? othersSeatRoute.deciders,
    )
    : t(`tasks.conversation.status.${statusWord}`);
  const statusLabel = !content &&
      (statusShowsStage(statusWord) || ending !== undefined) &&
      stage !== null
    ? t("tasks.conversation.status.withStage", {
      stage: ending === "failed" && failedStep !== undefined
        ? stepTitle(t, failedStep)
        : t(`tasks.conversation.stage.${stage}`),
      status: statusText,
    })
    : statusText;
  const openWorkflowPlan = useCallback(() => {
    if (tool !== "plan") setTool("plan");
    focusWhenShown(WORKFLOW_PLAN_ID);
  }, [setTool, tool]);
  const planWantsYou = planOpen ||
    (approval?.status === "open" && approval.mayDecide) ||
    taskRun?.planSignoff === "needed";
  const [landedFor, setLandedFor] = useState<string | null>(null);
  useEffect(() => {
    if (!planWantsYou || landedFor === task.id) return;
    setLandedFor(task.id);
    if (tool === null && (planOpen || !phone)) showPanel("plan", null, false);
  }, [landedFor, phone, planOpen, planWantsYou, showPanel, task.id, tool]);
  const statusBadge = (
    <TaskStatusBadge
      tone={taskStatusTone(statusWord)}
      word={statusWord}
      href={signoffOpen && planDocument !== null
        ? `#${WORKFLOW_PLAN_ID}`
        : undefined}
      onSelect={openWorkflowPlan}
      oneLine={phone}
    >
      {statusLabel}
    </TaskStatusBadge>
  );
  const [coordinationFor, setCoordinationFor] = useState<string | null>(null);
  const coordinationOpen = coordinationFor === task.id;
  const setCoordinationOpen = (open: boolean) =>
    setCoordinationFor(open ? task.id : null);
  const footerPlace = planFooterPlace(planDocument !== null, revision != null);
  const patch = useTaskPatch(
    task.id,
    task.currentRunId !== null,
    runActive,
    runActive ? poll : false,
  );
  const people = participantsOf(
    transcript.map((message) =>
      message.messageType === "user" ? message.authorId : null
    ),
    participants.data?.items ?? [],
    principalId,
    (id) =>
      id === principalId
        ? t("tasks.conversation.author.you")
        : t("tasks.conversation.author.member"),
  );
  const nameOf = (id: string | null): string | null =>
    id === null ? null : people.find((person) => person.id === id)?.name ??
      t("tasks.conversation.author.member");
  const author = (message: (typeof transcript)[number]) =>
    message.messageType === "user"
      ? message.authorId === principalId
        ? t("tasks.conversation.author.you")
        : nameOf(message.authorId) ?? ""
      : message.messageType === "system"
      ? t("tasks.conversation.author.system")
      : t("tasks.conversation.author.agent");
  const variant = (message: (typeof transcript)[number]) =>
    message.messageType === "user"
      ? "person" as const
      : message.messageType === "system"
      ? "system" as const
      : "agent" as const;
  const decidedApprovals = (approvals.data?.items ?? [])
    .filter((item) =>
      item.subjectType === "run_step" &&
      item.subjectId === task.currentRunId && item.decidedAt != null &&
      decisionOf(item) !== null
    )
    .sort((a, b) => a.decidedAt!.localeCompare(b.decidedAt!));
  const approvalOutcome = (item: (typeof decidedApprovals)[number]) => {
    const choice = decisionOf(item)!;
    const note = (item.decisionComment ?? "").trim();
    const name = item.decidedBy === principalId
      ? t("tasks.conversation.author.you")
      : nameOf(item.decidedBy) ?? t("tasks.conversation.author.member");
    return note === ""
      ? t(`tasks.conversation.approval.${choice}`, { name })
      : t(`tasks.conversation.approval.${choice}Note`, { name, note });
  };
  const approvalOutcomes = decidedApprovals.map((item) => (
    <TranscriptMessage
      key={`approval-${item.id}`}
      id={`approval-${item.id}`}
      author={t("tasks.conversation.author.system")}
      time={time(item.decidedAt!)}
      dateTime={item.decidedAt!}
      variant="system"
      mine={false}
    >
      {approvalOutcome(item)}
    </TranscriptMessage>
  ));
  // An unknown outcome is settled once the approval reads as no longer open:
  // the recorded decision (or the next approval) shows instead of a retry.
  const unknownSettled = decision?.phase === "unknown" &&
    approval !== undefined && approval.status !== "open";
  const planPhase: PlanPhase = decision && revision &&
      decision.revision === revision.revision && !unknownSettled
    ? decision.phase
    : "idle";
  const localDecision = decision !== null && revision !== undefined &&
    decision.revision === revision.revision && decision.done !== null;
  const decided = decision && revision &&
      decision.revision === revision.revision && decision.done
    ? decision.done
    : approval?.status === "expired"
    ? null
    : approval?.decision ?? null;
  const expired = approval?.status === "expired"
    ? expiredApproval(
      approval,
      approval.decidedBy === principalId
        ? t("tasks.conversation.author.you")
        : nameOf(approval.decidedBy),
    )
    : null;

  const obsoleteNotice = obsolete !== null && revision &&
      revision.revision > obsolete
    ? obsolete
    : null;
  const plan = usePlanRevision({
    revision: revision?.revision ?? null,
    status: revision?.status ?? "proposed",
    body: revision ? planBody(revision) : { title: "", steps: [] },
    approvalOpen: approval?.status === "open",
    obsoleteNotice,
    decided,
    decidedBy: !localDecision && approval?.decidedBy != null &&
        approval.decidedBy !== principalId
      ? nameOf(approval.decidedBy)
      : null,
    phase: planPhase,
    mayDecide: approval?.mayDecide ?? false,
    startRunAvailable: task.status === "draft",
    expired,
    refusal,
    offline: !online,
    paused: liveTurn !== undefined,
    approvalId: approval?.id,
    onDecide: (choice, comment) => void decide(choice, comment),
    onRetry: retryDecision,
    onRefresh: () => {
      setObsolete(null);
      setRefusal(null);
      void refresh();
    },
  });
  const conflictNotice = planPhase === "conflict" ||
    revision?.status === "superseded" || obsoleteNotice !== null;
  const application = useQuery({
    ...applicationQueryOptions(api, scope, task.applicationId ?? ""),
    enabled: enabled && task.applicationId !== null,
  });
  const repository = useQuery({
    ...repositoryQueryOptions(api, scope, task.repositoryId ?? ""),
    enabled: enabled && task.repositoryId !== null,
  });
  const subtitle = [
    application.data?.name,
    repository.data
      ? `${repository.data.owner}/${repository.data.name}`
      : undefined,
  ].filter((part) => part !== undefined).join(" · ");
  const compactSubtitle = [
    repository.data?.name,
    application.data?.name,
  ].filter((part) => part !== undefined).join(" · ");
  const reference = references?.[task.id] ?? task.id.slice(0, 8);
  const coordinationLink = (coordination.data?.items.length ?? 0) > 0;
  const showQuestion = (questionId: string) => setWantedQuestion(questionId);
  const placedMessageIds = new Set(transcript.map((message) => message.id));
  const sectionRetry = () =>
    void Promise.all(sectionReads.map((read) => read.refetch()));
  const sectionStates = (
    <>
      {sectionsLoading && (
        <div data-ui-region="sections-loading">
          <LoadingArea>
            <div
              aria-busy="true"
              aria-label={t("tasks.conversation.sections.loading")}
              role="status"
              className="flex flex-col gap-2"
            >
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-1/2" />
            </div>
          </LoadingArea>
        </div>
      )}
      {sectionForbidden && (
        <Notice tone="error" data-ui-region="sections-forbidden">
          {t("tasks.conversation.sections.forbidden")}
        </Notice>
      )}
      {sectionError && (
        <Notice
          tone="warning"
          data-ui-region="sections-error"
          action={
            <Button variant="outline" size="xs" onClick={sectionRetry}>
              {t("tasks.conversation.retry")}
            </Button>
          }
        >
          {t("tasks.conversation.sections.error")}
        </Notice>
      )}
    </>
  );
  const questionCards = (
    <>
      {shownQuestions.map((question) => (
        <QuestionAnswer
          key={question.id}
          id={question.id}
          prompt={question.prompt}
          status={question.status}
          options={questionOptions(question)}
          allowFreeText={question.allowFreeText ?? false}
          answered={answerText(question)}
          answeredBy={question.answeredBy != null &&
              question.answeredBy !== principalId
            ? nameOf(question.answeredBy)
            : null}
          phase={answers[question.id] ?? "idle"}
          defaultOptionId={questionDefaults?.[question.id]}
          offline={!online}
          onAnswer={(input) => void answer(question.id, input)}
          onRetry={() => retryAnswer(question.id)}
        />
      ))}
    </>
  );
  const planContent = (
    <>
      <UnplacedProposals
        offlineLineShown={offline && sectionsLoading}
        placedMessageIds={placedMessageIds}
      />
      {footerPlace === "chat-plan" && revision != null
        ? (
          <details
            data-ui-region="chat-plan"
            className="group/chat-plan rounded-xl border border-transparent text-foreground open:border-border/60 open:bg-card/60"
          >
            <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 rounded-lg px-1 text-sm text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11 [details[open]>&]:px-3 [details[open]>&]:py-2 [&::-webkit-details-marker]:hidden">
              <span className="min-w-0 flex-1 truncate">
                {`${t("tasks.conversation.workflowPlan.chatLabel")} · ${
                  t(`tasks.conversation.plan.status.${revision.status}`)
                }`}
              </span>
              <ChevronDownIcon
                aria-hidden="true"
                className="size-4 text-muted-foreground transition-transform group-open/chat-plan:rotate-180"
              />
            </summary>
            <div className="flex flex-col gap-4 border-t border-border/60 px-4 pt-3 pb-4">
              {plan?.body}
              {plan?.footer && (
                <div className="flex flex-wrap items-center gap-2">
                  {plan.footer}
                </div>
              )}
            </div>
          </details>
        )
        : plan?.body}
    </>
  );
  const planHasContent = revision != null || planDocument !== null;
  const planTab = (
    <div data-ui-region="plan-tool" className="flex flex-col gap-4">
      {planDocument !== null && task.currentRunId !== null && (
        <WorkflowPlan
          taskId={task.id}
          runId={task.currentRunId}
          document={planDocument}
          online={online}
          planSignoff={planSignoff}
          workflowName={taskRun?.workflowName === undefined
            ? undefined
            : presetCopy(t, taskRun.workflowName).title}
          onReview={(ask) => onReviewPlan?.(ask)}
        />
      )}
      {revision && planDocument === null
        ? (
          <h3 className="text-sm font-medium">
            {t("tasks.conversation.plan.revision", {
              revision: String(revision.revision),
            })}
          </h3>
        )
        : null}
      {planContent}
      {footerPlace === "plan-card" && plan?.footer && (
        <div className="flex flex-wrap items-center gap-2">
          {plan.footer}
        </div>
      )}
      {planHasContent ? null : (
        <NothingHereState
          size="panel"
          data-ui-region="plan-empty"
          icon={<ListChecksIcon aria-hidden="true" />}
          title={t("tasks.tools.plan.empty.title")}
          description={t("tasks.tools.plan.empty.body")}
        />
      )}
    </div>
  );
  const itemDetail = item !== null && item.kind !== "artifact"
    ? (
      <PanelItemDetail
        key={encodePanelItem(item)}
        item={item}
        taskId={task.id}
        onBack={closeItem}
      />
    )
    : null;
  const toolContent = (id: TaskTool) =>
    itemDetail !== null && id === tool
      ? itemDetail
      : id === "plan"
      ? <NodeHost node={planNode} />
      : id === "artifacts"
      ? (
        <div data-ui-region="artifacts-tool" className="flex flex-col gap-5">
          <div
            hidden={artifactAt !== null}
            className={artifactAt === null ? "contents" : "hidden"}
          >
            <NodeHost node={contentNode} />
            {given === undefined ? null : (
              <section
                aria-labelledby="task-given-heading"
                data-ui-region="artifacts-given"
                className="flex flex-col gap-2 empty:hidden has-[[data-slot=given-body]:empty]:hidden"
              >
                <h3
                  id="task-given-heading"
                  className="text-xs font-medium text-muted-foreground"
                >
                  {t("tasks.tools.artifacts.given")}
                </h3>
                <div data-slot="given-body" className="contents">{given}</div>
              </section>
            )}
          </div>
          <TaskArtifactsTool
            taskId={task.id}
            openId={artifactAt}
            openVersion={artifactVersion}
            stepNames={content
              ? [
                {
                  stepKey: "draft",
                  label: t("tasks.artifactPane.draft.first"),
                },
                {
                  stepKey: "revise",
                  label: t("tasks.artifactPane.draft.revised"),
                },
              ]
              : undefined}
            onOpen={showArtifact}
          />
        </div>
      )
      : id === "chat"
      ? (
        <TaskChatTool
          taskId={task.id}
          taskTitle={task.title}
          sendState={sendToTaskState}
          onSendToTask={addToMessage}
        />
      )
      : id === "preview"
      ? (
        <TaskPreviewTool
          taskId={task.id}
          taskTitle={task.title}
          repositoryId={task.repositoryId}
          repository={repository.data}
        />
      )
      : id === "simulator"
      ? <TaskSimulatorTool taskId={task.id} />
      : id === "checks" || id === "related"
      ? <DockedTool tool={id} />
      : id === "run"
      ? (
        <div data-ui-region="run-tool" className="flex flex-col gap-4">
          <section
            aria-labelledby={RUN_START_HEADING_ID}
            data-ui-region="run-start"
            className="hidden flex-col gap-2 rounded-xl border border-border/60 bg-card/60 p-3 has-[[data-run-dock=startFields]>*]:flex"
          >
            <RunDockOutlet place="startFields">
              <div className="flex flex-col gap-2" />
            </RunDockOutlet>
          </section>
          {content && !stagesUnknown && (
            <StageStrip
              compact={phone}
              stages={stagesOf(
                task,
                videoRead.data !== undefined || videoUnreadable,
              )}
              current={stage}
              stopped={recutStopped}
              hold={hold}
              wait={(stageId) => stageWait(task, stageId)}
            />
          )}
          <RunDockOutlet place="panel">
            <div className="peer flex flex-col gap-5" />
          </RunDockOutlet>
          <p className="hidden py-6 text-center text-sm text-muted-foreground peer-empty:block">
            {t("tasks.tools.run.empty")}
          </p>
          <NodeHost node={runNode} />
        </div>
      )
      : (
        <ToolContent
          tool={id}
          patch={patch}
          at={changesAt}
          onReview={reviewChanges}
          running={runActive}
        />
      );
  const toolPanel = (
    <ToolPanel
      tool={tool}
      onTool={setTool}
      onClose={closeTool}
      content={toolContent}
    />
  );
  const transcriptBody = loading
    ? (
      <LoadingArea>
        <div
          aria-busy="true"
          aria-label={t("tasks.conversation.loading")}
          data-testid="conversation-loading"
          role="status"
          className="flex flex-col gap-3"
        >
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="ml-auto h-10 w-1/2 rounded-2xl" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      </LoadingArea>
    )
    : failed
    ? <Notice tone="error">{t("tasks.conversation.forbidden")}</Notice>
    : hardError
    ? (
      <Notice
        tone="warning"
        action={
          <Button
            variant="outline"
            size="xs"
            onClick={() => void messages.refetch()}
          >
            {t("tasks.conversation.retry")}
          </Button>
        }
      >
        {t("tasks.conversation.error")}
      </Notice>
    )
    : transcript.length === 0 && approvalOutcomes.length === 0 &&
        !messages.hasNextPage
    ? (
      <p
        data-ui-region="conversation-empty"
        className="py-6 text-center text-sm text-muted-foreground"
      >
        {t(
          isContentTask(task)
            ? "tasks.conversation.empty.content"
            : planDocument !== null
            ? "tasks.conversation.empty.workflowPlan"
            : "tasks.conversation.empty",
        )}
      </p>
    )
    : (
      <div
        role="log"
        aria-label={t("tasks.conversation.transcript")}
        className="flex flex-col gap-6"
      >
        {messages.hasNextPage && (
          <Button
            variant="ghost"
            size="sm"
            className="self-center text-muted-foreground"
            disabled={messages.isFetchingNextPage || !online}
            aria-busy={messages.isFetchingNextPage || undefined}
            onClick={() => void messages.fetchNextPage()}
          >
            {messages.isFetchingNextPage
              ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
              : <ChevronUpIcon aria-hidden="true" />}
            {t("tasks.conversation.loadEarlier")}
          </Button>
        )}
        {transcript.map((message) => (
          <Fragment key={message.id}>
            {message.messageType !== "user" &&
                message.messageType !== "system" &&
                (message.reasoning ?? "").trim() !== ""
              ? (
                <ReasoningBlock
                  text={message.reasoning ?? ""}
                  durationMs={message.reasoningDurationMs}
                />
              )
              : null}
            <TranscriptMessage
              id={message.id}
              author={author(message)}
              time={time(message.createdAt)}
              dateTime={message.createdAt}
              variant={variant(message)}
              mine={message.messageType === "user" &&
                message.authorId === principalId}
              text={message.body}
            >
              {message.body}
            </TranscriptMessage>
            <MessageProposals messageId={message.id} />
          </Fragment>
        ))}
        {approvalOutcomes}
      </div>
    );
  return (
    <ProposalsProvider
      conversationId={conversationId}
      canDecide={canDecideProposals}
      offline={!online}
      refetchInterval={poll}
    >
      <NowLineProvider>
        <RunDockProvider
          arrivedToReply={arrivedToReply}
          onOpenPanel={openRunTool}
          onOpenStart={openRunStart}
        >
          <OpenInPanel.Provider value={openInPanel}>
            <PanelWide.Provider value={panelWidth}>
              <OpenArtifactInPanel.Provider value={openArtifact}>
                <OpenArtifactsInPanel.Provider
                  value={hasArtifacts ? openArtifacts : null}
                >
                  <OpenChangesInPanel.Provider value={openChanges}>
                    <ShellFlushMain
                      inset="page"
                      phoneHeader="page"
                      desktopHeader="page"
                    />
                    {desktop ? null : toolPanel}
                    {coordinationLink && (
                      <Sheet
                        open={coordinationOpen}
                        onOpenChange={setCoordinationOpen}
                      >
                        <SheetContent
                          side="right"
                          aria-describedby={undefined}
                          data-ui-region="coordination-sheet"
                          className="w-full gap-0 font-sans sm:max-w-2xl"
                        >
                          <SheetHeader className="border-b">
                            <SheetTitle>
                              {t("tasks.conversation.coordination.link")}
                            </SheetTitle>
                          </SheetHeader>
                          <div className="min-h-0 flex-1 overflow-y-auto p-4">
                            {coordinationOpen && (
                              <TaskCoordinationPage taskId={task.id} embedded />
                            )}
                          </div>
                        </SheetContent>
                      </Sheet>
                    )}
                    <TaskFrame
                      label={t("tasks.conversation.heading")}
                      phone={phone}
                      busy={state === "loading" || state === "reconnecting"}
                      panel={desktop && tool !== null ? toolPanel : null}
                      wide={wide}
                      leading={phone
                        ? (
                          <Button
                            asChild
                            variant="ghost"
                            size="icon-sm"
                            className="-ml-1 pointer-coarse:size-11"
                          >
                            <Link to="/tasks" aria-label={t("tasks.live.back")}>
                              <ChevronLeftIcon aria-hidden="true" />
                            </Link>
                          </Button>
                        )
                        : undefined}
                      home={phone
                        ? undefined
                        : (
                          <Link to={WORK_HOME} activeOptions={{ exact: true }}>
                            {t("shell.navigation.work")}
                            <span className="sr-only">
                              {t("tasks.live.back")}
                            </span>
                          </Link>
                        )}
                      trailLabel={t("shell.navigation.breadcrumb")}
                      title={task.title}
                      status={phone
                        ? (
                          <div
                            data-slot="task-status-line"
                            className="flex min-w-0 flex-1 items-center gap-2"
                          >
                            {statusBadge}
                            <Participants people={people} limit={3} />
                          </div>
                        )
                        : <div className="flex shrink-0">{statusBadge}</div>}
                      trailing={
                        <>
                          {phone
                            ? (
                              <Button
                                asChild
                                variant="ghost"
                                size="icon-sm"
                                className="pointer-coarse:size-11"
                              >
                                <Link
                                  to="/tasks/new"
                                  aria-label={t("tasks.queue.newTask")}
                                >
                                  <SquarePenIcon aria-hidden="true" />
                                </Link>
                              </Button>
                            )
                            : <Participants people={people} />}
                          <ToolButtons tool={tool} onTool={setTool} />
                          <TaskMenu
                            taskId={task.id}
                            reference={reference}
                            runId={task.currentRunId}
                            patch={patch}
                            onCoordination={coordinationLink
                              ? () => setCoordinationOpen(true)
                              : null}
                          />
                        </>
                      }
                      context={
                        <div
                          data-slot="task-context"
                          className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground empty:hidden"
                        >
                          {subtitle
                            ? (
                              <p
                                data-slot="task-subtitle"
                                className="min-w-0 max-w-full truncate"
                              >
                                <span title={subtitle}>
                                  {phone ? compactSubtitle : subtitle}
                                </span>
                              </p>
                            )
                            : null}
                          <TaskFromIssue taskId={task.id} />
                          {task.currentRunId !== null && (
                            <StartedByAgent
                              key={task.currentRunId}
                              runId={task.currentRunId}
                            />
                          )}
                        </div>
                      }
                      notices={
                        <>
                          {planningFailed && (
                            <Notice tone="warning">
                              {t("tasks.conversation.stage.planningOnlyFailed")}
                            </Notice>
                          )}
                          {banner}
                          {connectivity === "offline" && (
                            <Notice tone="warning">
                              {t("tasks.conversation.offline")}
                            </Notice>
                          )}
                          {connectivity === "reconnecting" && (
                            <Notice tone="warning">
                              {t("tasks.conversation.reconnecting")}
                            </Notice>
                          )}
                          {live === "lost" && online && (
                            <Notice tone="warning" data-ui-region="live-lost">
                              {t("tasks.conversation.live.lost")}
                            </Notice>
                          )}
                          {stale && (
                            <Notice
                              tone="warning"
                              action={
                                <Button
                                  variant="outline"
                                  size="xs"
                                  onClick={() => void messages.refetch()}
                                >
                                  {t("tasks.conversation.refresh")}
                                </Button>
                              }
                            >
                              {t("tasks.conversation.stale")}
                            </Notice>
                          )}
                        </>
                      }
                      composer={
                        <div
                          data-slot="task-composer"
                          className="flex flex-col gap-2"
                        >
                          <RunDockOutlet place="live">
                            <div className="contents" />
                          </RunDockOutlet>
                          <div
                            data-slot="run-status"
                            className="flex animate-in flex-wrap items-baseline gap-x-3 gap-y-1 px-1 duration-300 slide-in-from-bottom-2 motion-reduce:animate-none [&:not(:has([data-run-dock]>*)):not(:has([data-ui-component=sessionNowLine]))]:hidden"
                          >
                            <NowLineOutlet />
                            <RunDockOutlet place="status">
                              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground empty:hidden [&_[data-placement=line]]:text-xs" />
                            </RunDockOutlet>
                            <RunDockOutlet place="actions">
                              <div className="ml-auto flex shrink-0 items-center empty:hidden" />
                            </RunDockOutlet>
                          </div>
                          {liveTurn && (
                            <TurnStatus
                              turn={liveTurn}
                              canceling={canceling}
                              cancelConflict={cancelConflict}
                              offline={!online}
                              onCancel={() => void cancelTurn()}
                            />
                          )}
                          {!liveTurn && lastTurn?.status === "failed" &&
                            !runStartedAfter(taskRun, lastTurn) && (
                              lastTurn.failure?.code === NO_ANSWERING_AGENT
                                ? (
                                  <NoAnsweringAgentNotice
                                    layout="bar"
                                    admin={canChooseAnsweringAgent}
                                  />
                                )
                                : (
                                  <Notice tone="error">
                                    {t("tasks.conversation.turn.failed", {
                                      detail: lastTurn.failure?.detail ??
                                        lastTurn.failure?.title ?? "",
                                    })}
                                  </Notice>
                                )
                            )}
                          {!liveTurn && lastTurn?.status === "canceled" && (
                            <Notice tone="neutral">
                              {t("tasks.conversation.turn.canceled")}
                            </Notice>
                          )}
                          {conflictNotice && (
                            <Notice tone="warning" data-ui-region="conflict">
                              {t("tasks.conversation.conflict")}
                            </Notice>
                          )}
                          <Composer
                            body={draft.body}
                            intent={draft.intent}
                            phase={sendPhase}
                            offline={!online}
                            runActive={runActive}
                            runPaused={runPaused}
                            runBlocked={runBlocked}
                            mentionField={mentionField}
                            planning={content ? undefined : {
                              on: planningPending ?? task.planningOnly ?? false,
                              disabled: planningPending !== null || !online,
                              runCurrent: runActive || runBlocked,
                              onChange: (value) => void setPlanningOnly(value),
                            }}
                            onIntent={(intent: DraftIntent) =>
                              setDraft({ ...draft, intent })}
                            onSend={() => void send()}
                            onRetry={() => void send()}
                          />
                          {canShare
                            ? (
                              <>
                                {(added.data?.length ?? 0) > 0 || addedOpen
                                  ? (
                                    <Button
                                      variant="link"
                                      size="xs"
                                      className="self-start px-1 text-muted-foreground"
                                      onClick={() => setAddedOpen(true)}
                                    >
                                      {t("mentions.added.link", {
                                        count: added.data?.length ?? 0,
                                      })}
                                    </Button>
                                  )
                                  : null}
                                <PeopleAddedDialog
                                  subject={{
                                    kind: "conversation",
                                    id: conversationId,
                                  }}
                                  onOpenChange={setAddedOpen}
                                  open={addedOpen}
                                />
                              </>
                            )
                            : null}
                        </div>
                      }
                    >
                      <h2 className="sr-only">
                        {t("tasks.conversation.heading")}
                      </h2>
                      <div
                        data-slot="task-brief"
                        className="flex justify-end empty:hidden has-[form]:justify-stretch"
                      >
                        <div className="max-w-[80%] min-w-0 rounded-2xl bg-muted px-4 py-2 text-sm leading-relaxed wrap-anywhere empty:hidden has-[form]:max-w-full has-[form]:flex-1 has-[form]:bg-transparent has-[form]:p-0">
                          <TaskBrief
                            key={task.id}
                            editable={canWrite &&
                              (task.status === "draft" || runEnded)}
                            online={online}
                            canMoveToMessage={sendPhase !== "sending" &&
                              sendPhase !== "unknown"}
                            onMoveToMessage={moveToMessage}
                            onSaved={refresh}
                            task={task}
                          />
                        </div>
                      </div>
                      <RequestsForYou
                        currentRunId={task.currentRunId}
                        online={online}
                        onReviewStep={() => onReviewStep?.()}
                        onShowQuestion={showQuestion}
                        taskId={task.id}
                      />
                      {sectionStates}
                      {questionCards}
                      {approval?.status === "open" && approval.mayDecide
                        ? (
                          <section
                            data-ui-region="plan-approval"
                            aria-label={t("tasks.conversation.plan.waiting", {
                              revision: String(revision?.revision ?? ""),
                            })}
                            className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border/60 bg-card/60 px-3 py-2 text-sm"
                          >
                            <ListChecksIcon
                              aria-hidden="true"
                              className="size-4 text-muted-foreground"
                            />
                            <span className="min-w-0 flex-1">
                              {t("tasks.conversation.plan.waiting", {
                                revision: String(revision?.revision ?? ""),
                              })}
                            </span>
                            <Button
                              variant="outline"
                              size="sm"
                              className="pointer-coarse:h-11"
                              onClick={() => setTool("plan")}
                            >
                              {t("tasks.conversation.plan.reviewInPanel")}
                            </Button>
                          </section>
                        )
                        : null}
                      {renderStepReview?.()}
                      {transcriptBody}
                      {createPortal(planTab, planNode)}
                      {createPortal(extras, runNode)}
                      {taskContent === undefined
                        ? null
                        : createPortal(taskContent, contentNode)}
                    </TaskFrame>
                  </OpenChangesInPanel.Provider>
                </OpenArtifactsInPanel.Provider>
              </OpenArtifactInPanel.Provider>
            </PanelWide.Provider>
          </OpenInPanel.Provider>
        </RunDockProvider>
      </NowLineProvider>
    </ProposalsProvider>
  );
}
