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
import * as UI from "@bakery/ui";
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
  runStepsListQueryOptions,
} from "../../api/query.ts";
import { useLiveEvents } from "../../api/use-live-events.ts";
import { useConnectivity } from "../../app/connectivity.ts";
import { useShellViewport } from "../../app/responsive.ts";
import { RouterLink } from "../../app/router-link.tsx";
import { WORK_HOME } from "../../shell/breadcrumb-paths.ts";
import { ShellFlushMain, ShellSlot } from "../../shell/shell-slots.tsx";
import { NowLineOutlet, NowLineProvider } from "../now-line-slot.tsx";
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
  stageEnding,
  stageHold,
  stagesOf,
  stageWait,
  videoStage,
} from "./model.ts";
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
import { planningOnlyHintKey, StageStrip } from "./StageStrip.tsx";
import { mediaUnreadable, useRunMedia } from "../task-media/use-run-media.ts";
import { stoppedAtRecutLimit } from "../task-media/recut-limit.ts";
import { TurnStatus } from "./TurnStatus.tsx";
import { useStepApproval } from "../task-step-approval/use-step-approval.ts";
import { decisionOf } from "../task-step-approval/model.ts";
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
import { OpenArtifactInPanel } from "../task-tools/open-artifact.ts";
import { TaskChanges } from "../task-tools/TaskChanges.tsx";
import { TaskMenu } from "../task-tools/TaskMenu.tsx";
import type { TaskTool } from "../task-tools/tools.ts";
import { useTaskPatch } from "../task-tools/useTaskPatch.ts";

const POLL_MS = 3_000;
/** While the event stream is live it drives reads; polling is a slow backstop. */
const LIVE_POLL_MS = 10_000;

type Pending<Input> = { key: string; input: Input };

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
    planOpen = false,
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
    /** Transcript-end content: run controls, output and artifacts. */
    extras?: ReactNode;
    taskContent?: ReactNode;
    /** Option preselected per question id; a design fixture supplies it. */
    questionDefaults?: Readonly<Record<string, string>>;
    /** Task reference text by id; a design fixture supplies Paper's keys. */
    references?: Readonly<Record<string, string>>;
    state?: UI.TaskDetailProps["state"];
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
  const phone = useShellViewport() === "phone";
  const [planKey, setPlanKey] = useState(0);
  const [planToggle, setPlanToggle] = useState<boolean | null>(null);
  const [tool, setTool] = useState<TaskTool | null>(null);
  const closeTool = useCallback(() => setTool(null), []);
  const [changesAt, setChangesAt] = useState(0);
  const reviewChanges = useCallback((file: number) => {
    setChangesAt(file);
    setTool("changes");
  }, []);
  const [artifactAt, setArtifactAt] = useState<string | null>(null);
  const openArtifact = useCallback((artifactId: string) => {
    setArtifactAt(artifactId);
    setTool("artifacts");
  }, []);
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
  const planApproval = useStepApproval(task.id, planRunId);
  const planSignoff = decidedPlanSignoff(
    taskRun?.planSignoff,
    planApproval.approval !== null,
    decisionOf(planApproval.latest),
  );
  const stageRun = taskRun === undefined
    ? undefined
    : { ...taskRun, planSignoff };
  const contentSteps = useQuery({
    ...runStepsListQueryOptions(api, scope, task.currentRunId ?? "", {
      cursor: undefined,
      limit: 25,
    }),
    enabled: enabled && content && task.currentRunId !== null,
    refetchInterval: poll,
  });
  const videoRead = useRunMedia(
    content && enabled ? task.currentRunId : null,
  );
  const runStatus = taskRun?.status;
  const recutStopped = stoppedAtRecutLimit(videoRead.data, runStatus);
  const videoUnreadable = mediaUnreadable(videoRead);
  const video = videoRead.data !== undefined || videoUnreadable;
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
  const paneHeading = content
    ? t("tasks.conversation.details.heading")
    : t("tasks.conversation.plan.heading");
  const openQuestions = (questions.data?.items ?? []).filter((question) =>
    question.kind !== "approval"
  ).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const planNeedsAttention = approval?.status === "open" ||
    openQuestions.some((question) => question.status === "open") ||
    sectionForbidden || sectionError;
  const shownQuestions = [
    ...openQuestions.filter((question) => question.status === "open"),
    ...openQuestions.filter((question) => question.status !== "open").slice(-2),
  ];
  // The notice and the status badge follow the RUN: a run that has ended
  // (failed, finished, canceled) leaves no notice; a blocked run says so. While
  // the run has not been read yet, the task's own status stands in.
  const runEnded = runStatus === "completed" || runStatus === "failed" ||
    runStatus === "canceled" || runStatus === "needs_human";
  const runBlocked = runStatus === "blocked";
  const runPaused = runStatus === "paused";
  const runActive = task.currentRunId !== null && !runBlocked &&
    (runStatus === undefined
      ? task.status !== "completed" && task.status !== "failed" &&
        task.status !== "canceled"
      : !runEnded);
  const planAutoOpen = planKey > 0 || runActive || planOpen ||
    planNeedsAttention || taskRun?.planSignoff === "needed";
  const [planLatched, setPlanLatched] = useState(false);
  const [planReveal, setPlanReveal] = useState(0);
  const openWorkflowPlan = useCallback(() => {
    setPlanToggle(true);
    setPlanReveal((count) => count + 1);
  }, []);
  useEffect(() => {
    if (planReveal === 0) return;
    const target = document.getElementById(WORKFLOW_PLAN_ID);
    target?.scrollIntoView({ block: "start" });
    target?.focus({ preventScroll: true });
  }, [planReveal]);
  useEffect(() => {
    if (planAutoOpen) setPlanLatched(true);
  }, [planAutoOpen]);
  const planHasContent = revision != null || planDocument !== null ||
    shownQuestions.length > 0 ||
    sectionsLoading || sectionForbidden || sectionError;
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
  const showQuestion = (questionId: string) => {
    setPlanKey((key) => key + 1);
    setPlanToggle(null);
    setWantedQuestion(questionId);
  };
  const placedMessageIds = new Set(transcript.map((message) => message.id));
  const paneContent = (
    <>
      {sectionsLoading && (
        <UI.PaneSection data-ui-region="sections-loading">
          <LoadingArea>
            <UI.Stack
              aria-busy="true"
              aria-label={t("tasks.conversation.sections.loading")}
              gap="compact"
              role="status"
            >
              <UI.Skeleton shape="row" />
              <UI.Skeleton shape="row" />
            </UI.Stack>
          </LoadingArea>
        </UI.PaneSection>
      )}
      {sectionForbidden && (
        <UI.PaneSection data-ui-region="sections-forbidden">
          <UI.InlineNotice tone="error">
            {t("tasks.conversation.sections.forbidden")}
          </UI.InlineNotice>
        </UI.PaneSection>
      )}
      {sectionError && (
        <UI.PaneSection data-ui-region="sections-error">
          <UI.InlineNotice tone="warning">
            <UI.Stack gap="compact">
              <UI.Text>{t("tasks.conversation.sections.error")}</UI.Text>
              <UI.Inline gap="compact">
                <UI.Button
                  variant="outline"
                  onClick={() =>
                    void Promise.all(
                      sectionReads.map((read) => read.refetch()),
                    )}
                >
                  {t("tasks.conversation.retry")}
                </UI.Button>
              </UI.Inline>
            </UI.Stack>
          </UI.InlineNotice>
        </UI.PaneSection>
      )}
      {shownQuestions.map((question) => (
        <UI.PaneSection key={question.id}>
          <QuestionAnswer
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
        </UI.PaneSection>
      ))}
      <UnplacedProposals
        offlineLineShown={offline && sectionsLoading}
        placedMessageIds={placedMessageIds}
      />
      {footerPlace === "chat-plan" && revision != null
        ? (
          <UI.Disclosure
            data-ui-region="chat-plan"
            summary={`${t("tasks.conversation.workflowPlan.chatLabel")} · ${
              t(`tasks.conversation.plan.status.${revision.status}`)
            }`}
          >
            <UI.Stack gap="standard">
              {plan?.body}
              {plan?.footer && (
                <UI.Inline variant="actions">{plan.footer}</UI.Inline>
              )}
            </UI.Stack>
          </UI.Disclosure>
        )
        : plan?.body}
    </>
  );
  return (
    <ProposalsProvider
      conversationId={conversationId}
      canDecide={canDecideProposals}
      offline={!online}
      refetchInterval={poll}
    >
      <NowLineProvider>
        <OpenArtifactInPanel.Provider value={openArtifact}>
          <ShellFlushMain inset="page" phoneHeader="page" />
          {!phone && (
            <ShellSlot name="breadcrumbs">
              <UI.Breadcrumbs
                items={[
                  {
                    href: WORK_HOME,
                    label: (
                      <>
                        {t("shell.navigation.work")}
                        <UI.VisuallyHidden>
                          {t("tasks.live.back")}
                        </UI.VisuallyHidden>
                      </>
                    ),
                  },
                  ...(task.title ? [{ label: task.title }] : []),
                ]}
              />
            </ShellSlot>
          )}
          <ToolPanel
            tool={tool}
            onTool={setTool}
            onClose={closeTool}
            content={(id) =>
              id === "artifacts"
                ? (
                  <TaskArtifactsTool
                    taskId={task.id}
                    openId={artifactAt}
                    onOpen={setArtifactAt}
                  />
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
                : (
                  <ToolContent
                    tool={id}
                    patch={patch}
                    at={changesAt}
                    running={runActive}
                  />
                )}
          />
          <UI.TaskDetail
            layout="conversation"
            variant={phone ? "sheet" : "rail"}
            title={task.title}
            subtitle={subtitle && (
              <UI.DataText fit truncate={phone} title={subtitle}>
                {phone ? compactSubtitle : subtitle}
              </UI.DataText>
            )}
            leading={phone
              ? (
                <RouterLink
                  to="/tasks"
                  variant="icon"
                  aria-label={t("tasks.live.back")}
                >
                  <UI.IconGlyph name="chevron-left" />
                </RouterLink>
              )
              : undefined}
            state={state}
            trailing={
              <UI.Inline gap="compact">
                {phone ? null : <ToolButtons tool={tool} onTool={setTool} />}
                <TaskMenu
                  taskId={task.id}
                  reference={reference}
                  runId={task.currentRunId}
                  patch={patch}
                  coordinationHref={coordinationLink
                    ? `/tasks/${task.id}/coordination`
                    : null}
                />
              </UI.Inline>
            }
            meta={
              <>
                <Participants people={people} />
                {phone ? <ToolButtons tool={tool} onTool={setTool} /> : null}
                <TaskFromIssue taskId={task.id} />
                {task.currentRunId !== null && (
                  <StartedByAgent
                    key={task.currentRunId}
                    runId={task.currentRunId}
                  />
                )}
              </>
            }
            data-ui-region="task-conversation"
            aria-label={t("tasks.conversation.heading")}
            role="region"
            stages={
              <>
                {stagesUnknown ? null : (
                  <StageStrip
                    compact={phone}
                    people={people}
                    stages={stagesOf(task, video)}
                    current={stage}
                    ending={content
                      ? undefined
                      : stageEnding(taskRun, task.stopped)}
                    stopped={recutStopped}
                    approvalHref={planDocument === null
                      ? undefined
                      : `#${WORKFLOW_PLAN_ID}`}
                    onApproval={openWorkflowPlan}
                    hold={stageHold(
                      task,
                      questions.data?.items ?? [],
                      Date.now(),
                    )}
                    wait={(id) =>
                      stageWait(
                        task,
                        id,
                        stageRun,
                        approval?.decision === "approve" &&
                          approval.status !== "revoked",
                      )}
                    planning={content ? undefined : {
                      on: planningPending ?? task.planningOnly ?? false,
                      disabled: planningPending !== null || !online,
                      failed: planningFailed,
                      runCurrent: runActive || runBlocked,
                      onChange: (value) => void setPlanningOnly(value),
                    }}
                  />
                )}
                {banner}
              </>
            }
            composer={
              <>
                <NowLineOutlet />
                {liveTurn && (
                  <TurnStatus
                    turn={liveTurn}
                    canceling={canceling}
                    cancelConflict={cancelConflict}
                    offline={!online}
                    onCancel={() => void cancelTurn()}
                  />
                )}
                {!liveTurn && lastTurn?.status === "failed" && (
                  lastTurn.failure?.code === NO_ANSWERING_AGENT
                    ? (
                      <NoAnsweringAgentNotice
                        layout="bar"
                        admin={canChooseAnsweringAgent}
                      />
                    )
                    : (
                      <UI.InlineNotice layout="bar" tone="error">
                        {t("tasks.conversation.turn.failed", {
                          detail: lastTurn.failure?.detail ??
                            lastTurn.failure?.title ?? "",
                        })}
                      </UI.InlineNotice>
                    )
                )}
                {!liveTurn && lastTurn?.status === "canceled" && (
                  <UI.InlineNotice layout="bar" tone="neutral">
                    {t("tasks.conversation.turn.canceled")}
                  </UI.InlineNotice>
                )}
                {conflictNotice && (
                  <UI.InlineNotice
                    layout="bar"
                    icon="refresh"
                    tone="warning"
                    data-ui-region="conflict"
                  >
                    {t("tasks.conversation.conflict")}
                  </UI.InlineNotice>
                )}
                <Composer
                  body={draft.body}
                  intent={draft.intent}
                  phase={sendPhase}
                  offline={!online}
                  runActive={runActive}
                  runPaused={runPaused}
                  runBlocked={runBlocked}
                  resultsHint={task.status === "completed" &&
                    task.currentRunId !== null}
                  mentionField={mentionField}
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
                          <UI.Button
                            onClick={() => setAddedOpen(true)}
                            variant="text"
                          >
                            {t("mentions.added.link", {
                              count: added.data?.length ?? 0,
                            })}
                          </UI.Button>
                        )
                        : null}
                      <PeopleAddedDialog
                        subject={{ kind: "conversation", id: conversationId }}
                        onOpenChange={setAddedOpen}
                        open={addedOpen}
                      />
                    </>
                  )
                  : null}
              </>
            }
          >
            {connectivity === "offline" && (
              <UI.InlineNotice tone="warning">
                {t("tasks.conversation.offline")}
              </UI.InlineNotice>
            )}
            {connectivity === "reconnecting" && (
              <UI.InlineNotice tone="warning">
                {t("tasks.conversation.reconnecting")}
              </UI.InlineNotice>
            )}
            {live === "lost" && online && (
              <UI.InlineNotice tone="warning" data-ui-region="live-lost">
                {t("tasks.conversation.live.lost")}
              </UI.InlineNotice>
            )}
            {stale && (
              <UI.InlineNotice tone="warning">
                <UI.Stack gap="compact">
                  <UI.Text>{t("tasks.conversation.stale")}</UI.Text>
                  <UI.Button
                    variant="outline"
                    onClick={() => void messages.refetch()}
                  >
                    {t("tasks.conversation.refresh")}
                  </UI.Button>
                </UI.Stack>
              </UI.InlineNotice>
            )}
            <UI.VisuallyHidden as="div">
              <UI.Heading rank={2}>
                {t("tasks.conversation.heading")}
              </UI.Heading>
            </UI.VisuallyHidden>
            <RequestsForYou
              currentRunId={task.currentRunId}
              online={online}
              onReviewStep={() => onReviewStep?.()}
              onShowQuestion={showQuestion}
              taskId={task.id}
            />
            <TaskBrief
              key={task.id}
              editable={canWrite && task.status === "draft"}
              online={online}
              canMoveToMessage={sendPhase !== "sending" &&
                sendPhase !== "unknown"}
              onMoveToMessage={moveToMessage}
              onSaved={refresh}
              task={task}
            />
            {content && !planHasContent ? null : (
              <UI.Disclosure
                key={planKey}
                data-ui-region="plan-card"
                open={planToggle ?? (planLatched || planAutoOpen)}
                onOpenChange={setPlanToggle}
                summary={revision && planDocument === null
                  ? t("tasks.conversation.plan.revision", {
                    revision: String(revision.revision),
                  })
                  : paneHeading}
              >
                <UI.Stack gap="standard">
                  {phone && !content && (
                    <UI.Stack gap="tight">
                      <UI.Switch
                        aria-describedby="stage-planning-only-hint-phone"
                        checked={planningPending ?? task.planningOnly ?? false}
                        disabled={planningPending !== null || !online}
                        onChange={(event) =>
                          void setPlanningOnly(event.currentTarget.checked)}
                      >
                        {t("tasks.conversation.stage.planningOnly")}
                      </UI.Switch>
                      <UI.Text
                        id="stage-planning-only-hint-phone"
                        variant="hint"
                      >
                        {t(planningOnlyHintKey(
                          planningPending ?? task.planningOnly ?? false,
                          runActive || runBlocked,
                        ))}
                      </UI.Text>
                    </UI.Stack>
                  )}
                  {planDocument !== null && task.currentRunId !== null && (
                    <WorkflowPlan
                      taskId={task.id}
                      runId={task.currentRunId}
                      document={planDocument}
                      labelled={revision != null}
                      online={online}
                      planSignoff={planSignoff}
                      workflowName={taskRun?.workflowName === undefined
                        ? undefined
                        : presetCopy(t, taskRun.workflowName).title}
                      onReview={(ask) => onReviewPlan?.(ask)}
                    />
                  )}
                  {planHasContent
                    ? paneContent
                    : (
                      <UI.Text variant="muted" data-ui-region="plan-empty">
                        {t("tasks.conversation.plan.none")}
                      </UI.Text>
                    )}
                  {footerPlace === "plan-card" && plan?.footer && (
                    <UI.Inline variant="actions">{plan.footer}</UI.Inline>
                  )}
                </UI.Stack>
              </UI.Disclosure>
            )}
            {renderStepReview?.()}
            <TaskChanges patch={patch} onReview={reviewChanges} />
            {taskContent === undefined
              ? null
              : (
                <UI.Stack gap="standard" data-ui-region="task-content">
                  {taskContent}
                </UI.Stack>
              )}
            {loading
              ? (
                <LoadingArea>
                  <UI.Stack
                    aria-busy="true"
                    aria-label={t("tasks.conversation.loading")}
                    data-testid="conversation-loading"
                    gap="compact"
                    role="status"
                  >
                    <UI.Skeleton shape="row" />
                    <UI.Skeleton shape="row" />
                    <UI.Skeleton shape="row" />
                  </UI.Stack>
                </LoadingArea>
              )
              : failed
              ? (
                <UI.InlineNotice tone="error">
                  {t("tasks.conversation.forbidden")}
                </UI.InlineNotice>
              )
              : hardError
              ? (
                <UI.InlineNotice tone="warning">
                  <UI.Stack gap="compact">
                    <UI.Text>{t("tasks.conversation.error")}</UI.Text>
                    <UI.Inline gap="compact">
                      <UI.Button
                        variant="outline"
                        onClick={() => void messages.refetch()}
                      >
                        {t("tasks.conversation.retry")}
                      </UI.Button>
                    </UI.Inline>
                  </UI.Stack>
                </UI.InlineNotice>
              )
              : transcript.length === 0 && !messages.hasNextPage
              ? (
                <UI.EmptyState
                  layout="centered"
                  icon={<UI.IconGlyph name="chat" size="large" />}
                  title={t(
                    isContentTask(task)
                      ? "tasks.conversation.empty.content"
                      : planDocument !== null
                      ? "tasks.conversation.empty.workflowPlan"
                      : "tasks.conversation.empty",
                  )}
                />
              )
              : (
                <UI.Stack
                  gap="standard"
                  role="log"
                  aria-label={t("tasks.conversation.transcript")}
                >
                  {messages.hasNextPage && (
                    <UI.Button
                      variant="outline"
                      disabled={messages.isFetchingNextPage || !online}
                      loading={messages.isFetchingNextPage}
                      onClick={() => void messages.fetchNextPage()}
                    >
                      {t("tasks.conversation.loadEarlier")}
                    </UI.Button>
                  )}
                  {transcript.map((message) => (
                    <Fragment key={message.id}>
                      <UI.ConversationMessage
                        author={author(message)}
                        timestamp={time(message.createdAt)}
                        variant={variant(message)}
                        data-message-id={message.id}
                      >
                        {message.body}
                      </UI.ConversationMessage>
                      <MessageProposals messageId={message.id} />
                    </Fragment>
                  ))}
                </UI.Stack>
              )}
            {extras}
          </UI.TaskDetail>
        </OpenArtifactInPanel.Provider>
      </NowLineProvider>
    </ProposalsProvider>
  );
}
