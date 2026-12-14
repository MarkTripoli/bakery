import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { timeStopParts } from "@bakery/contracts/review-evidence";
import { useBakeryApi } from "../api/context.tsx";
import type { JobAttemptRead } from "../api/client.ts";
import {
  artifactsListQueryOptions,
  effectiveAccessQueryOptions,
  outputStreamsQueryOptions,
  runControlCapabilitiesQueryOptions,
  runPullRequestsQueryOptions,
  runQueryOptions,
  runStepsListQueryOptions,
} from "../api/query.ts";
import {
  failureKindOf,
  hasStartedStep,
  type RunWait,
  runWaitOf,
  type StepFault,
  stepFaultOf,
} from "./task-run-wait/run-wait.ts";
import { useNow } from "./task-run-wait/use-now.ts";
import { WaitLine } from "./task-run-wait/WaitLine.tsx";
import type { RestartSettings } from "./TaskStartRun.tsx";
import { SessionRunNow, SessionStepThread } from "./SessionStepThread.tsx";
import { useSessionThread } from "./useSessionThread.ts";
import { useStepTranscripts } from "./useStepTranscripts.ts";
import { usePublishNowLine } from "./now-line-slot.tsx";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import type { DurableSyncConnectivity } from "../api/durable-sync.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { useConnectivity } from "../app/connectivity.ts";
import { useAccessRefusal, useGuestRole } from "../app/no-access.tsx";
import { formatDate, formatList, stepName } from "@bakery/i18n";
import { RouterLink } from "../app/router-link.tsx";
import { knownCommits, ReferenceText } from "../app/ReferenceText.tsx";
import { ReferenceLink } from "../app/ReferenceLink.tsx";
import { TaskRunRevision } from "./TaskRunRevision.tsx";
import { StepReviewLines } from "./TaskRunStepReview.tsx";
import { SeatMemoryLine } from "./SeatMemoryLine.tsx";
import { TaskRunOutput } from "./TaskRunOutput.tsx";
import { TaskRunControls } from "./TaskRunControls.tsx";
import {
  RunRulesChangedNotice,
  RunRulesDetails,
  useRunRules,
} from "./RunRules.tsx";
import {
  durationText,
  endedRunLine,
  lapsedSignOff,
  lapsedSignOffLine,
  mergeByTime,
  passName,
  publishRefusal,
  repeatedStepKeys,
  runFileCheckLine,
  stepLabels,
  stepPhrase,
  quotaFailureWords,
  stepTimelineEvents,
  stepTitle,
  stepTitleAmong,
  stuckTurnOf,
  type TimelineRow,
  unexplainedFailureKey,
} from "./task-timeline.ts";
import { holdsEarlierChange } from "./machine-copy.ts";
import { seatWaitLine } from "./seat-wait-line.ts";
import { focusAfterPaint } from "../app/focus.ts";
import { GivenPanel } from "./task-given/GivenPanel.tsx";
import { useStepGiven } from "./task-given/use-step-given.ts";
import { TaskRunSectionView } from "./task-run-section-view.tsx";
import {
  approvalCopy,
  approvalSubject,
} from "./task-step-approval/approval-copy.ts";
import { useRunMedia } from "./task-media/use-run-media.ts";
import {
  recuttingCut,
  stoppedAtRecutLimit,
  usePaneOpen,
  useRecutSlow,
} from "./task-media/recut-limit.ts";
import { runOutcome } from "./task-step-approval/model.ts";
import { useStepApproval } from "./task-step-approval/use-step-approval.ts";
import { publishRowKey, publishStepId } from "./task-targets/choice.ts";
import { TargetResult } from "./task-targets/TargetResult.tsx";
import {
  useTargetChoice,
  useTargetSave,
} from "./task-targets/use-target-choice.ts";
import {
  ChildRunPart,
  ChildStoppedLine,
  ParentRunLine,
} from "./ChildRunPart.tsx";
import { childStepTitle, childStopped } from "./child-run.ts";
import { LINK_SLOT, withLink } from "./with-link.tsx";
import { DeliverySection } from "./task-delivery/DeliverySection.tsx";
import { stoppedAtLimit } from "./task-delivery/model.ts";
import { runEnding } from "./task-delivery/run-ending.ts";
import {
  type FinishedOffer,
  finishedWithoutPullRequest,
  runDelivers,
} from "./task-delivery/run-after-finish.ts";
import { useOpenChangesInPanel } from "./task-tools/open-changes.ts";
import { presetCopy } from "./task-composer-labels.ts";
import { focusMessageField } from "./task-delivery/focus-message.ts";
import { HandOver } from "./task-handover/HandOver.tsx";
import { useHandoverEvents } from "./task-handover/use-handover-events.ts";
import { runActivityEvents } from "./task-activity/events.tsx";
import { steeredReviewStepKeys } from "./task-activity/model.ts";
import { useRunActivity } from "./task-activity/use-run-activity.ts";
import { RouteWaiting } from "./task-waiting/RouteWaiting.tsx";
import { WaitingFor } from "./task-waiting/WaitingFor.tsx";
import { AgentWaiting } from "./task-waiting/AgentWaiting.tsx";
import { agentWaitOf, waitingStepOf } from "./task-waiting/agent-wait.ts";
import { RetryStepButton } from "./task-run-retry/RetryStepButton.tsx";
import { stepRowCopy } from "./task-waiting/model.ts";
import { useWaitingOffers } from "./task-waiting/use-waiting-offers.ts";
import { LoadingArea } from "../shell/offline-read.tsx";
import { useWorkflowPlan } from "./task-conversation/WorkflowPlan.tsx";

/**
 * Picks the step whose output the run view shows: the viewer's choice when it
 * is still on this page, else the running step, else the latest step that has
 * started, else the first. Never an unstarted step that cannot have output.
 */
type DescribedRow =
  & Omit<TimelineRow, "description" | "phaseTitle" | "gateNote" | "turnNote">
  & {
    description?: UI.RunTimelineEvent["description"];
  };

function resolveOutputStepId(
  items:
    | readonly { readonly id: string; readonly status: string }[]
    | undefined,
  chosenId: string | null,
): string {
  if (!items || items.length === 0) return "";
  const chosen = items.find((step) => step.id === chosenId);
  if (chosen) return chosen.id;
  const running = items.find((step) => step.status === "running");
  if (running) return running.id;
  // pending, waiting, skipped and canceled steps may never have run.
  const started = items.filter((step) =>
    step.status !== "pending" && step.status !== "waiting" &&
    step.status !== "skipped" && step.status !== "canceled"
  );
  return (started.at(-1) ?? items[0]).id;
}

function stepFaultCode(error: unknown): string | null {
  return stepFaultOf(error).code;
}

/** The tone of the one status badge beside the "Current run" heading. */
const RUN_TONES = {
  queued: "neutral",
  running: "information",
  waiting_input: "warning",
  waiting_capacity: "warning",
  paused: "neutral",
  canceling: "warning",
  canceled: "neutral",
  completed: "success",
  failed: "danger",
  blocked: "warning",
  needs_human: "warning",
} as const;

/** Where the server caps the tasks a blocked run names (work/run-query.ts). */
const MAX_BLOCKING_TASKS = 25;

/**
 * What a blocked run says (design-ux, #57 item 13). The reason and the tasks are
 * read from the server; a reason the page does not know is said as unknown
 * rather than guessed at, and a dependency reason names the tasks it waits on.
 */
function BlockedNotice(
  { run }: {
    readonly run: {
      readonly blockedReason?: string | null;
      readonly blockingTasks?: readonly {
        readonly id: string;
        readonly title: string;
      }[];
    };
  },
) {
  const { translate: t } = useI18n();
  if (run.blockedReason === null || run.blockedReason === undefined) {
    return <UI.Text>{t("tasks.run.blockedWaiting")}</UI.Text>;
  }
  if (run.blockedReason !== "dependency_incomplete") {
    return <UI.Text>{t("tasks.run.blockedUnknownWhy")}</UI.Text>;
  }
  const tasks = run.blockingTasks ?? [];
  if (tasks.length === 0) {
    return <UI.Text>{t("tasks.run.blockedWaiting")}</UI.Text>;
  }
  const link = (task: (typeof tasks)[number]) => (
    <RouterLink
      params={{ taskId: task.id }}
      to="/tasks/$taskId"
      variant="sentence"
    >
      {task.title}
    </RouterLink>
  );
  if (tasks.length === 1) {
    return (
      <UI.Text>
        {withLink(
          t("tasks.run.blockedWaitingForOne", { task: LINK_SLOT }),
          link(tasks[0]),
        )}
      </UI.Text>
    );
  }
  return (
    <UI.Stack gap="compact">
      <UI.Text>
        {t("tasks.run.blockedWaitingForMany", { count: tasks.length })}
      </UI.Text>
      <UI.Stack gap="tight" role="list">
        {tasks.map((task) => (
          <UI.Inline key={task.id} role="listitem">
            {link(task)}
          </UI.Inline>
        ))}
      </UI.Stack>
      {tasks.length < MAX_BLOCKING_TASKS
        ? null
        : <UI.Text variant="muted">{t("tasks.run.blockedWaitingMore")}
        </UI.Text>}
    </UI.Stack>
  );
}

function PlacementNotice(
  { reason }: { readonly reason: "no_machine_online" | "no_permitted_account" },
) {
  const { translate: t } = useI18n();
  const navigate = useNavigate();
  const message = reason === "no_permitted_account"
    ? t("tasks.run.placement.noPermittedAccount", { machines: LINK_SLOT })
    : t("tasks.run.placement.noMachineOnline", { machines: LINK_SLOT });
  return (
    <UI.Text>
      {withLink(
        message,
        <UI.Link
          variant="sentence"
          href="/machines"
          onClick={(event) => {
            event.preventDefault();
            void navigate({ to: "/machines" });
          }}
        >
          {t("shell.navigation.machines")}
        </UI.Link>,
      )}
    </UI.Text>
  );
}

function revealStartRunSubmit(heading: HTMLElement, patience: number) {
  requestAnimationFrame(() => {
    const submit = document.querySelector<HTMLElement>(
      '[data-ui-region="start-run"] [data-start-run="submit"]',
    );
    if (submit !== null && !submit.matches(":disabled")) {
      heading.scrollIntoView({ block: "start" });
      const headingTop = heading.getBoundingClientRect().top;
      submit.scrollIntoView({ block: "nearest" });
      const headingPushedOff = heading.getBoundingClientRect().top < headingTop;
      const workflow = document.getElementById("start-run-preset")?.closest(
        "label",
      );
      if (headingPushedOff && workflow) {
        workflow.scrollIntoView({ block: "start" });
        submit.scrollIntoView({ block: "nearest" });
      }
    } else if (patience > 0) revealStartRunSubmit(heading, patience - 1);
  });
}

function FailureDetails(
  { fault, onShow }: {
    readonly fault: StepFault;
    readonly onShow: () => void;
  },
) {
  const { translate: t } = useI18n();
  const [shown, setShown] = useState(false);
  return (
    <UI.Stack data-failure="details" gap="compact">
      <UI.Inline>
        <UI.Button
          aria-expanded={shown}
          onClick={() => {
            if (!shown) onShow();
            setShown(!shown);
          }}
          variant="text"
        >
          {t(
            shown
              ? "tasks.run.action.hideDetails"
              : "tasks.run.action.showDetails",
          )}
        </UI.Button>
      </UI.Inline>
      {shown
        ? (
          <UI.Stack data-failure="fault" gap="compact">
            <UI.Text variant="muted">
              {t("tasks.run.failure.code", {
                code: fault.code ?? t("tasks.run.failure.noCode"),
              })}
            </UI.Text>
            <UI.Text>
              {fault.message ?? t("tasks.run.failure.noMessage")}
            </UI.Text>
          </UI.Stack>
        )
        : null}
    </UI.Stack>
  );
}

export function TaskRunSection(
  {
    taskId,
    runId,
    enabled,
    connectivity = "online",
    artifacts,
    landingStepId,
    onReviewStep,
    content = false,
    startRun,
    startFresh,
    deliverPresetId,
  }: {
    content?: boolean;
    startRun?: (
      cancel: () => void,
      preselect: string | undefined,
      restart?: RestartSettings,
    ) => ReactNode;
    deliverPresetId?: string;
    startFresh?: {
      branch: string | undefined;
      loading: boolean;
      form: (cancel: () => void) => ReactNode;
    };
    onReviewStep?: () => void;
    taskId: string;
    runId: string;
    enabled: boolean;
    landingStepId?: string | null;
    connectivity?: DurableSyncConnectivity;
    artifacts?: ReactNode;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate: t, locale, timeZone } = useI18n();
  const online = useConnectivity() === "online";
  const guest = useGuestRole();
  const refuses = useAccessRefusal();
  const outputsRead = useQuery({
    ...artifactsListQueryOptions(api, scope, {
      taskId,
      cursor: undefined,
      limit: 25,
    }),
    enabled: guest,
  });
  const outputsRefused = guest && outputsRead.isError &&
    refuses(outputsRead.error);
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const mayStartRuns = access.data === undefined ||
    access.data.capabilities.includes("run:write");
  const mayRetrySteps = access.data !== undefined &&
    access.data.capabilities.includes("run:control");
  const [retriedStep, setRetriedStep] = useState<
    { readonly stepKey: string; readonly name: string } | null
  >(null);
  const fixesSetup = mayStartRuns &&
    access.data?.capabilities.includes("workflow:manage") === true;
  const [outputStepId, setOutputStepId] = useState<string | null>(null);
  const [opened, setOpened] = useState<"new" | "fresh" | "restart" | null>(
    null,
  );
  const openForm = (kind: "new" | "fresh" | "restart") => {
    setOpened(kind);
    focusAfterPaint(() => {
      const form = document.querySelector<HTMLElement>(
        '[data-ui-region="start-run"]',
      );
      form?.scrollIntoView({ block: "nearest" });
      const heading = form?.querySelector<HTMLElement>("h2");
      if (heading) revealStartRunSubmit(heading, 30);
      return heading;
    });
  };
  const closeForm = (kind: "new" | "fresh") => {
    setOpened(null);
    focusAfterPaint(() =>
      document.querySelector<HTMLElement>(`[data-start="${kind}"]`)
    );
  };
  const [changed, setChanged] = useState<
    { readonly runId: string; readonly files: number } | null
  >(null);
  const reportFiles = useCallback(
    (files: number | null) =>
      setChanged(files === null ? null : { runId, files }),
    [runId],
  );
  const [runWithoutCardStep, setRunWithoutCardStep] = useState<string | null>(
    null,
  );
  const reportCardStep = useCallback(
    (named: boolean) => setRunWithoutCardStep(named ? null : runId),
    [runId],
  );
  const [runOfferingTries, setRunOfferingTries] = useState<string | null>(
    null,
  );
  const reportMoreTries = useCallback(
    (offered: boolean) => setRunOfferingTries(offered ? runId : null),
    [runId],
  );
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const authority =
    `${scope.sessionGeneration}:${scope.organizationId}:${taskId}:${runId}`;
  const [receipts, setReceipts] = useState<{
    authority: string;
    events: UI.RunTimelineEvent[];
  }>({ authority, events: [] });
  const run = useQuery({
    ...runQueryOptions(api, scope, runId),
    enabled: enabled && scope.organizationId !== null,
    refetchInterval: (query) =>
      query.state.data?.status === "queued" ||
        query.state.data?.status === "running"
        ? 15_000
        : false,
  });
  const validRun = !run.isError && run.data?.taskId === taskId;
  const activeRun = enabled && validRun;
  const capabilities = useQuery({
    ...runControlCapabilitiesQueryOptions(api, scope, runId),
    enabled: activeRun && scope.organizationId !== null,
  });
  const steps = useQuery({
    ...runStepsListQueryOptions(api, scope, runId, {
      cursor: cursors.at(-1),
      limit: 25,
    }),
    enabled: activeRun,
  });
  const liveRun = run.data?.status === "queued" ||
    run.data?.status === "running";
  const now = useNow(liveRun ? 15_000 : null);
  const wait: RunWait | null = validRun && run.data
    ? runWaitOf({
      status: run.data.status,
      placementReason: run.data.placementReason,
      queuedAt: run.data.createdAt,
      now,
      stepStarted: steps.data === undefined
        ? run.data.status === "running"
        : hasStartedStep(steps.data.items),
    })
    : null;
  const [restartAsk, setRestartAsk] = useState(0);
  const waiting = useWaitingOffers({
    runId,
    enabled: activeRun,
    waitingOnModel: run.data?.waitingOnModel,
  });
  const waitingOffers = waiting.offers;
  // A failed read of the choices still leaves the run waiting on a model.
  const waitingOnModel = waitingOffers.length > 0 || waiting.failed;
  const agentWait = agentWaitOf(run.data);
  const waitingStep = waitingStepOf(steps.data?.items ?? []);
  const failedStepId = run.data?.status === "failed"
    ? steps.data?.items.find((step) => step.status === "failed")?.id
    : undefined;
  const failedOutput = useQuery({
    ...outputStreamsQueryOptions(api, scope, taskId, failedStepId ?? ""),
    enabled: activeRun && !outputsRefused && failedStepId !== undefined &&
      scope.organizationId !== null,
  });
  const stepApproval = useStepApproval(taskId, runId);
  const targeted = useTargetChoice(taskId, activeRun);
  const targetSave = useTargetSave(taskId, targeted);
  const choiceStepId = publishStepId(
    targeted.target,
    steps.data?.items ?? [],
  );
  const waitingOnYou = enabled && stepApproval.approval?.mayDecide === true;
  const waitingOnOthers = enabled && stepApproval.approval !== null &&
    !waitingOnYou;
  const workflowPlan = useWorkflowPlan(
    activeRun && !content ? runId : null,
    false,
  );
  const planDecisionInPlan = waitingOnYou &&
    run.data?.planSignoff === "needed" && workflowPlan.document !== null;
  const repeated = repeatedStepKeys(steps.data?.items ?? []);
  const labels = stepLabels(t, steps.data?.items ?? []);
  const approvalStepName = stepApproval.step
    ? passName(
      t,
      stepPhrase(t, stepApproval.step),
      stepApproval.step,
      repeated,
    )
    : stepName(null);
  const videoMedia = useRunMedia(content ? runId : null);
  const videoRead = videoMedia.data;
  const paneOpen = usePaneOpen(content ? runId : null);
  const video = videoRead !== undefined;
  const recutting = recuttingCut(videoRead);
  const markedSlow = useRecutSlow(content ? runId : null);
  const slowCut = markedSlow !== null &&
      videoRead?.cuts[0]?.number === markedSlow - 1
    ? markedSlow
    : null;
  const copy = approvalCopy(
    t,
    approvalSubject(content, video),
    approvalStepName,
    stepApproval.step?.stepKey ?? null,
  );
  const seatRoute = stepApproval.approval?.route ?? null;
  const seatLabel = seatRoute === null
    ? null
    : stepApproval.step
    ? stepTitle(t, stepApproval.step)
    : seatRoute.seatTitle;
  const seatDeciders = waitingStep?.waitingFor ?? seatRoute?.deciders ?? [];
  const unseenSeat = enabled && stepApproval.approval === null &&
      waitingStep !== null && seatDeciders.length > 0
    ? stepTitle(t, waitingStep)
    : null;
  const othersSeat = waitingOnOthers ? seatLabel : unseenSeat;
  const personNamedStepKey =
    online && othersSeat !== null && seatDeciders.length > 0
      ? (waitingOnOthers ? stepApproval.step : waitingStep)?.stepKey ?? null
      : null;
  const outcome = runOutcome(stepApproval.latest, run.data?.status);
  const recutStopped = stoppedAtRecutLimit(videoRead, run.data?.status);
  const stop = run.data?.status === "canceled"
    ? run.data.workflowStop ?? null
    : null;
  const timeStop = stop === null || stop.fromDecision
    ? null
    : timeStopParts(stop.reason);
  const lapsed = lapsedSignOff(run.data?.status, stepApproval.steps);
  const outcomePerson = outcome === null
    ? null
    : stepApproval.nameOf(outcome.decidedBy) ??
      t("tasks.stepApproval.outcome.someone");
  const stepLanded = useRef(false);
  useEffect(() => {
    if (!landingStepId || stepLanded.current || !steps.data) return;
    if (steps.data.items.some((step) => step.id === landingStepId)) {
      stepLanded.current = true;
      setOutputStepId(landingStepId);
    } else if (steps.data.nextCursor && !steps.isFetching) {
      const next = steps.data.nextCursor;
      setCursors((current) => [...current, next]);
    }
  }, [landingStepId, steps.data, steps.isFetching]);
  const observedSteps = useRef<
    {
      cursor: string | undefined;
      statuses: Map<string, string>;
    } | null
  >(null);
  const [stepUpdate, setStepUpdate] = useState<
    {
      name: string;
      status:
        | "pending"
        | "running"
        | "waiting"
        | "completed"
        | "failed"
        | "skipped"
        | "canceled"
        | "needs_human";
    } | null
  >(null);
  const cursor = cursors.at(-1);
  useEffect(() => {
    if (
      !activeRun || steps.isError || !steps.data ||
      steps.data.items.some((step) => step.runId !== runId)
    ) return;
    const previous = observedSteps.current;
    if (previous && previous.cursor === cursor) {
      const changed = steps.data.items.filter((step) =>
        previous.statuses.has(step.id) &&
        previous.statuses.get(step.id) !== step.status
      );
      const latest = changed.at(-1);
      if (latest) {
        setStepUpdate({
          name: passName(
            t,
            stepPhrase(t, latest),
            latest,
            repeatedStepKeys(steps.data.items),
          ),
          status: latest.status,
        });
      }
    } else {
      setStepUpdate(null);
    }
    observedSteps.current = {
      cursor,
      statuses: new Map(steps.data.items.map((step) => [step.id, step.status])),
    };
  }, [activeRun, cursor, runId, steps.data, steps.isError, t]);
  const mismatch = !!run.data && run.data.taskId !== taskId;
  const invalidSteps = steps.data?.items.some((step) => step.runId !== runId);
  const failedStepIds = useMemo(
    () =>
      invalidSteps
        ? []
        : (steps.data?.items ?? []).filter((step) => step.status === "failed")
          .map((step) => step.id),
    [invalidSteps, steps.data],
  );
  const transcripts = useStepTranscripts({
    enabled: activeRun && !outputsRefused && !steps.isError,
    stepIds: failedStepIds,
    taskId,
  });
  const [transcript, setTranscript] = useState<
    { readonly stepId: string; readonly count: number } | null
  >(null);
  const readTranscript = useCallback(
    (stepId: string) => {
      setOutputStepId(stepId);
      setTranscript((current) => ({
        stepId,
        count: (current?.count ?? 0) + 1,
      }));
    },
    [],
  );
  const fileCheck = invalidSteps
    ? undefined
    : runFileCheckLine(steps.data?.items ?? []);
  const selectedStepId = resolveOutputStepId(steps.data?.items, outputStepId);
  const itemParam = typeof globalThis.location === "undefined"
    ? null
    : new URLSearchParams(globalThis.location.search).get("item");
  // The thread for the step on screen, and, when a different step is the one
  // running, that step's too, so the line above the composer can name it.
  const runningStepId =
    steps.data?.items.find((step) => step.status === "running")?.id ?? null;
  const readable = activeRun && !steps.isError && !invalidSteps && !!steps.data;
  const selectedThread = useSessionThread(readable ? selectedStepId : null);
  const otherRunning = runningStepId !== null &&
    runningStepId !== selectedStepId;
  const runningThread = useSessionThread(
    readable && otherRunning ? runningStepId : null,
  );
  const runningSource = runningStepId === null
    ? null
    : otherRunning
    ? runningThread
    : selectedThread;
  const runningStepName = runningStepId === null
    ? undefined
    : labels.get(runningStepId);
  const threadShown = selectedThread.phase === "ready";
  const scrolledRequest = useRef(0);
  useEffect(() => {
    if (
      transcript === null || transcript.count === scrolledRequest.current ||
      transcript.stepId !== selectedStepId ||
      selectedThread.phase === "idle" || selectedThread.phase === "loading"
    ) return;
    const frame = requestAnimationFrame(() => {
      scrolledRequest.current = transcript.count;
      document.querySelector(`[data-landing-step="${transcript.stepId}"]`)
        ?.scrollIntoView({ block: "end" });
    });
    return () => cancelAnimationFrame(frame);
  }, [transcript, selectedStepId, selectedThread.phase]);
  // The line about the running step lives in the footer above the composer, so
  // it stays in view however far the page has scrolled; where the page has no
  // footer for it, it is drawn here.
  const selectRunning = useCallback(
    () => setOutputStepId(runningStepId),
    [runningStepId],
  );
  const runPaused = run.data?.status === "paused";
  const nowLine = useMemo(
    () =>
      runningSource && !runPaused
        ? (
          <SessionRunNow
            source={runningSource}
            stepName={otherRunning ? runningStepName : undefined}
            onSelect={selectRunning}
          />
        )
        : null,
    [runningSource, runPaused, otherRunning, runningStepName, selectRunning],
  );
  const nowLinePublished = usePublishNowLine(nowLine);
  const usageAuthority = `${authority}:${selectedStepId}`;
  const [usageRecord, setUsageRecord] = useState<
    {
      authority: string;
      value: JobAttemptRead["outcome"]["usage"];
    } | null
  >(null);
  const onUsageChange = useCallback(
    (value: JobAttemptRead["outcome"]["usage"]) => {
      setUsageRecord({ authority: usageAuthority, value });
    },
    [usageAuthority],
  );
  const usage = activeRun && !steps.isError && !invalidSteps &&
      usageRecord?.authority === usageAuthority
    ? usageRecord.value
    : null;
  const failure = run.error ?? steps.error;
  const rules = useRunRules({
    taskId,
    runId,
    enabled: validRun && run.data !== undefined,
  });
  const stepNames = new Map(
    (steps.data?.items ?? []).map((step) =>
      [step.id, passName(t, stepPhrase(t, step), step, repeated)] as const
    ),
  );
  const showRulesDetails = () => {
    const details = document.getElementById("run-details");
    if (details instanceof HTMLDetailsElement) details.open = true;
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[data-testid="run-rules-heading"]')
        ?.focus()
    );
  };
  const forbidden = failure?.kind === "problem" &&
    failure.problem.status === 403;
  const timeOf = (iso: string) =>
    formatDate(new Date(iso), locale, { timeZone, timeStyle: "short" });
  const formatRowTime = (iso: string) =>
    formatDate(new Date(iso), locale, {
      timeZone,
      dateStyle: "medium",
      timeStyle: "short",
    });
  let seatWaitSentence: ReactNode = null;
  let saidUnderHeading: string | undefined;
  const finishedPullRequests = useQuery({
    ...runPullRequestsQueryOptions(api, scope, taskId, runId),
    enabled: activeRun && run.data?.status === "completed",
  });
  const endedWithoutPullRequest = !finishedPullRequests.isError &&
    finishedWithoutPullRequest(
      run.data?.status ?? "",
      finishedPullRequests.data?.items,
      runId,
    );
  const openChanges = useOpenChangesInPanel();
  const finishedDelivers = runDelivers(run.data?.presetId);
  const finishedPreselect = finishedDelivers ? undefined : deliverPresetId;
  const finishedKnown = run.data !== undefined && steps.data !== undefined &&
    !steps.isError;
  const finishedOffer: FinishedOffer | null =
    endedWithoutPullRequest && finishedKnown
      ? {
        delivers: finishedDelivers,
        workflow: finishedPreselect === undefined
          ? null
          : presetCopy(t, finishedPreselect).title,
        onStartRun: mayStartRuns && startRun !== undefined
          ? () => openForm("new")
          : null,
        onOpenChanges: openChanges,
      }
      : null;
  const pullRequestsUnread = activeRun && run.data?.status === "completed" &&
    finishedPullRequests.isError;
  const offersFresh = startFresh !== undefined && mayStartRuns &&
    holdsEarlierChange(steps.data?.items ?? []);
  const freshLabel = startFresh?.branch === undefined
    ? t("tasks.run.fresh.actionDefault")
    : t("tasks.run.fresh.action", { branch: startFresh.branch });
  const actionsUnknown = (activeRun && steps.isPending) ||
    startFresh?.loading === true;
  const offerGap = opened === null ? "compact" : "standard";
  const restartOffer = startRun === undefined || runOfferingTries === runId
    ? null
    : (
      <>
        {opened === null
          ? actionsUnknown ? <UI.Skeleton shape="control" /> : (
            <>
              {offersFresh
                ? (
                  <UI.Text variant="muted" data-fresh="reason">
                    {t("tasks.run.fresh.reason")}
                  </UI.Text>
                )
                : null}
              <UI.Inline variant={offersFresh ? "stack" : "flow"}>
                <UI.Button
                  data-start="new"
                  variant={offersFresh ? "primary" : "secondary"}
                  onClick={() => openForm("new")}
                >
                  {t("tasks.run.startNew")}
                </UI.Button>
                {offersFresh
                  ? (
                    <UI.Button
                      variant="secondary"
                      data-start="fresh"
                      onClick={() => openForm("fresh")}
                    >
                      {freshLabel}
                    </UI.Button>
                  )
                  : null}
              </UI.Inline>
            </>
          )
          : null}
        {opened === "new"
          ? startRun(
            () => closeForm("new"),
            endedWithoutPullRequest ? finishedPreselect : undefined,
          )
          : null}
        {opened === "restart" && run.data !== undefined
          ? startRun(() => closeForm("new"), undefined, {
            presetId: run.data.presetId,
            budgetLimitUsd: run.data.budgetLimitUsd,
          })
          : null}
        {opened === "fresh" && startFresh !== undefined
          ? startFresh.form(() => closeForm("fresh"))
          : null}
      </>
    );
  const showStep = (stepId: string) => {
    setOutputStepId(stepId);
    requestAnimationFrame(() =>
      document.querySelector(`[data-landing-step="${stepId}"]`)
        ?.scrollIntoView({ block: "start" })
    );
  };
  const startAgain = startRun === undefined || !mayStartRuns
    ? null
    : () => openForm("restart");
  const controlsShown = validRun && run.data !== undefined &&
    run.data.status !== "blocked" && outcome === null;
  const runLine = (() => {
    if (!validRun || !run.data) return null;
    const current = run.data;
    if (recutStopped) {
      return (
        <UI.Text data-placement="line">{t("tasks.video.recutStopped")}</UI.Text>
      );
    }
    const signOffEnding = lapsed !== null
      ? lapsedSignOffLine(t, lapsed)
      : outcome === null || outcomePerson === null
      ? null
      : outcome.decision === "reject"
      ? copy.rejected(outcomePerson)
      : outcome.note === ""
      ? t("tasks.stepApproval.outcome.changes", { name: outcomePerson })
      : t("tasks.stepApproval.outcome.changesNote", {
        name: outcomePerson,
        note: outcome.note,
      });
    if (signOffEnding !== null) {
      return (
        <UI.Stack gap={offerGap}>
          <UI.Text data-placement="line">{signOffEnding}</UI.Text>
          {restartOffer}
        </UI.Stack>
      );
    }
    if (stop !== null) return null;
    if (slowCut !== null) {
      return (
        <UI.Stack gap="tight" data-placement="line">
          <UI.Text data-placement="line" data-recut-slow={slowCut}>
            {t("tasks.video.recutSlowLine", { number: slowCut })}
          </UI.Text>
          {paneOpen ? null : (
            <>
              <UI.Text variant="hint">{t("tasks.video.recutSlowHint")}</UI.Text>
              <UI.Inline>
                <UI.Button
                  variant="outline"
                  onClick={() => void videoMedia.refetch()}
                >
                  {t("tasks.video.checkAgain")}
                </UI.Button>
              </UI.Inline>
            </>
          )}
        </UI.Stack>
      );
    }
    if (planDecisionInPlan && online) {
      return (
        <UI.Text data-placement="line" data-ui-region="run-plan-decision">
          {t("tasks.run.planDecisionWaiting")}
        </UI.Text>
      );
    }
    if (seatLabel !== null && online && waitingOnYou) {
      return (
        <>
          <UI.Text data-placement="line">
            {t("tasks.seatHandover.waitingYou", { step: seatLabel })}
          </UI.Text>
          <UI.Button onClick={onReviewStep}>
            {t("tasks.seatHandover.takeTurn")}
          </UI.Button>
        </>
      );
    }
    if (recutting !== null && current.status === "running") {
      return (
        <>
          <UI.Text data-placement="line">
            {t("tasks.video.recutAnnounce", { next: recutting })}
          </UI.Text>
          <UI.Button variant="text" onClick={onReviewStep}>
            {copy.review}
          </UI.Button>
        </>
      );
    }
    if (othersSeat !== null && online) {
      return (
        <UI.Text data-placement="line">
          {seatDeciders.length > 0
            ? t("tasks.seatHandover.waitingFor", {
              step: othersSeat,
              person: formatList(
                seatDeciders.map((person) => person.displayName),
                locale,
                { type: "disjunction" },
              ),
            })
            : t("tasks.seatHandover.waitingOthers", { step: othersSeat })}
        </UI.Text>
      );
    }
    if (waitingOnYou && online) {
      return (
        <>
          <UI.Text data-placement="line">
            {copy.line}
          </UI.Text>
          <UI.Button variant="text" onClick={onReviewStep}>
            {copy.review}
          </UI.Button>
        </>
      );
    }
    if (waitingOnOthers && online) {
      return (
        <UI.Text data-placement="line">
          {t("tasks.stepApproval.refusal.outside")}
        </UI.Text>
      );
    }
    if (!online) {
      return (
        <UI.Text data-placement="line">{t("tasks.controls.offline")}</UI.Text>
      );
    }
    if (wait !== null) {
      return (
        <WaitLine
          onStartAgain={startAgain === null || !controlsShown
            ? null
            : () => setRestartAsk((count) => count + 1)}
          wait={wait}
        />
      );
    }
    switch (current.status) {
      case "queued":
        return (
          <UI.Text data-placement="line">{t("tasks.run.line.queued")}</UI.Text>
        );
      case "waiting_capacity":
        if (current.seatWait !== null && current.seatWait !== undefined) {
          seatWaitSentence = (
            <UI.Text data-placement="detail">
              {seatWaitLine(t, current.seatWait, locale)}
            </UI.Text>
          );
          return null;
        }
        return (
          <UI.Text data-placement="line">
            {t("tasks.run.line.started", {
              time: timeOf(current.startedAt ?? current.createdAt),
            })}
          </UI.Text>
        );
      case "running":
      case "waiting_input":
        return (
          <UI.Text data-placement="line">
            {t("tasks.run.line.started", {
              time: timeOf(current.startedAt ?? current.createdAt),
            })}
          </UI.Text>
        );
      case "paused":
        return (
          <UI.Text data-placement="line">{t("tasks.run.line.paused")}</UI.Text>
        );
      case "blocked":
        return <BlockedNotice run={current} />;
      case "failed":
      case "canceled": {
        const ended = endedRunLine(
          t,
          {
            status: current.status,
            seatLimitStop: current.seatLimitStop === true,
            fixesSetup,
            formatTime: formatRowTime,
          },
          steps.data?.items ?? [],
          content,
        );
        const cardSpeaks = current.status === "failed" &&
          (stoppedAtLimit(current.limitStop) || current.seatStuckStop ||
            (steps.data?.items ?? []).some((step) =>
              publishRefusal(step) !== undefined
            ) ||
            (activeRun && !outputsRefused && runWithoutCardStep !== runId));
        const offersNewRun = restartOffer !== null && mayStartRuns;
        const failedStep = (steps.data?.items ?? []).find((step) =>
          step.status === "failed"
        );
        const failedFault = failedStep === undefined
          ? null
          : stepFaultOf(failedStep.error);
        const failedKind = current.status === "failed" && failedFault !== null
          ? failureKindOf(failedFault)
          : null;
        const line = ended.kind === "canceled"
          ? t("tasks.run.line.canceled", {
            time: timeOf(current.finishedAt ?? current.updatedAt),
          })
          : ended.kind === "seatCapped"
          ? t("tasks.run.line.seatCapped")
          : cardSpeaks
          ? undefined
          : ended.kind === "fileCheck"
          ? t(ended.line.key, ended.line.values)
          : ended.kind === "reason"
          ? ended.text
          : ended.kind === "unexplained" && failedKind !== null
          ? t("tasks.run.line.failedWhile", {
            kind: t(`tasks.run.failureKind.${failedKind}`),
          })
          : ended.kind === "unexplained" && !failedOutput.isLoading
          ? t(unexplainedFailureKey({
            readsOutput: !guest,
            startsRuns: offersNewRun,
          }))
          : undefined;
        saidUnderHeading = ended.kind === "reason" ? line : undefined;
        const stoppedChild = current.status === "failed"
          ? (steps.data?.items ?? []).find((step) =>
            step.status === "failed" && step.childRun != null &&
            childStopped(step.childRun)
          )?.childRun
          : undefined;
        return (
          <UI.Stack gap={offerGap}>
            {stoppedChild != null
              ? <ChildStoppedLine child={stoppedChild} />
              : line === undefined
              ? null
              : <UI.Text data-placement="line">{line}</UI.Text>}
            {offersNewRun ? restartOffer : null}
            {line !== undefined && failedKind !== null &&
                ended.kind === "unexplained" && failedStep !== undefined &&
                failedFault !== null
              ? (
                <FailureDetails
                  fault={failedFault}
                  onShow={() => showStep(failedStep.id)}
                />
              )
              : null}
          </UI.Stack>
        );
      }
      case "completed": {
        const stepsKnown = steps.data !== undefined && !steps.isError &&
          !invalidSteps && cursors.length === 1 && !steps.data.nextCursor;
        const lasted = current.startedAt !== null && current.finishedAt !== null
          ? Math.max(
            0,
            Date.parse(current.finishedAt) - Date.parse(current.startedAt),
          )
          : null;
        const finishedLine = !stepsKnown || lasted === null
          ? (
            <UI.Text data-placement="line">
              {t("tasks.run.line.finishedAt", {
                time: timeOf(current.finishedAt ?? current.updatedAt),
              })}
            </UI.Text>
          )
          : (
            <UI.Text data-placement="line">
              {t(
                changed?.runId === runId
                  ? "tasks.run.line.finishedFiles"
                  : "tasks.run.line.finished",
                {
                  files: changed?.runId === runId ? changed.files : 0,
                  steps: steps.data.items.length,
                  duration: durationText(t, lasted),
                },
              )}
            </UI.Text>
          );
        if (pullRequestsUnread) {
          return (
            <UI.Stack gap="compact">
              {finishedLine}
              <UI.InlineNotice
                action={
                  <UI.Button
                    onClick={() => void finishedPullRequests.refetch()}
                    variant="outline"
                  >
                    {t("core.actions.retry")}
                  </UI.Button>
                }
                data-testid="finished-pull-requests-error"
                tone="error"
              >
                {t("tasks.run.finished.pullRequestsUnread")}
              </UI.InlineNotice>
            </UI.Stack>
          );
        }
        if (!endedWithoutPullRequest || !mayStartRuns) return finishedLine;
        return (
          <UI.Stack gap={offerGap}>
            {finishedLine}
            {activeRun && !outputsRefused && runWithoutCardStep !== runId &&
                opened === null
              ? null
              : restartOffer}
          </UI.Stack>
        );
      }
      case "canceling":
        return null;
    }
  })();
  // A step list is drawn newest first. A finished, failed or paused run folds
  // everything past the newest three under one link; a running one shows all.
  const handoverEvents = useHandoverEvents(
    steps.data?.items ?? [],
    activeRun && !invalidSteps,
  );
  const activity = useRunActivity(runId, {
    enabled: activeRun,
    live: run.data !== undefined &&
      !["completed", "failed", "canceled"].includes(run.data.status),
  });
  const activityEvents = runActivityEvents(
    activity,
    steps.data?.items ?? [],
    t,
    formatRowTime,
  );
  const steeredReviews = steeredReviewStepKeys(activity);
  const withSteered = (row: UI.RunTimelineEvent): UI.RunTimelineEvent => {
    const step = steps.data?.items.find((item) => item.id === row.id);
    if (step === undefined || !steeredReviews.has(step.stepKey)) return row;
    return {
      ...row,
      title: (
        <UI.Inline gap="compact">
          <span>{row.title}</span>
          <UI.Badge>{t("tasks.run.activity.steeredLabel")}</UI.Badge>
        </UI.Inline>
      ),
    };
  };
  const given = useStepGiven(
    runId,
    activeRun && !invalidSteps ? steps.data?.items ?? [] : [],
  );
  const [givenStepId, setGivenStepId] = useState<string | null>(null);
  const givenOffer = givenStepId === null ? undefined : given.get(givenStepId);
  const closeGiven = () => {
    const id = givenStepId;
    setGivenStepId(null);
    focusAfterPaint(() =>
      document.querySelector<HTMLElement>(`[data-given-step="${id}"]`)
    );
  };
  const withPhaseTitle = (
    { phaseTitle, gateNote, turnNote, ...row }: TimelineRow,
  ): DescribedRow => {
    const notes = [phaseTitle, gateNote, turnNote].filter(
      (note) => note !== undefined,
    );
    return notes.length === 0 ? row : {
      ...row,
      description: (
        <UI.Stack gap="none">
          {notes.map((note) => (
            <UI.Text key={note} variant="muted">{note}</UI.Text>
          ))}
          <span>{row.description}</span>
        </UI.Stack>
      ),
    };
  };
  const withTurnBadge = (row: UI.RunTimelineEvent): UI.RunTimelineEvent => {
    const step = steps.data?.items.find((item) => item.id === row.id);
    const badge = step === undefined ? undefined : stuckTurnOf(t, step).badge;
    return badge === undefined ? row : {
      ...row,
      title: (
        <UI.Inline gap="compact">
          <span>{row.title}</span>
          <UI.Badge tone="warning">{badge}</UI.Badge>
        </UI.Inline>
      ),
    };
  };
  const withReview = (row: DescribedRow): DescribedRow => {
    const step = steps.data?.items.find((item) => item.id === row.id);
    if (step?.review === undefined) return row;
    return {
      ...row,
      description: (
        <UI.Stack gap="tight">
          <span>{row.description}</span>
          <StepReviewLines step={step} />
        </UI.Stack>
      ),
    };
  };
  const withSeatMemory = (row: DescribedRow): DescribedRow => {
    const memory = steps.data?.items.find((item) => item.id === row.id)
      ?.seatMemory;
    if (!memory || memory.given + memory.leftOut === 0) return row;
    return {
      ...row,
      description: (
        <UI.Stack gap="tight">
          <SeatMemoryLine memory={memory} />
          <span>{row.description}</span>
        </UI.Stack>
      ),
    };
  };
  const withChildRun = (row: DescribedRow): DescribedRow => {
    const child = steps.data?.items.find((item) => item.id === row.id)
      ?.childRun;
    if (child === undefined || child === null) return row;
    return {
      ...row,
      title: childStepTitle(t, row.title, child),
      description: (
        <UI.Stack gap="tight">
          <ChildRunPart child={child} parentRunId={runId} />
          <span>{row.description}</span>
        </UI.Stack>
      ),
    };
  };
  const withRetry = (row: UI.RunTimelineEvent): UI.RunTimelineEvent => {
    const step = steps.data?.items.find((item) => item.id === row.id);
    if (
      !mayRetrySteps || run.data?.status !== "failed" ||
      step?.status !== "failed"
    ) return row;
    const name = labels.get(row.id)!;
    return {
      ...row,
      description: (
        <UI.Stack gap="tight">
          <span>{row.description}</span>
          <RetryStepButton
            onRetried={() => setRetriedStep({ stepKey: step.stepKey, name })}
            runId={runId}
            stepId={step.id}
            stepName={name}
            taskId={taskId}
          />
        </UI.Stack>
      ),
    };
  };
  const withTranscript = (row: UI.RunTimelineEvent): UI.RunTimelineEvent => {
    const offer = transcripts.get(row.id);
    if (offer === undefined) return row;
    const label = t(
      offer === "agent"
        ? "tasks.run.transcript.agent"
        : "tasks.run.transcript.output",
    );
    return {
      ...row,
      reason: (
        <UI.Stack gap="tight">
          {row.reason}
          {offer === "nothing"
            ? (
              <UI.Inline data-transcript="nothing">
                <UI.Text variant="muted">
                  {t("tasks.run.transcript.nothing")}
                </UI.Text>
              </UI.Inline>
            )
            : (
              <UI.Inline data-transcript={offer}>
                <UI.Button
                  aria-label={t("tasks.run.transcript.forStep", {
                    label,
                    step: labels.get(row.id)!,
                  })}
                  data-transcript-step={row.id}
                  onClick={() => readTranscript(row.id)}
                  variant="quiet"
                >
                  <UI.IconGlyph
                    name={offer === "agent" ? "chat" : "terminal"}
                    size="small"
                  />
                  {label}
                </UI.Button>
              </UI.Inline>
            )}
        </UI.Stack>
      ),
    };
  };
  const withGiven = (row: DescribedRow): UI.RunTimelineEvent => {
    const offer = given.get(row.id);
    if (offer === undefined) return row;
    return {
      ...row,
      description: (
        <UI.Stack gap="tight">
          <span>{row.description}</span>
          <UI.Inline>
            <UI.Button
              aria-haspopup="dialog"
              aria-label={repeated.has(offer.step.stepKey)
                ? t("tasks.run.given.forStepPass", {
                  label: t("tasks.run.given.open"),
                  step: labels.get(row.id)!,
                  time: row.timeLabel ?? "",
                })
                : t("tasks.run.given.forStep", {
                  label: t("tasks.run.given.open"),
                  step: labels.get(row.id)!,
                })}
              data-given-step={row.id}
              onClick={() => {
                setGivenStepId(row.id);
                void offer.read.refetch();
              }}
              variant="quiet"
            >
              {t("tasks.run.given.open")}
            </UI.Button>
          </UI.Inline>
        </UI.Stack>
      ),
    };
  };
  const stepEvents =
    validRun && run.data && !steps.isPending && !steps.isError &&
      !invalidSteps && steps.data &&
      (steps.data.items.length > 0 || activityEvents.length > 0)
      ? [
        ...mergeByTime(
          stepTimelineEvents(
            steps.data.items,
            t,
            new Map(
              [
                ...waitingOffers.map((offer) =>
                  [offer.runStepId, stepRowCopy(offer, t)] as const
                ),
                ...(choiceStepId === null ? [] : [
                  [
                    choiceStepId,
                    t(publishRowKey(
                      targeted.choice,
                      targetSave.phase === "forbidden",
                    )),
                  ] as const,
                ]),
              ],
            ),
            formatRowTime,
            stop?.stepId,
            lapsed?.id,
            {
              fixesSetup,
              saidAbove: saidUnderHeading,
              stopSaysNothing: timeStop !== null,
              runPaused: run.data.status === "paused",
            },
          ).map(withPhaseTitle).map(withReview).map(withSeatMemory).map(
            withChildRun,
          ).map(withGiven)
            .map(withSteered).map(withTurnBadge).map(withRetry).map(
              withTranscript,
            ),
          [...handoverEvents, ...activityEvents],
        ),
        ...(receipts.authority === authority ? receipts.events : []),
      ].reverse()
      : null;
  const folds = stepEvents !== null && run.data !== undefined &&
    ["completed", "failed", "canceled", "needs_human", "paused"].includes(
      run.data.status,
    ) &&
    stepEvents.length > 3;
  const liveRefused = guest && connectivity === "unknown";
  const phase = activeRun && run.data !== undefined &&
      !["completed", "canceled"].includes(run.data.status)
    ? run.data.currentPhase
    : undefined;
  const timelineProps = {
    label: t("tasks.run.timeline"),
    connectivity: connectivity === "online" || liveRefused
      ? undefined
      : connectivity,
    connectivityLabel: t(
      `tasks.timeline.connectivity.${
        connectivity === "online" ? "unknown" : connectivity
      }`,
    ),
  };
  return (
    <TaskRunSectionView
      title={t("tasks.run.heading")}
      overview={
        <>
          <UI.Inline gap="standard">
            <UI.Heading
              id="task-run-heading"
              level="section"
              tabIndex={-1}
            >
              {t("tasks.run.heading")}
            </UI.Heading>
            {validRun && run.data
              ? (
                <UI.Badge
                  tone={recutStopped
                    ? RUN_TONES.canceled
                    : outcome !== null
                    ? outcome.decision === "reject" ? "danger" : "warning"
                    : stop !== null || lapsed !== null
                    ? "neutral"
                    : agentWait !== null || waitingOnModel ||
                        (waitingOnYou && slowCut === null)
                    ? "warning"
                    : wait?.kind === "stalled" || wait?.kind === "noSignIn"
                    ? "warning"
                    : wait !== null
                    ? RUN_TONES.queued
                    : RUN_TONES[run.data.status]}
                >
                  {recutStopped
                    ? t("tasks.run.status.canceled")
                    : outcome !== null
                    ? t(`tasks.stepApproval.outcome.badge.${outcome.decision}`)
                    : stop !== null || lapsed !== null
                    ? t("tasks.run.stopped.badge")
                    : waitingOnYou && slowCut === null
                    ? t("tasks.stepApproval.badge")
                    : agentWait !== null
                    ? t("tasks.agentWait.badge")
                    : waitingOnModel
                    ? t("tasks.waiting.badge")
                    : wait?.kind === "stalled"
                    ? t("tasks.run.status.stalled")
                    : wait?.kind === "noSignIn"
                    ? t("tasks.run.status.waitingSignIn")
                    : wait !== null
                    ? t("tasks.run.status.queued")
                    : t(`tasks.run.status.${run.data.status}`)}
                </UI.Badge>
              )
              : null}
            {validRun && wait === null && run.data?.placementReason
              ? <PlacementNotice reason={run.data.placementReason} />
              : null}
            {seatWaitSentence}
            {controlsShown && run.data
              ? (
                <TaskRunControls
                  onStartAgain={startAgain ?? undefined}
                  restartAsk={restartAsk}
                  key={`${scope.sessionGeneration}:${scope.organizationId}:${taskId}:${runId}`}
                  taskId={taskId}
                  runId={runId}
                  enabled={activeRun}
                  paused={run.data.status === "paused"}
                  onReceipt={(event) =>
                    setReceipts((current) => ({
                      authority,
                      events: [
                        ...(current.authority === authority
                          ? current.events
                          : []),
                        event,
                      ],
                    }))}
                />
              )
              : null}
          </UI.Inline>
          {validRun && run.data?.parentRun != null
            ? <ParentRunLine parent={run.data.parentRun} />
            : null}
          {runLine}
          {stop === null || stop.fromDecision ? null : (
            <UI.Stack gap={offerGap}>
              <UI.InlineNotice tone="warning" data-ui-region="run-stopped">
                {timeStop === null
                  ? <UI.Text>{stop.reason}</UI.Text>
                  : (
                    <UI.Stack gap="compact">
                      <UI.Text variant="strong">{timeStop.title}</UI.Text>
                      <UI.Text>{timeStop.body}</UI.Text>
                    </UI.Stack>
                  )}
              </UI.InlineNotice>
              {restartOffer}
            </UI.Stack>
          )}
          {phase === undefined ? null : (
            <UI.Text variant="muted">
              {t("tasks.run.phase", {
                number: phase.number,
                total: phase.total,
                title: phase.title,
              })}
            </UI.Text>
          )}
          {activeRun && (
            <TargetResult
              online={online}
              read={targeted}
              saving={targetSave}
              taskId={taskId}
            />
          )}
          {activeRun && run.data !== undefined &&
              !["completed", "canceled"].includes(run.data.status)
            ? (
              <WaitingFor
                namedStepKey={personNamedStepKey}
                runFailed={run.data.status === "failed"}
                runId={runId}
                steps={steps.data?.items ?? []}
              />
            )
            : null}
          {validRun && run.data
            ? (
              <AgentWaiting
                key={`agent:${runId}`}
                taskId={taskId}
                runId={runId}
                wait={agentWait}
                stepName={waitingStep === null
                  ? null
                  : labels.get(waitingStep.id) ??
                    stepTitle(t, waitingStep)}
              />
            )
            : null}
          {validRun && run.data
            ? (
              <RouteWaiting
                key={runId}
                taskId={taskId}
                runId={runId}
                offers={waitingOffers}
                steps={steps.data?.items ?? []}
                failed={waiting.failed}
                retrying={waiting.retrying}
                onRetry={waiting.retry}
              />
            )
            : null}
          {validRun && run.data && steps.data && !invalidSteps
            ? (
              <HandOver
                key={`handover:${runId}`}
                taskId={taskId}
                runId={runId}
                runVersion={run.data.version}
                steps={steps.data.items}
                canControl={capabilities.data?.actions.some((item) =>
                  item.canRequest
                ) === true}
                online={online}
              />
            )
            : null}
          <UI.VisuallyHidden
            role={threadShown ? undefined : "status"}
            aria-live={threadShown ? undefined : "polite"}
            aria-atomic={threadShown ? undefined : "true"}
            aria-label={t("tasks.run.updates")}
          >
            {validRun && run.data
              ? (
                <>
                  {t("tasks.run.heading")}: {recutStopped
                    ? t("tasks.run.status.canceled")
                    : outcome !== null
                    ? t(`tasks.stepApproval.outcome.badge.${outcome.decision}`)
                    : stop !== null || lapsed !== null
                    ? t("tasks.run.stopped.badge")
                    : agentWait !== null
                    ? t("tasks.agentWait.badge")
                    : waitingOnModel
                    ? t("tasks.waiting.badge")
                    : t(`tasks.run.status.${run.data.status}`)}
                  {retriedStep !== null && !steps.isError && !invalidSteps &&
                      steps.data?.items.some((step) =>
                        step.stepKey === retriedStep.stepKey &&
                        step.status === "completed"
                      )
                    ? (
                      <>
                        . {t("tasks.run.retry.worked", {
                          step: retriedStep.name,
                        })}
                      </>
                    )
                    : null}
                  {stepUpdate && !steps.isError && !invalidSteps
                    ? (
                      <>
                        . {t("tasks.run.stepUpdate")}: {stepUpdate.name} —{" "}
                        {t(`tasks.run.step.${stepUpdate.status}`)}
                      </>
                    )
                    : null}
                </>
              )
              : null}
          </UI.VisuallyHidden>
          {validRun && run.data
            ? (
              <RunRulesChangedNotice
                model={rules}
                onShowDetails={showRulesDetails}
              />
            )
            : null}
        </>
      }
      timeline={stepEvents === null ? null : (
        // One compact group: the always-mounted (usually empty) status region
        // and the list share a tight gap instead of each taking a full one.
        <UI.Stack gap="compact">
          <UI.RunTimeline
            {...timelineProps}
            events={folds ? stepEvents.slice(0, 3) : stepEvents}
          />
          {folds && (
            <UI.Disclosure
              data-testid="run-earlier-steps"
              summary={t("tasks.run.earlierSteps", {
                count: stepEvents.length - 3,
              })}
            >
              <UI.RunTimeline
                events={stepEvents.slice(3)}
                label={t("tasks.run.earlierStepsLabel")}
              />
            </UI.Disclosure>
          )}
          {(cursors.length > 1 || !!steps.data?.nextCursor) && (
            <UI.CursorControls
              variant="previousNext"
              state={steps.isFetching ? "loading" : "ready"}
              hasPrevious={cursors.length > 1}
              hasNext={!steps.isError && !invalidSteps &&
                !!steps.data?.nextCursor}
              onPrevious={() => setCursors(cursors.slice(0, -1))}
              onNext={() => {
                if (steps.data?.nextCursor) {
                  setCursors([...cursors, steps.data.nextCursor]);
                }
              }}
              labels={{
                controls: t("tasks.run.timeline"),
                end: t("projects.onboarding.pagination.endOfResults"),
                loadMore: t("projects.onboarding.pagination.loadMore"),
                loading: t("projects.onboarding.pagination.loading"),
                next: t("projects.onboarding.pagination.next"),
                previous: t("projects.onboarding.pagination.previous"),
                retry: t("tasks.live.retry"),
              }}
            />
          )}
        </UI.Stack>
      )}
      details={validRun && run.data
        ? (
          <UI.Disclosure id="run-details" summary={t("tasks.run.details")}>
            <UI.Text data-testid="run-id-row">
              {t("tasks.run.id")}{" "}
              <ReferenceLink kind="run" value={run.data.id} />
            </UI.Text>
            {(run.data.workspaceBaseSha ?? run.data.baseSha) === null ? null : (
              // The commit the run started from: it used to show only inside
              // the Changes box, which is not drawn when nothing is recorded.
              <UI.Text>
                <ReferenceText
                  known={knownCommits([
                    run.data.workspaceBaseSha ?? run.data.baseSha,
                  ])}
                  text={t("tasks.run.startedFrom", {
                    sha: UI.shortReference(
                      "commit",
                      (run.data.workspaceBaseSha ?? run.data.baseSha)!,
                    ),
                  })}
                />
              </UI.Text>
            )}
            <RunRulesDetails
              finished={run.data.finishedAt !== null}
              model={rules}
              settingsVersion={run.data.repositoryProfileRevision}
              stepNames={stepNames}
            />
            {usage
              ? (
                <UI.Text>
                  {t("tasks.run.output.usage", {
                    input: usage.inputTokens ?? t("tasks.run.unknown"),
                    output: usage.outputTokens ?? t("tasks.run.unknown"),
                    cost: usage.costUsd ?? t("tasks.run.unknown"),
                  })}
                </UI.Text>
              )
              : null}
          </UI.Disclosure>
        )
        : null}
      revision={!run.isPending && !run.isError && !mismatch && validRun &&
          run.data &&
          !steps.isPending && !steps.isError && !invalidSteps
        ? (
          <TaskRunRevision
            refusalShownBeside={artifacts !== undefined}
            onFiles={reportFiles}
            taskId={taskId}
            runId={runId}
            baseSha={run.data.workspaceBaseSha ?? run.data.baseSha}
          />
        )
        : null}
      artifacts={
        <>
          {artifacts}
          {givenOffer === undefined ? null : (
            <GivenPanel
              key={givenOffer.step.id}
              offer={givenOffer}
              onClose={closeGiven}
              stepName={labels.get(givenOffer.step.id) ??
                stepTitleAmong(
                  t,
                  steps.data?.items ?? [],
                  givenOffer.step.stepKey,
                )}
            />
          )}
        </>
      }
      delivery={activeRun && run.data && !outputsRefused
        ? (
          <DeliverySection
            key={runId}
            taskId={taskId}
            runId={runId}
            enabled={activeRun}
            baseSha={run.data.workspaceBaseSha ?? run.data.baseSha}
            limitStop={run.data.limitStop}
            phase={run.data.currentPhase}
            paused={run.data.status === "paused"}
            runEnded={runEnding(run.data, fileCheck)}
            finished={finishedOffer}
            offline={connectivity === "offline" ||
              connectivity === "reconnecting"}
            onTellBakery={() => void focusMessageField()}
            onCardNamesNextStep={reportCardStep}
            onMoreTriesOffered={reportMoreTries}
            onOpenRules={() =>
              void navigate({ to: "/settings/organization/repository-rules" })}
          />
        )
        : null}
      execution={run.isPending
        ? (
          <LoadingArea>
            <UI.Stack
              aria-busy="true"
              aria-label={t("tasks.session.state.loading")}
              gap="standard"
            >
              {[0, 1, 2].map((row) => <UI.Skeleton shape="row" key={row} />)}
            </UI.Stack>
          </LoadingArea>
        )
        : run.isError || mismatch
        ? (
          <UI.ErrorState
            title={t(
              forbidden ? "tasks.live.forbidden" : "tasks.run.loadFailed",
            )}
            action={!forbidden && (
              <UI.Button onClick={() => void run.refetch()}>
                {t("tasks.live.retry")}
              </UI.Button>
            )}
          />
        )
        : validRun && run.data
        ? (
          <>
            {steps.isPending
              ? (
                <LoadingArea>
                  <UI.Text>{t("tasks.inbox.loading")}</UI.Text>
                </LoadingArea>
              )
              : steps.isError || invalidSteps
              ? (
                <UI.InlineNotice tone={forbidden ? "error" : "warning"}>
                  <UI.Stack gap="compact">
                    <UI.Text>
                      {t(
                        forbidden ? "tasks.live.forbidden" : "tasks.live.error",
                      )}
                    </UI.Text>
                    {!forbidden && (
                      <UI.Inline gap="compact">
                        <UI.Button
                          variant="outline"
                          onClick={() => void steps.refetch()}
                        >
                          {t("tasks.live.retry")}
                        </UI.Button>
                      </UI.Inline>
                    )}
                  </UI.Stack>
                </UI.InlineNotice>
              )
              : (
                <>
                  {steps.data.items.length > 0 && (
                    <>
                      {steps.data.items.length > 1 && (
                        <UI.Combobox
                          label={t("session.thread.stepSelect")}
                          value={selectedStepId}
                          options={steps.data.items.map((step) => ({
                            value: step.id,
                            label: labels.get(step.id)!,
                          }))}
                          onChange={(event) =>
                            setOutputStepId(event.target.value)}
                        />
                      )}
                      <UI.Stack gap="none" data-landing-step={selectedStepId}>
                        <SessionStepThread
                          key={selectedStepId}
                          stepId={selectedStepId}
                          taskId={taskId}
                          openRawRequest={transcript?.stepId === selectedStepId
                            ? transcript.count
                            : 0}
                          source={selectedThread}
                          failedReason={stepTimelineEvents(
                            steps.data.items.filter((step) =>
                              step.id === selectedStepId
                            ),
                            t,
                            undefined,
                            formatRowTime,
                            undefined,
                            lapsed?.id,
                            { fixesSetup, saidAbove: saidUnderHeading },
                          )[0]?.reason}
                          // With one step there is no Step select to say which step this is.
                          stepName={steps.data.items.length === 1
                            ? stepTitleAmong(
                              t,
                              steps.data.items,
                              steps.data.items[0]!.stepKey,
                            )
                            : undefined}
                          highlightedItemId={itemParam ?? undefined}
                          rawOutput={outputsRefused ? null : (
                            <TaskRunOutput
                              taskId={taskId}
                              onUsageChange={onUsageChange}
                              quiet={threadShown}
                              stepId={selectedStepId}
                              saidAbove={saidUnderHeading !== undefined &&
                                selectedStepId === failedStepId}
                              stepStatus={steps.data?.items.find((step) =>
                                step.id === selectedStepId
                              )?.status}
                              stepErrorCode={stepFaultCode(
                                steps.data?.items.find((step) =>
                                  step.id === selectedStepId
                                )?.error,
                              )}
                              quotaWords={quotaFailureWords(
                                t,
                                {
                                  error: steps.data?.items.find((step) =>
                                    step.id === selectedStepId
                                  )?.error ?? null,
                                },
                                formatRowTime,
                              )}
                            />
                          )}
                        />
                      </UI.Stack>
                      {nowLinePublished ? null : nowLine}
                    </>
                  )}
                </>
              )}
          </>
        )
        : null}
    />
  );
}
