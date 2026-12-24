import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery } from "@tanstack/react-query";
import type { RunTimelineEvent } from "@/lib/run-timeline-event";
import { shortCommit } from "@/lib/short-reference";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Notice } from "./task-conversation/Notice.tsx";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { MessageSquareIcon, SquareTerminalIcon } from "lucide-react";
import {
  InRunDock,
  useOfferStartRun,
  useRunDock,
} from "./task-run-dock/run-dock.tsx";
import { type RunStepRow, RunStepRows } from "./task-run-steps/RunStepRows.tsx";
import { IN_NEW_TAB, OpensInNewTab } from "./task-tools/elsewhere.tsx";
import { timeStopParts } from "@bakery/contracts/review-evidence";
import { endReasonLine, endReasonStep } from "./task-run-end-reason.ts";
import { runStartPointLines } from "./run-start-point.ts";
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
  slotWaitOf,
  slotWaitStatusOf,
  type StepFault,
  stepFaultOf,
} from "./task-run-wait/run-wait.ts";
import { useNow } from "./task-run-wait/use-now.ts";
import { WaitLine } from "./task-run-wait/WaitLine.tsx";
import type { RestartSettings } from "./saved-restart.ts";
import { SessionRunNow, SessionStepThread } from "./SessionStepThread.tsx";
import { useSessionThread } from "./useSessionThread.ts";
import { useStepTranscripts } from "./useStepTranscripts.ts";
import { usePublishNowLine } from "./now-line-slot.tsx";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import type { DurableSyncConnectivity } from "../api/durable-sync.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { useConnectivity } from "../app/connectivity.ts";
import { useAccessRefusal, useGuestRole } from "../app/no-access.tsx";
import { formatDate, stepName } from "@bakery/i18n";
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
  quotaFailureWords,
  repeatedStepKeys,
  runFileCheckLine,
  stepLabels,
  stepPhrase,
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
import { othersSeatLine } from "./task-step-approval/others-seat-line.ts";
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
import { expiredSignInStep, stoppedAtLimit } from "./task-delivery/model.ts";
import { runEnding } from "./task-delivery/run-ending.ts";
import {
  type FinishedOffer,
  finishedWithoutPullRequest,
  openPullRequestOfRun,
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
import { offersStepRetry } from "./task-run-retry/retry-offer.ts";
import { useRetryStep } from "./task-run-retry/use-retry-step.ts";
import { stepRowCopy } from "./task-waiting/model.ts";
import { useWaitingOffers } from "./task-waiting/use-waiting-offers.ts";
import { LoadingArea } from "../shell/offline-read.tsx";
import { useWorkflowPlan } from "./task-conversation/WorkflowPlan.tsx";

/**
 * Picks the step whose output the run view shows: the viewer's choice when it
 * is still on this page, else the running step, else the latest step that has
 * started, else the first. Never an unstarted step that cannot have output.
 */
const LIVE_RUN_STATUSES: ReadonlySet<string> = new Set([
  "queued",
  "running",
  "waiting_input",
  "waiting_capacity",
  "paused",
  "canceling",
]);

const ENDED_RUN_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "canceled",
  "needs_human",
]);

const LINE = "text-sm text-muted-foreground";
const TEXT = "text-sm text-foreground";
const SENTENCE_LINK =
  "rounded-sm underline underline-offset-3 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50";

function rowOf(
  { description, ...event }: RunTimelineEvent,
): RunStepRow {
  return { ...event, summary: description };
}

function withMore(
  row: RunStepRow,
  slot: string,
  content: ReactNode,
  place: "first" | "last" = "last",
): RunStepRow {
  const more = row.more ?? [];
  const part = <Fragment key={slot}>{content}</Fragment>;
  return {
    ...row,
    more: place === "first" ? [part, ...more] : [...more, part],
  };
}

function titleNote(row: RunStepRow, note: ReactNode): RunStepRow {
  return {
    ...row,
    title: (
      <>
        {row.title}
        <span className="ms-1.5 text-xs font-normal text-muted-foreground">
          {note}
        </span>
      </>
    ),
  };
}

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
    return <p className={TEXT}>{t("tasks.run.blockedWaiting")}</p>;
  }
  if (run.blockedReason !== "dependency_incomplete") {
    return <p className={TEXT}>{t("tasks.run.blockedUnknownWhy")}</p>;
  }
  const tasks = run.blockingTasks ?? [];
  if (tasks.length === 0) {
    return <p className={TEXT}>{t("tasks.run.blockedWaiting")}</p>;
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
      <p className={TEXT}>
        {withLink(
          t("tasks.run.blockedWaitingForOne", { task: LINK_SLOT }),
          link(tasks[0]),
        )}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p className={TEXT}>
        {t("tasks.run.blockedWaitingForMany", { count: tasks.length })}
      </p>
      <ul className="flex flex-col gap-0.5 text-sm">
        {tasks.map((task) => <li key={task.id}>{link(task)}</li>)}
      </ul>
      {tasks.length < MAX_BLOCKING_TASKS
        ? null
        : <p className={LINE}>{t("tasks.run.blockedWaitingMore")}</p>}
    </div>
  );
}

function PlacementNotice(
  { reason }: { readonly reason: "no_machine_online" | "no_permitted_account" },
) {
  const { translate: t } = useI18n();
  const message = reason === "no_permitted_account"
    ? t("tasks.run.placement.noPermittedAccount", { machines: LINK_SLOT })
    : t("tasks.run.placement.noMachineOnline", { machines: LINK_SLOT });
  return (
    <p className={TEXT}>
      {withLink(
        message,
        <a href="/machines" className={SENTENCE_LINK} {...IN_NEW_TAB}>
          {t("shell.navigation.machines")}
          <OpensInNewTab />
        </a>,
      )}
    </p>
  );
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
    <div data-failure="details" className="flex flex-col items-start gap-2">
      <Button
        aria-expanded={shown}
        onClick={() => {
          if (!shown) {
            onShow();
          }
          setShown(!shown);
        }}
        size="sm"
        variant="link"
        className="h-auto px-0 pointer-coarse:min-h-11"
      >
        {t(
          shown
            ? "tasks.run.action.hideDetails"
            : "tasks.run.action.showDetails",
        )}
      </Button>
      {shown
        ? (
          <div data-failure="fault" className="flex flex-col gap-2">
            <p className={LINE}>
              {t("tasks.run.failure.code", {
                code: fault.code ?? t("tasks.run.failure.noCode"),
              })}
            </p>
            <p className={`${TEXT} wrap-break-word`}>
              {fault.message ?? t("tasks.run.failure.noMessage")}
            </p>
          </div>
        )
        : null}
    </div>
  );
}

function quotaRestartOf(
  steps: readonly { restartAgentId?: string; restartModel?: string }[],
): { agentId: string; model: string } | null {
  for (const { restartAgentId, restartModel } of steps) {
    if (restartAgentId !== undefined && restartModel !== undefined) {
      return { agentId: restartAgentId, model: restartModel };
    }
  }
  return null;
}

export function TaskRunSection(
  {
    taskId,
    runId,
    enabled,
    connectivity = "online",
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
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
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
  const [opened, setOpened] = useState<
    "new" | "fresh" | "restart" | "quota" | null
  >(null);
  const dock = useRunDock();
  const openPanel = dock?.openPanel;
  const deliveryShown = dock === null || dock.targets.checks !== null;
  const openForm = (kind: "new" | "fresh" | "restart" | "quota") => {
    setOpened(kind);
    focusAfterPaint(() => {
      return document.querySelector<HTMLElement>(
        '[data-ui-region="start-run"] h2',
      );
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
    events: RunTimelineEvent[];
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
      slotWait: slotWaitOf(run.data),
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
  const signInStep = expiredSignInStep(
    (steps.data?.items ?? []).map((step) => ({
      id: step.id,
      stepKey: step.stepKey,
      status: step.status,
      iteration: step.iteration,
      faultCode: stepFaultCode(step.error),
    })),
  );
  const signInRetryMutation = useRetryStep({
    runId,
    taskId,
    stepId: signInStep?.id ?? null,
    onRetried: () => {
      if (signInStep === undefined) return;
      setRetriedStep({
        stepKey: signInStep.stepKey,
        name: labels.get(signInStep.id) ?? signInStep.stepKey,
      });
    },
  });
  const signInRetry = signInStep !== undefined && mayRetrySteps &&
      offersStepRetry(run.data?.status, signInStep)
    ? {
      busy: signInRetryMutation.isPending,
      refused: signInRetryMutation.isError,
      onRetry: () => signInRetryMutation.mutate(),
    }
    : null;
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
  const endedByStep = endReasonStep(
    run.data?.endReason,
    steps.data?.items ?? [],
  );
  const endReasonText = endReasonLine(
    t,
    run.data?.status,
    stop === null ? run.data?.endReason : null,
    endedByStep === null ? null : labels.get(endedByStep.id) ?? null,
    run.data?.unfinishedBranch,
  );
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
      openPanel?.();
    },
    [openPanel],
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
  const startPoint = runStartPointLines(t, run.data?.startPoint);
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
    openPanel?.();
    focusAfterPaint(() =>
      document.querySelector<HTMLElement>('[data-testid="run-rules-heading"]')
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
  let finishedText: string | undefined;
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
  const updatesPullRequest = finishedPullRequests.isError
    ? null
    : openPullRequestOfRun(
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
  const offerGap = opened === null ? "gap-2" : "gap-4";
  const quotaRestart = mayStartRuns
    ? quotaRestartOf(steps.data?.items ?? [])
    : null;
  const restartOffer = startRun === undefined || runOfferingTries === runId
    ? null
    : (
      <>
        {opened === null
          ? actionsUnknown ? <Skeleton className="h-9 w-32" /> : (
            <>
              {updatesPullRequest === null
                ? null
                : (
                  <p data-updates="pull-request" className={LINE}>
                    {t("tasks.run.updatesPullRequest", {
                      number: String(updatesPullRequest),
                    })}
                  </p>
                )}
              {offersFresh
                ? (
                  <p data-fresh="reason" className={LINE}>
                    {t("tasks.run.fresh.reason")}
                  </p>
                )
                : null}
              <div className="flex flex-wrap gap-2">
                {quotaRestart === null || run.data?.status !== "failed"
                  ? null
                  : (
                    <Button
                      data-start="quota"
                      size="sm"
                      className="pointer-coarse:h-11"
                      onClick={() => openForm("quota")}
                    >
                      {t("tasks.run.restartOnModel", {
                        model: quotaRestart.model,
                      })}
                    </Button>
                  )}
                <Button
                  data-start="new"
                  size="sm"
                  variant={offersFresh ? "default" : "outline"}
                  className="pointer-coarse:h-11"
                  onClick={() => openForm("new")}
                >
                  {t("tasks.run.startNew")}
                </Button>
                {offersFresh
                  ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="pointer-coarse:h-11"
                      data-start="fresh"
                      onClick={() => openForm("fresh")}
                    >
                      {freshLabel}
                    </Button>
                  )
                  : null}
              </div>
            </>
          )
          : null}
        {opened === "new"
          ? startRun(
            () => closeForm("new"),
            (endedWithoutPullRequest ? finishedPreselect : undefined) ??
              run.data?.presetId,
          )
          : null}
        {opened === "restart" && run.data !== undefined
          ? startRun(() => closeForm("new"), undefined, {
            presetId: run.data.presetId,
            budgetLimitUsd: run.data.budgetLimitUsd,
          })
          : null}
        {opened === "quota" && quotaRestart !== null && run.data !== undefined
          ? startRun(() => closeForm("new"), undefined, {
            presetId: run.data.presetId,
            budgetLimitUsd: run.data.budgetLimitUsd,
            agentId: quotaRestart.agentId,
            workflowId: run.data.workflowId,
            workflowName: run.data.workflowName,
            runId: run.data.id,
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
  const offersStart = dock !== null && startRun !== undefined &&
    mayStartRuns && validRun && run.data !== undefined &&
    ENDED_RUN_STATUSES.has(run.data.status) && runOfferingTries !== runId;
  useOfferStartRun(offersStart);
  const dockStarting = dock?.starting ?? false;
  useEffect(() => {
    if (dock === null) return;
    setOpened((current) =>
      dockStarting
        ? current === null && offersStart ? "new" : current
        : current === "restart" || current === "quota"
        ? current
        : null
    );
  }, [dockStarting]);
  const runLine = (() => {
    if (!validRun || !run.data) return null;
    const current = run.data;
    if (recutStopped) {
      return (
        <p data-placement="line" className={LINE}>
          {t("tasks.video.recutStopped")}
        </p>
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
        <div className={`flex flex-col ${offerGap}`}>
          <p data-placement="line" className={LINE}>{signOffEnding}</p>
          {restartOffer}
        </div>
      );
    }
    if (stop !== null) return null;
    if (slowCut !== null) {
      return (
        <div data-placement="line" className="flex flex-col gap-1">
          <p data-placement="line" data-recut-slow={slowCut} className={LINE}>
            {t("tasks.video.recutSlowLine", { number: slowCut })}
          </p>
          {paneOpen ? null : (
            <>
              <p className="text-xs text-muted-foreground">
                {t("tasks.video.recutSlowHint")}
              </p>
              <div>
                <Button
                  variant="outline"
                  size="xs"
                  className="pointer-coarse:h-11"
                  onClick={() => void videoMedia.refetch()}
                >
                  {t("tasks.video.checkAgain")}
                </Button>
              </div>
            </>
          )}
        </div>
      );
    }
    if (planDecisionInPlan && online) {
      return (
        <p
          data-placement="line"
          data-ui-region="run-plan-decision"
          className={LINE}
        >
          {t("tasks.run.planDecisionWaiting")}
        </p>
      );
    }
    if (seatLabel !== null && online && waitingOnYou) {
      return (
        <>
          <p data-placement="line" className={LINE}>
            {t("tasks.seatHandover.waitingYou", { step: seatLabel })}
          </p>
          <Button
            size="xs"
            className="pointer-coarse:h-11"
            onClick={onReviewStep}
          >
            {t("tasks.seatHandover.takeTurn")}
          </Button>
        </>
      );
    }
    if (recutting !== null && current.status === "running") {
      return (
        <>
          <p data-placement="line" className={LINE}>
            {t("tasks.video.recutAnnounce", { next: recutting })}
          </p>
          <Button
            variant="link"
            size="xs"
            className="px-0 pointer-coarse:h-11"
            onClick={onReviewStep}
          >
            {copy.review}
          </Button>
        </>
      );
    }
    if (othersSeat !== null && online) {
      return (
        <p data-placement="line" className={LINE}>
          {othersSeatLine(t, locale, othersSeat, seatDeciders)}
        </p>
      );
    }
    if (waitingOnYou && online) {
      return (
        <>
          <p data-placement="line" className={LINE}>
            {copy.line}
          </p>
          <Button
            variant="link"
            size="xs"
            className="px-0 pointer-coarse:h-11"
            onClick={onReviewStep}
          >
            {copy.review}
          </Button>
        </>
      );
    }
    if (waitingOnOthers && online) {
      return (
        <p data-placement="line" className={LINE}>
          {t("tasks.stepApproval.refusal.outside")}
        </p>
      );
    }
    if (!online) {
      return (
        <p data-placement="line" className={LINE}>
          {t("tasks.controls.offline")}
        </p>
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
          <p data-placement="line" className={LINE}>
            {t("tasks.run.line.queued")}
          </p>
        );
      case "waiting_capacity":
        if (current.seatWait !== null && current.seatWait !== undefined) {
          seatWaitSentence = (
            <p data-placement="detail">
              {seatWaitLine(t, current.seatWait, locale)}
            </p>
          );
          return null;
        }
        return (
          <p data-placement="line" className={LINE}>
            {t("tasks.run.line.started", {
              time: timeOf(current.startedAt ?? current.createdAt),
            })}
          </p>
        );
      case "running":
      case "waiting_input":
        return (
          <p data-placement="line" className={LINE}>
            {t("tasks.run.line.started", {
              time: timeOf(current.startedAt ?? current.createdAt),
            })}
          </p>
        );
      case "paused":
        return (
          <p data-placement="line" className={LINE}>
            {t("tasks.run.line.paused")}
          </p>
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
            (activeRun && !outputsRefused && deliveryShown &&
              runWithoutCardStep !== runId));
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
          <div className={`flex flex-col ${offerGap}`}>
            {stoppedChild != null
              ? <ChildStoppedLine child={stoppedChild} />
              : line === undefined
              ? null
              : <p data-placement="line" className={LINE}>{line}</p>}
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
          </div>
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
        finishedText = !stepsKnown || lasted === null
          ? t("tasks.run.line.finishedAt", {
            time: timeOf(current.finishedAt ?? current.updatedAt),
          })
          : t(
            changed?.runId === runId
              ? "tasks.run.line.finishedFiles"
              : "tasks.run.line.finished",
            {
              files: changed?.runId === runId ? changed.files : 0,
              steps: steps.data.items.length,
              duration: durationText(t, lasted),
            },
          );
        if (pullRequestsUnread) {
          return (
            <Notice
              action={
                <Button
                  onClick={() => void finishedPullRequests.refetch()}
                  size="xs"
                  variant="outline"
                  className="pointer-coarse:h-11"
                >
                  {t("core.actions.retry")}
                </Button>
              }
              data-testid="finished-pull-requests-error"
              tone="error"
            >
              {t("tasks.run.finished.pullRequestsUnread")}
            </Notice>
          );
        }
        if (!mayStartRuns) return null;
        if (updatesPullRequest !== null) {
          return (
            <div className={`flex flex-col ${offerGap}`}>{restartOffer}</div>
          );
        }
        if (!endedWithoutPullRequest) return null;
        return activeRun && !outputsRefused && deliveryShown &&
            runWithoutCardStep !== runId && opened === null
          ? null
          : <div className={`flex flex-col ${offerGap}`}>{restartOffer}</div>;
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
  const stepOf = (id: string) =>
    steps.data?.items.find((item) => item.id === id);
  const withSteered = (row: RunStepRow): RunStepRow => {
    const step = stepOf(row.id);
    if (step === undefined || !steeredReviews.has(step.stepKey)) return row;
    return titleNote(row, t("tasks.run.activity.steeredLabel"));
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
  const withChildTitle = (row: TimelineRow): TimelineRow => {
    const child = stepOf(row.id)?.childRun;
    return child === undefined || child === null
      ? row
      : { ...row, title: childStepTitle(t, row.title, child) };
  };
  const withPhaseTitle = (
    { phaseTitle, gateNote, turnNote, switchNote, description, ...row }:
      TimelineRow,
  ): RunStepRow =>
    [phaseTitle, gateNote, switchNote, turnNote]
      .filter((note) => note !== undefined)
      .reduce<RunStepRow>(
        (current, note) => withMore(current, `note:${note}`, <p>{note}</p>),
        { ...row, summary: description },
      );
  const withTurnBadge = (row: RunStepRow): RunStepRow => {
    const step = stepOf(row.id);
    const badge = step === undefined ? undefined : stuckTurnOf(t, step).badge;
    return badge === undefined ? row : titleNote(row, badge);
  };
  const withReview = (row: RunStepRow): RunStepRow => {
    const step = stepOf(row.id);
    return step?.review === undefined
      ? row
      : withMore(row, "review", <StepReviewLines step={step} />);
  };
  const withSeatMemory = (row: RunStepRow): RunStepRow => {
    const memory = stepOf(row.id)?.seatMemory;
    return !memory || memory.given + memory.leftOut === 0
      ? row
      : withMore(row, "memory", <SeatMemoryLine memory={memory} />, "first");
  };
  const withChildRun = (row: RunStepRow): RunStepRow => {
    const child = stepOf(row.id)?.childRun;
    return child === undefined || child === null ? row : withMore(
      row,
      "child",
      <ChildRunPart child={child} parentRunId={runId} />,
      "first",
    );
  };
  const withRetry = (row: RunStepRow): RunStepRow => {
    const step = stepOf(row.id);
    if (
      !mayRetrySteps || step === undefined ||
      !offersStepRetry(run.data?.status, step)
    ) return row;
    const name = labels.get(row.id)!;
    return withMore(
      { ...row, offersAction: true },
      "retry",
      <RetryStepButton
        onRetried={() => setRetriedStep({ stepKey: step.stepKey, name })}
        runId={runId}
        stepId={step.id}
        stepName={name}
        taskId={taskId}
      />,
    );
  };
  const withTranscript = (row: RunStepRow): RunStepRow => {
    const offer = transcripts.get(row.id);
    if (offer === undefined) return row;
    const label = t(
      offer === "agent"
        ? "tasks.run.transcript.agent"
        : "tasks.run.transcript.output",
    );
    return withMore(
      row,
      "transcript",
      offer === "nothing"
        ? (
          <p data-transcript="nothing">
            {t("tasks.run.transcript.nothing")}
          </p>
        )
        : (
          <div data-transcript={offer}>
            <Button
              aria-label={t("tasks.run.transcript.forStep", {
                label,
                step: labels.get(row.id)!,
              })}
              data-transcript-step={row.id}
              onClick={() => readTranscript(row.id)}
              variant="ghost"
              size="xs"
              className="-ms-2 pointer-coarse:h-11"
            >
              {offer === "agent"
                ? <MessageSquareIcon aria-hidden="true" />
                : <SquareTerminalIcon aria-hidden="true" />}
              {label}
            </Button>
          </div>
        ),
    );
  };
  const withGiven = (row: RunStepRow): RunStepRow => {
    const offer = given.get(row.id);
    if (offer === undefined) return row;
    return withMore(
      row,
      "given",
      <Button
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
        variant="ghost"
        size="xs"
        className="-ms-2 pointer-coarse:h-11"
      >
        {t("tasks.run.given.open")}
      </Button>,
    );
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
          ).map(withChildTitle).map(withPhaseTitle).map(withReview).map(
            withSeatMemory,
          ).map(withChildRun).map(withGiven)
            .map(withSteered).map(withTurnBadge).map(withRetry).map(
              withTranscript,
            ),
          [...handoverEvents, ...activityEvents].map(rowOf),
        ),
        ...(receipts.authority === authority ? receipts.events : []).map(
          rowOf,
        ),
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
  const statusWord = !validRun || !run.data
    ? null
    : recutStopped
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
    : wait?.kind === "slot"
    ? slotWaitStatusOf(wait) === "waitingForCommitHolder"
      ? t("tasks.conversation.status.waitingForCommitHolder", {
        machine: wait.machine,
      })
      : t("tasks.run.status.waitingSlot")
    : wait !== null
    ? t("tasks.run.status.queued")
    : t(`tasks.run.status.${run.data.status}`);
  const lineDocked = validRun && run.data !== undefined &&
    LIVE_RUN_STATUSES.has(run.data.status) && wait === null &&
    outcome === null && lapsed === null && stop === null && !recutStopped;
  const [stepsToggled, setStepsToggled] = useState<boolean | null>(null);
  const [seenUnfinished, setSeenUnfinished] = useState(false);
  if (
    !seenUnfinished && run.data !== undefined &&
    run.data.status !== "completed"
  ) setSeenUnfinished(true);
  const stepsOpen = stepsToggled ??
    (seenUnfinished || run.data?.status !== "completed" ||
      choiceStepId !== null);
  const lineFollowsSteps = run.data?.status === "completed";
  const stepSelectId = useId();
  const stepCount = steps.data?.items.length ?? 0;
  const runBaseSha = run.data?.workspaceBaseSha ?? run.data?.baseSha ?? null;
  return (
    <section
      aria-labelledby="task-run-heading"
      data-ui-region="task-run"
      className="flex flex-col gap-3"
    >
      <h2 id="task-run-heading" tabIndex={-1} className="sr-only">
        {t("tasks.run.heading")}
      </h2>
      {statusWord === null ? null : (
        <InRunDock place="status">
          <span
            data-slot="run-state"
            key={typeof statusWord === "string" ? statusWord : undefined}
            className="shrink-0 animate-in font-medium whitespace-nowrap text-foreground duration-300 slide-in-from-bottom-1 motion-reduce:animate-none"
          >
            {statusWord}
          </span>
          {lineDocked ? runLine : null}
          {validRun && wait === null && run.data?.placementReason
            ? <PlacementNotice reason={run.data.placementReason} />
            : null}
          {seatWaitSentence}
        </InRunDock>
      )}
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
                  ...(current.authority === authority ? current.events : []),
                  event,
                ],
              }))}
          />
        )
        : null}
      {validRun && run.data?.parentRun != null
        ? <ParentRunLine parent={run.data.parentRun} />
        : null}
      {validRun && runBaseSha !== null
        ? (
          <p data-testid="run-base-commit" className={LINE}>
            <ReferenceText
              known={knownCommits([runBaseSha])}
              text={t("tasks.run.baseCommit", {
                sha: shortCommit(runBaseSha),
              })}
            />
          </p>
        )
        : null}
      {lineDocked || lineFollowsSteps ? null : runLine}
      {finishedText !== undefined && stepEvents === null
        ? <p data-placement="line" className={LINE}>{finishedText}</p>
        : null}
      {stop === null || stop.fromDecision
        ? null
        : (
          <div className={`flex flex-col ${offerGap}`}>
            <Notice tone="warning" data-ui-region="run-stopped">
              {timeStop === null
                ? <p>{stop.reason}</p>
                : (
                  <div className="flex flex-col gap-1">
                    <p className="font-medium">{timeStop.title}</p>
                    <p>{timeStop.body}</p>
                  </div>
                )}
            </Notice>
            {restartOffer}
          </div>
        )}
      {endReasonText === null
        ? null
        : <p data-placement="end-reason" className={LINE}>{endReasonText}</p>}
      {phase === undefined ? null : (
        <p className={LINE}>
          {t("tasks.run.phase", {
            number: phase.number,
            total: phase.total,
            title: phase.title,
          })}
        </p>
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
            key={`route:${runId}`}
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
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        aria-label={t("tasks.run.updates")}
        data-slot="run-updates"
        className="sr-only"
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
              {stepUpdate && !threadShown && !steps.isError && !invalidSteps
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
      </div>
      {validRun && run.data
        ? (
          <RunRulesChangedNotice
            model={rules}
            onShowDetails={showRulesDetails}
          />
        )
        : null}
      {validRun && run.data?.workflowId !== undefined
        ? (
          <RouterLink
            data-testid="run-on-canvas"
            params={{ workflowId: run.data.workflowId }}
            search={{ run: runId }}
            to="/library/workflows/$workflowId/edit"
            variant="quiet"
          >
            {t("tasks.run.showOnCanvas" as never)}
          </RouterLink>
        )
        : null}

      {stepEvents === null ? null : (
        <RunStepRows
          {...timelineProps}
          rows={folds ? stepEvents.slice(0, 3) : stepEvents}
          summary={finishedText === undefined
            ? t("tasks.run.stepsSummary", { count: stepCount })
            : <span data-placement="line">{finishedText}</span>}
          open={stepsOpen}
          onOpenChange={setStepsToggled}
          earlier={folds
            ? {
              rows: stepEvents.slice(3),
              summary: t("tasks.run.earlierSteps", {
                count: stepEvents.length - 3,
              }),
              label: t("tasks.run.earlierStepsLabel"),
            }
            : undefined}
        >
          {(cursors.length > 1 || !!steps.data?.nextCursor) && (
            <nav
              aria-label={t("tasks.run.timeline")}
              aria-busy={steps.isFetching || undefined}
              data-slot="run-step-pages"
              className="flex items-center gap-2 pt-1"
            >
              <Button
                variant="outline"
                size="sm"
                className="pointer-coarse:h-11"
                disabled={cursors.length <= 1 || steps.isFetching}
                onClick={() => setCursors(cursors.slice(0, -1))}
              >
                {t("projects.onboarding.pagination.previous")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="pointer-coarse:h-11"
                disabled={steps.isFetching || steps.isError || invalidSteps ||
                  !steps.data?.nextCursor}
                onClick={() => {
                  if (steps.data?.nextCursor) {
                    setCursors([...cursors, steps.data.nextCursor]);
                  }
                }}
              >
                {steps.isFetching
                  ? t("projects.onboarding.pagination.loading")
                  : t("projects.onboarding.pagination.next")}
              </Button>
            </nav>
          )}
        </RunStepRows>
      )}
      {lineFollowsSteps && !lineDocked ? runLine : null}
      {run.isPending
        ? (
          <LoadingArea>
            <div
              aria-busy="true"
              aria-label={t("tasks.session.state.loading")}
              role="status"
              className="flex flex-col gap-4"
            >
              {[0, 1, 2].map((row) => (
                <Skeleton className="h-4 w-full" key={row} />
              ))}
            </div>
          </LoadingArea>
        )
        : run.isError || mismatch
        ? (
          <Notice
            role="alert"
            tone="error"
            data-ui-region="run-load-failed"
            action={forbidden ? undefined : (
              <Button
                size="xs"
                variant="outline"
                className="pointer-coarse:h-11"
                onClick={() => void run.refetch()}
              >
                {t("tasks.live.retry")}
              </Button>
            )}
          >
            <h2 className="font-medium">
              {t(forbidden ? "tasks.live.forbidden" : "tasks.run.loadFailed")}
            </h2>
          </Notice>
        )
        : validRun && run.data
        ? (
          <>
            {steps.isPending
              ? (
                <LoadingArea>
                  <p className={LINE} role="status">
                    {t("tasks.inbox.loading")}
                  </p>
                </LoadingArea>
              )
              : steps.isError || invalidSteps
              ? (
                <Notice
                  tone={forbidden ? "error" : "warning"}
                  data-ui-region="run-steps-failed"
                  action={forbidden ? undefined : (
                    <Button
                      size="xs"
                      variant="outline"
                      className="pointer-coarse:h-11"
                      onClick={() => void steps.refetch()}
                    >
                      {t("tasks.live.retry")}
                    </Button>
                  )}
                >
                  {t(forbidden ? "tasks.live.forbidden" : "tasks.live.error")}
                </Notice>
              )
              : (
                <>
                  {steps.data.items.length > 0 && (
                    <>
                      <div
                        data-landing-step={selectedStepId}
                        className="flex flex-col"
                      >
                        <SessionStepThread
                          key={selectedStepId}
                          stepId={selectedStepId}
                          taskId={taskId}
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
                          stepName={steps.data.items.length === 1
                            ? stepTitleAmong(
                              t,
                              steps.data.items,
                              steps.data.items[0]!.stepKey,
                            )
                            : undefined}
                          highlightedItemId={itemParam ?? undefined}
                          rawOutput={null}
                        />
                      </div>
                      {nowLinePublished ? null : nowLine}
                    </>
                  )}
                </>
              )}
          </>
        )
        : null}
      {!run.isPending && !run.isError && !mismatch && validRun &&
          run.data &&
          !steps.isPending && !steps.isError && !invalidSteps
        ? (
          <InRunDock place="related" fallback="hidden">
            <TaskRunRevision
              refusalShownBeside={false}
              onFiles={reportFiles}
              taskId={taskId}
              runId={runId}
              baseSha={run.data.workspaceBaseSha ?? run.data.baseSha}
            />
          </InRunDock>
        )
        : null}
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

      {activeRun && run.data && !outputsRefused
        ? (
          <InRunDock place="checks">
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
              signInExpired={signInStep !== undefined}
              signInRetry={signInRetry}
              finished={finishedOffer}
              offline={connectivity === "offline" ||
                connectivity === "reconnecting"}
              onTellBakery={() => void focusMessageField()}
              onCardNamesNextStep={reportCardStep}
              onMoreTriesOffered={reportMoreTries}
              onOpenRules={() =>
                void globalThis.open(
                  "/settings/organization/repository-rules",
                  "_blank",
                  "noopener",
                )}
            />
          </InRunDock>
        )
        : null}
      {validRun && run.data
        ? (
          <InRunDock place="panel">
            {readable && steps.data !== undefined && stepCount > 1
              ? (
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor={stepSelectId}
                    className="text-xs font-medium text-muted-foreground"
                  >
                    {t("session.thread.stepSelect")}
                  </label>
                  <NativeSelect
                    id={stepSelectId}
                    size="sm"
                    className="w-full"
                    value={selectedStepId}
                    onChange={(event) => setOutputStepId(event.target.value)}
                  >
                    {steps.data.items.map((step) => (
                      <NativeSelectOption key={step.id} value={step.id}>
                        {labels.get(step.id)!}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>
              )
              : null}
            {readable && stepCount > 0 && !outputsRefused
              ? (
                <section
                  data-ui-region="run-raw-output"
                  aria-labelledby={`${stepSelectId}-raw`}
                  className="flex min-w-0 flex-col gap-2"
                >
                  <h3
                    id={`${stepSelectId}-raw`}
                    className="text-xs font-medium text-muted-foreground"
                  >
                    {t("session.thread.rawOutput")}
                  </h3>
                  {selectedThread.phase === "none"
                    ? (
                      <p className="text-sm text-muted-foreground">
                        {stepCount === 1
                          ? t("session.thread.noSessionNamed", {
                            step: labels.get(selectedStepId)!,
                          })
                          : t("session.thread.noSession")}
                      </p>
                    )
                    : null}
                  {outputsRefused ? null : (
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
                          error:
                            steps.data?.items.find((step) =>
                              step.id === selectedStepId
                            )?.error ?? null,
                        },
                        formatRowTime,
                      )}
                    />
                  )}
                </section>
              )
              : null}
            <section
              id="run-details"
              aria-labelledby={`${stepSelectId}-details`}
              className="flex min-w-0 flex-col gap-2 text-sm"
            >
              <h3
                id={`${stepSelectId}-details`}
                className="text-xs font-medium text-muted-foreground"
              >
                {t("tasks.run.details")}
              </h3>
              <p data-testid="run-id-row">
                {t("tasks.run.id")}{" "}
                <ReferenceLink kind="run" value={run.data.id} />
              </p>
              {(run.data.workspaceBaseSha ?? run.data.baseSha) === null
                ? null
                : (
                  <p>
                    <ReferenceText
                      known={knownCommits([
                        run.data.workspaceBaseSha ?? run.data.baseSha,
                      ])}
                      text={t("tasks.run.startedFrom", {
                        sha: shortCommit(
                          (run.data.workspaceBaseSha ?? run.data.baseSha)!,
                        ),
                      })}
                    />
                  </p>
                )}
              {startPoint === null ? null : (
                <div data-testid="run-start-point">
                  <p>{startPoint.line}</p>
                  {startPoint.reason === null
                    ? null
                    : (
                      <p className="text-muted-foreground">
                        {startPoint.reason}
                      </p>
                    )}
                </div>
              )}
              <RunRulesDetails
                finished={run.data.finishedAt !== null}
                model={rules}
                settingsVersion={run.data.repositoryProfileRevision}
                stepNames={stepNames}
              />
              {usage
                ? (
                  <p>
                    {t("tasks.run.output.usage", {
                      input: usage.inputTokens ?? t("tasks.run.unknown"),
                      output: usage.outputTokens ?? t("tasks.run.unknown"),
                      cost: usage.costUsd ?? t("tasks.run.unknown"),
                    })}
                  </p>
                )
                : null}
            </section>
          </InRunDock>
        )
        : null}
    </section>
  );
}
