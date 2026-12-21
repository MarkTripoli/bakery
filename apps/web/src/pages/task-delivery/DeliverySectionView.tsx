import { useEffect, useId, useState } from "react";
import { OutputsNoAccess } from "../../app/no-access.tsx";
import { focusAfterPaint } from "../../app/focus.ts";
import { useShellViewport } from "../../app/responsive.ts";
import { shortCommit } from "@/lib/short-reference";
import { LoadFailedState } from "@/components/load-failed";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DeliveryActionButton,
  DeliveryDialog,
  DeliveryNotice,
} from "@/components/delivery-controls";
import { fieldDescription, FormField } from "@/components/form-field";
import { Textarea } from "@/components/ui/textarea";
import { PanelArtifactLink } from "../task-tools/PanelArtifactLink.tsx";
import { ExternalLinkIcon } from "lucide-react";
import { IN_NEW_TAB, OpensInNewTab } from "../task-tools/elsewhere.tsx";
import { PanelLink } from "../task-tools/PanelLink.tsx";
import { knownCommits, ReferenceText } from "../../app/ReferenceText.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import type { MessageKey } from "@bakery/i18n";
import { blockedHostCopy } from "./blocked-host-copy.ts";
import { DeliveryBody } from "./DeliveryBody.tsx";
import {
  DeliveryButton,
  type DeliveryEmphasis,
  DeliveryFrame,
  DeliveryLink,
  DeliveryNow,
  DeliveryRouterLink,
  DeliveryRow,
  DeliveryRows,
} from "./DeliveryCard.tsx";
import type { FinishedOffer } from "./run-after-finish.ts";
import { MoreTriesDialog } from "./MoreTriesDialog.tsx";
import type { MoreTriesPhase } from "./use-more-tries.ts";
import { checksUnavailableBody } from "./check-copy.ts";
import {
  type ApprovalChoice,
  type DeliveryModel,
  type MergeView,
  moreTriesRoom,
  type NowCard,
  type SignInRetry,
} from "./model.ts";
import type { DecisionPhase } from "./use-approval-decision.ts";
import type { GoBackPhase } from "./use-go-back.ts";
import { type DeliveryTrace, mayDo } from "./trace.ts";
import { environmentWord, releaseCopy, releaseTone } from "./release-copy.ts";
import {
  MERGE_NOTICE_KEYS,
  MERGE_REFUSAL_ABOVE,
  mergeBlockedCopy,
  type MergeCardAction,
  mergeNoChecksCopy,
  mergeReadyCopy,
  type MergeTarget,
  mergeWorkingCopy,
} from "./merge-copy.ts";
import type { MergePhase } from "./merge-refusal.ts";

export type DeliveryViewState = "loading" | "error" | "forbidden" | "ready";

export type DeliverySectionViewProps = Readonly<{
  taskId: string;
  state: DeliveryViewState;
  model: DeliveryModel | null;
  offline: boolean;
  /** When the last read arrived, already formatted, shown while offline. */
  lastUpdated: string | null;
  onRetry: () => void;
  /** Scroll to and focus the task's message box. */
  onTellBakery: () => void;
  onOpenRules: () => void;
  /** Where the person's decision on the approval stands. */
  decisionPhase: DecisionPhase;
  /** Sends the decision; resolves to how it ended (`idle` when accepted). */
  onDecide: (
    choice: ApprovalChoice,
    comment: string,
  ) => Promise<DecisionPhase>;
  /** Reads the approvals again after a failed read. */
  onRetryApprovals: () => void;
  /** Where a request to merge, or to check an unknown merge, stands. */
  mergePhase: MergePhase;
  /** The branch and commit the last merge request named, for its refusal. */
  mergeTarget: MergeTarget | null;
  /** Asks Bakery to merge; resolves to how it ended (`idle` when accepted). */
  onMerge: (view: MergeView) => Promise<MergePhase>;
  /** Reads GitHub again for an unknown merge; it never sends a second merge. */
  onCheckAgain: (pullRequestId: string) => Promise<MergePhase>;
  /** Forgets the last merge notice before a new attempt. */
  onClearMerge: () => void;
  goBackPhase: GoBackPhase;
  onGoBack: (deploymentId: string, reason: string) => Promise<GoBackPhase>;
  onClearGoBack: () => void;
  trace: DeliveryTrace | null;
  mayGiveMoreTries: boolean;
  moreTriesPhase: MoreTriesPhase;
  onGiveMoreTries: (tries: number) => Promise<MoreTriesPhase>;
  onClearMoreTries: () => void;
  triesOffer: TriesOffer | null;
  onTriesOffer: (offer: TriesOffer | null) => void;
  checkHosts: CheckHostsOffer;
  signInRetry?: SignInRetry | null;
  finished?: FinishedOffer | null;
}>;

export type CheckHostsOffer = Readonly<{
  repositoryId: string | null;
  archived: boolean;
  pending: boolean;
  mayAllow: boolean;
  allowed: ReadonlySet<string>;
}>;

/** The Now card's title takes focus after a decision, so it is announced. */
const NOW_TITLE_ID = "delivery-now-title";
const NOTICE_ID = "delivery-approval-notice";
const DISPUTE_NEXT_STEP = [
  "tasks.delivery.now.stopped.dispute.nextNone",
  "tasks.delivery.now.stopped.dispute.nextOne",
  "tasks.delivery.now.stopped.dispute.next",
] as const;

type Translate = ReturnType<typeof useI18n>["translate"];

type NowCopy = Readonly<{
  title: string;
  body: string;
  action:
    | "tell"
    | "rules"
    | "decide"
    | "retryApprovals"
    | Exclude<MergeCardAction, null>
    | "goBack"
    | "chooseNext"
    | "tellAndMoreTries"
    | "moreTries"
    | "readDocuments"
    | "allowHosts"
    | "tellAndAllowHosts"
    | "finished"
    | null;
}>;

type MoreTriesOffer = "offer" | "ask" | "none";

export type TriesOffer = Readonly<
  { count: number; max: number; allowed: number | null }
>;

function nowCopy(
  t: Translate,
  now: Exclude<NowCard, Readonly<{ kind: "paused" }>>,
  context: Readonly<{
    model: DeliveryModel;
    moreTries: MoreTriesOffer;
    finished: FinishedOffer | null;
  }>,
): NowCopy {
  const next = t("tasks.delivery.now.nextStep");
  switch (now.kind) {
    case "ended":
      if (now.ending === "completed") return finishedCopy(t, context.finished);
      return {
        title: now.fix === null
          ? t("tasks.delivery.now.ended.checking.title")
          : t("tasks.delivery.now.ended.fixing.title", {
            attempt: now.fix.attempt,
            max: now.fix.max,
          }),
        body: typeof now.ending === "string"
          ? t(`tasks.delivery.now.ended.body.${now.ending}`)
          : t(now.ending.fileCheck.key, now.ending.fileCheck.values),
        action: null,
      };
    case "checking":
      // Results for an older commit: one sentence here says so, and no second
      // banner repeats it (#57 redesign).
      return context.model.outOfDate
        ? {
          title: t("tasks.delivery.now.checking.stale.title"),
          body: t("tasks.delivery.now.checking.stale.body"),
          action: null,
        }
        : {
          title: t("tasks.delivery.now.checking.title"),
          body: t("tasks.delivery.now.checking.body"),
          action: null,
        };
    case "fixing": {
      // What the running try was asked to fix, when the record says: it is the
      // one place the headline names it, the list of tries gives each try's own.
      const running = context.model.fixing?.tries.find((entry) =>
        entry.running
      );
      const checks = running?.checkNames.length ?? 0;
      const blocking = running?.blocking ?? 0;
      const what = checks > 0 && blocking > 0
        ? t("tasks.delivery.now.fixing.whatBoth", { checks, blocking })
        : checks > 0
        ? t("tasks.delivery.now.fixing.whatChecks", { checks })
        : blocking > 0
        ? t("tasks.delivery.now.fixing.whatFindings", { blocking })
        : null;
      const last = now.attempt >= now.max;
      return {
        title: t("tasks.delivery.now.fixing.title", {
          attempt: now.attempt,
          max: now.max,
        }),
        body: what === null
          ? t(
            last
              ? "tasks.delivery.now.fixing.bodyLast"
              : "tasks.delivery.now.fixing.body",
          )
          : t(
            last
              ? "tasks.delivery.now.fixing.bodyWhatLast"
              : "tasks.delivery.now.fixing.bodyWhat",
            { what },
          ),
        action: null,
      };
    }
    case "clean":
      return {
        title: t("tasks.delivery.now.clean.title"),
        // The title says it; the two settled lines under it say why (#57).
        body: "",
        action: null,
      };
    case "approval":
      return {
        title: t("tasks.delivery.now.approval.title"),
        body: t("tasks.delivery.now.approval.body"),
        action: "decide",
      };
    case "approvalUnknown":
      return {
        title: t("tasks.delivery.now.approvalUnknown.title"),
        body: t("tasks.delivery.now.approvalUnknown.body"),
        action: "retryApprovals",
      };
    case "approved":
      return {
        title: t("tasks.delivery.now.approved.title"),
        body: t("tasks.delivery.now.approved.body"),
        action: null,
      };
    case "mergeReady":
      return mergeReadyCopy(t, now);
    case "mergeNoPermission":
      return {
        title: t("tasks.delivery.now.mergeNoPermission.title"),
        body: t("tasks.delivery.now.mergeNoPermission.body"),
        action: null,
      };
    case "mergeUnknown":
      return {
        title: t("tasks.delivery.now.mergeUnknown.title"),
        body: t("tasks.delivery.now.mergeUnknown.body", { head: now.head }),
        action: "checkAgain",
      };
    case "mergeWorking":
      return mergeWorkingCopy(t);
    case "mergeBlocked":
      return mergeBlockedCopy(t, now);
    case "mergeNoChecks":
      return mergeNoChecksCopy(t, now.head);
    case "mergeRefused":
      return {
        title: t("tasks.delivery.now.mergeRefused.title"),
        body: t("tasks.delivery.now.mergeRefused.body"),
        action: "refused",
      };
    case "mergeMoved":
      return {
        title: t(
          now.tried
            ? "tasks.delivery.now.mergeMoved.title"
            : "tasks.delivery.now.mergeMovedUntried.title",
        ),
        body: t("tasks.delivery.now.mergeMoved.body", {
          approved: now.approved,
          current: now.current,
        }),
        action: null,
      };
    case "release":
      return releaseCopy(t, now, shortCommit);
    case "changesRequested":
      return {
        title: t("tasks.delivery.now.changesRequested.title"),
        body: t("tasks.delivery.now.changesRequested.body"),
        action: null,
      };
    case "rejected":
      return {
        title: t("tasks.delivery.now.rejected.title"),
        body: t("tasks.delivery.now.rejected.body"),
        action: null,
      };
    case "checksFailed":
      return {
        title: t("tasks.delivery.now.checksFailed.title", {
          count: now.failed,
        }),
        body: `${t("tasks.delivery.now.checksFailed.body")} ${next}`,
        action: "tell",
      };
    case "stopped":
      return stoppedCopy(t, now, next, context.moreTries);
    case "limit": {
      const body = [
        t("tasks.delivery.now.stopped.limitBody", {
          count: now.tried,
          findings: now.blocking,
          max: now.max,
          room: now.room,
        }),
        now.merged ? null : t("tasks.delivery.now.stopped.notMerged"),
        context.moreTries === "ask"
          ? t("tasks.delivery.now.stopped.askAdmin")
          : null,
      ].filter((part) => part !== null).join(" ");
      return {
        title: now.phase === undefined
          ? t("tasks.delivery.now.stopped.limitTitle")
          : t("tasks.delivery.now.stopped.limitPhaseTitle", now.phase),
        body,
        action: context.moreTries === "offer" ? "moreTries" : null,
      };
    }
  }
}

function stoppedCopy(
  t: Translate,
  now: Extract<NowCard, { kind: "stopped" }>,
  next: string,
  moreTries: MoreTriesOffer,
): NowCopy {
  // "Nothing was merged." goes after the reason and before what to do next,
  // unless a merge attempt did merge (#62, folded into the #57 redesign).
  const tell = (title: string, body: string): NowCopy => ({
    title,
    body: now.merged
      ? `${body} ${next}`
      : `${body} ${t("tasks.delivery.now.stopped.notMerged")} ${next}`,
    action: "tell",
  });
  switch (now.reason) {
    case "repair_cycles_exhausted": {
      const told = tell(
        now.phase === undefined
          ? t("tasks.delivery.now.stopped.cycles.title")
          : t("tasks.delivery.now.stopped.cycles.phaseTitle", now.phase),
        t("tasks.delivery.now.stopped.cycles.body", {
          max: now.max,
          count: now.blocking,
        }),
      );
      return moreTries === "offer"
        ? { ...told, action: "tellAndMoreTries" }
        : moreTries === "ask"
        ? {
          ...told,
          body: `${told.body} ${t("tasks.delivery.now.stopped.askAdmin")}`,
        }
        : {
          ...told,
          body: `${told.body} ${t("tasks.delivery.now.stopped.allUsed")}`,
        };
    }
    case "repair_time_exhausted":
      return tell(
        t("tasks.delivery.now.stopped.time.title"),
        t("tasks.delivery.now.stopped.remaining", { count: now.blocking }),
      );
    case "repair_budget_exhausted":
      return tell(
        t("tasks.delivery.now.stopped.budget.title"),
        t("tasks.delivery.now.stopped.remaining", { count: now.blocking }),
      );
    case "repeated_blocker":
      return tell(
        t("tasks.delivery.now.stopped.repeated.title"),
        now.findingTitle === null
          ? t("tasks.delivery.now.stopped.repeated.bodyUnnamed")
          : t("tasks.delivery.now.stopped.repeated.body", {
            title: now.findingTitle,
          }),
      );
    case "dispute_upheld": {
      const documents = [
        now.dispute?.reviewArtifactId,
        now.dispute?.fixReportArtifactId,
      ].filter(Boolean).length;
      return {
        title: t("tasks.delivery.now.stopped.dispute.title"),
        body: `${
          now.findingTitle === null
            ? t("tasks.delivery.now.stopped.dispute.bodyUnnamed")
            : t("tasks.delivery.now.stopped.dispute.body", {
              title: now.findingTitle,
            })
        } ${t(DISPUTE_NEXT_STEP[documents])}`,
        action: "readDocuments",
      };
    }
    case "verifier_requested_changes":
      return {
        title: t("tasks.delivery.now.stopped.verdict.title"),
        body: `${t("tasks.delivery.now.stopped.verdict.body")} ${
          t(
            now.verdictArtifactId
              ? "tasks.delivery.now.stopped.verdict.next"
              : "tasks.delivery.now.stopped.dispute.nextNone",
          )
        }`,
        action: "readDocuments",
      };
    case "checks_unavailable":
      return tell(
        t("tasks.delivery.now.stopped.checks.title"),
        checksUnavailableBody(t, now),
      );
    case "reviewer_unavailable":
    case "review_failed":
      return tell(
        t("tasks.delivery.now.stopped.review.title"),
        t(
          now.signInExpired === true
            ? "tasks.delivery.now.stopped.review.signInExpired"
            : "tasks.delivery.now.stopped.review.body",
        ),
      );
    case "policy_missing":
      return {
        title: t("tasks.delivery.now.stopped.policy.title"),
        body: t("tasks.delivery.now.stopped.policy.body"),
        action: "rules",
      };
    case "stale_evidence":
      return {
        title: t("tasks.delivery.now.checking.title"),
        body: t("tasks.delivery.now.checking.body"),
        action: null,
      };
  }
}

function finishedCopy(t: Translate, finished: FinishedOffer | null): NowCopy {
  const starts = finished?.onStartRun != null;
  if (finished?.delivers === true) {
    return {
      title: t("tasks.delivery.now.ended.stoppedEarly.title"),
      body: t(
        starts
          ? "tasks.delivery.now.ended.body.stoppedEarly"
          : "tasks.delivery.now.ended.body.stoppedEarlyNoStart",
      ),
      action: "finished",
    };
  }
  return {
    title: t("tasks.delivery.now.ended.completed.title"),
    body: starts && finished?.workflow != null
      ? t("tasks.delivery.now.ended.body.completed", {
        workflow: finished.workflow,
      })
      : t("tasks.delivery.now.ended.body.completedNoStart"),
    action: finished === null ? null : "finished",
  };
}

/**
 * The Now card's tone says whose turn it is: success when nothing is waiting,
 * information while Bakery is working, warning when it is the person's turn.
 */
function nowTone(
  now: NowCard,
): "success" | "information" | "warning" | "error" {
  switch (now.kind) {
    case "release":
      return releaseTone(now);
    case "clean":
    case "approved":
      return "success";
    case "checking":
    case "fixing":
    case "changesRequested":
    case "rejected":
    case "mergeUnknown":
    case "mergeWorking":
      return "information";
    case "ended":
      return now.ending === "completed" ? "information" : "warning";
    case "mergeBlocked":
    case "mergeNoChecks":
    case "mergeReady":
    case "mergeNoPermission":
    case "mergeRefused":
    case "mergeMoved":
    case "approval":
    case "approvalUnknown":
    case "paused":
    case "checksFailed":
    case "stopped":
    case "limit":
      return "warning";
  }
}

export function DeliverySectionView(
  {
    decisionPhase,
    lastUpdated,
    mayGiveMoreTries,
    mergePhase,
    mergeTarget,
    model,
    moreTriesPhase,
    offline,
    trace,
    onCheckAgain,
    goBackPhase,
    onClearGoBack,
    onClearMoreTries,
    onGiveMoreTries,
    onTriesOffer,
    triesOffer,
    onClearMerge,
    onDecide,
    onGoBack,
    onMerge,
    onOpenRules,
    onRetry,
    onRetryApprovals,
    onTellBakery,
    checkHosts,
    state,
    taskId,
    signInRetry = null,
    finished = null,
  }: DeliverySectionViewProps,
) {
  const { translate: t } = useI18n();
  const heading = t("tasks.delivery.heading");
  const nowShown = state === "ready" && model !== null && model.visible &&
    model.now.kind !== "paused";
  return (
    <DeliveryFrame heading={heading} headingShown={!nowShown}>
      {state === "loading" && (
        <DeliveryRow>
          <LoadingArea>
            <div
              aria-label={t("tasks.delivery.loading")}
              className="flex flex-col gap-3"
              role="status"
            >
              <Skeleton className="h-24 w-full" data-shape="surface" />
              <Skeleton className="h-5 w-full" data-shape="row" />
              <Skeleton className="h-5 w-full" data-shape="row" />
            </div>
          </LoadingArea>
        </DeliveryRow>
      )}
      {state === "error" && (
        <DeliveryRow>
          <LoadFailedState
            size="panel"
            action={
              <DeliveryButton onClick={onRetry}>
                {t("tasks.delivery.error.retry")}
              </DeliveryButton>
            }
            description={t("tasks.delivery.error.description")}
            title={t("tasks.delivery.error.title")}
            variant="region"
          />
        </DeliveryRow>
      )}
      {state === "forbidden" && (
        <DeliveryRow>
          <OutputsNoAccess />
        </DeliveryRow>
      )}
      {state === "ready" && model !== null && (
        <ReadyView
          taskId={taskId}
          decisionPhase={decisionPhase}
          lastUpdated={lastUpdated}
          mayGiveMoreTries={mayGiveMoreTries}
          trace={trace}
          mergePhase={mergePhase}
          mergeTarget={mergeTarget}
          model={model}
          moreTriesPhase={moreTriesPhase}
          onClearMoreTries={onClearMoreTries}
          onGiveMoreTries={onGiveMoreTries}
          onTriesOffer={onTriesOffer}
          triesOffer={triesOffer}
          offline={offline}
          onCheckAgain={onCheckAgain}
          goBackPhase={goBackPhase}
          onClearGoBack={onClearGoBack}
          onClearMerge={onClearMerge}
          onDecide={onDecide}
          onGoBack={onGoBack}
          onMerge={onMerge}
          onOpenRules={onOpenRules}
          onRetryApprovals={onRetryApprovals}
          signInRetry={signInRetry}
          onTellBakery={onTellBakery}
          checkHosts={checkHosts}
          finished={finished}
        />
      )}
    </DeliveryFrame>
  );
}

const NOTICE_COPY: Readonly<
  Record<"conflict" | "forbidden" | "error" | "unknown", MessageKey>
> = {
  conflict: "tasks.delivery.approval.conflict",
  forbidden: "tasks.delivery.approval.forbidden",
  error: "tasks.delivery.approval.error",
  unknown: "tasks.delivery.approval.unknown",
};

const MERGE_NOTICE_ID = "delivery-merge-notice";

type ApprovalDialog = "approve" | "changes" | "reject";

/** The contract's limit for a decision's comment, counted as the server does. */
const MAX_NOTE = 4000;

/** Opens a dialog's field only once the dialog really is open. */
const OPEN_DIALOG = '[data-slot="dialog-content"][data-state="open"]';
const MOUNTED_DIALOG = '[data-slot="dialog-content"]';

const fieldInOpenDialog = (id: string) => () =>
  document.querySelector<HTMLElement>(`${OPEN_DIALOG} [id="${id}"]`);

function ReadyView(
  {
    decisionPhase,
    goBackPhase,
    lastUpdated,
    mayGiveMoreTries,
    mergePhase,
    mergeTarget,
    model,
    moreTriesPhase,
    offline,
    onClearMoreTries,
    onGiveMoreTries,
    onTriesOffer,
    triesOffer,
    onCheckAgain,
    onClearGoBack,
    onClearMerge,
    onDecide,
    onGoBack,
    onMerge,
    onOpenRules,
    onRetryApprovals,
    onTellBakery,
    checkHosts,
    trace,
    taskId,
    signInRetry,
    finished,
  }: Readonly<{
    signInRetry: SignInRetry | null;
    finished: FinishedOffer | null;
    checkHosts: CheckHostsOffer;
    taskId: string;
    model: DeliveryModel;
    trace: DeliveryTrace | null;
    offline: boolean;
    lastUpdated: string | null;
    decisionPhase: DecisionPhase;
    mergePhase: MergePhase;
    mergeTarget: MergeTarget | null;
    goBackPhase: GoBackPhase;
    onGoBack: (deploymentId: string, reason: string) => Promise<GoBackPhase>;
    onClearGoBack: () => void;
    mayGiveMoreTries: boolean;
    moreTriesPhase: MoreTriesPhase;
    onGiveMoreTries: (tries: number) => Promise<MoreTriesPhase>;
    onClearMoreTries: () => void;
    triesOffer: TriesOffer | null;
    onTriesOffer: (offer: TriesOffer | null) => void;
    onMerge: (view: MergeView) => Promise<MergePhase>;
    onCheckAgain: (pullRequestId: string) => Promise<MergePhase>;
    onClearMerge: () => void;
    onDecide: (
      choice: ApprovalChoice,
      comment: string,
    ) => Promise<DecisionPhase>;
    onOpenRules: () => void;
    onRetryApprovals: () => void;
    onTellBakery: () => void;
  }>,
) {
  const { translate: t } = useI18n();
  const phone = useShellViewport() === "phone";
  const fieldId = useId();
  const changesFieldId = `${fieldId}-changes`;
  const [dialog, setDialog] = useState<ApprovalDialog | null>(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [comment, setComment] = useState("");
  const [goBackOpen, setGoBackOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonMissing, setReasonMissing] = useState(false);
  const reasonId = `${fieldId}-reason`;
  const release = model.release;
  const goingBack = goBackPhase === "working";
  const deciding = decisionPhase === "deciding";
  const triesRoom = moreTriesRoom(model.now);
  const triesSpent = model.now.kind === "limit"
    ? model.now.tried
    : model.now.kind === "stopped"
    ? model.now.max
    : null;
  const moreTries: MoreTriesOffer = triesRoom < 1
    ? "none"
    : mayGiveMoreTries
    ? "offer"
    : "ask";
  const nothingDelivered = model.headSha === null &&
    model.checks.total === 0 && model.review === null;
  const blockedChecks = model.now.kind === "checksFailed"
    ? model.now.blocked
    : undefined;
  const blockedCopy = blockedChecks === undefined
    ? null
    : blockedHostCopy(t, blockedChecks, {
      mayAllow: checkHosts.mayAllow && checkHosts.repositoryId !== null,
      archived: checkHosts.archived,
      pending: checkHosts.pending,
      allowed: checkHosts.allowed,
    });
  const plainCopy = model.now.kind === "paused"
    ? null
    : nowCopy(t, model.now, { model, moreTries, finished });
  const otherFailures = blockedChecks !== undefined &&
    model.now.kind === "checksFailed" &&
    blockedChecks.length < model.now.failed;
  const copy: NowCopy | null = plainCopy === null || blockedCopy === null
    ? plainCopy
    : otherFailures
    ? {
      title: plainCopy.title,
      body: [
        t("tasks.delivery.now.checksFailed.body"),
        blockedCopy.alsoLine,
        blockedCopy.askAdmin,
        t("tasks.delivery.now.nextStep"),
      ].filter((part) => part !== null).join(" "),
      action: blockedCopy.action === "allowHosts"
        ? "tellAndAllowHosts"
        : "tell",
    }
    : {
      title: blockedCopy.title,
      body: [
        blockedCopy.body,
        blockedCopy.allowedLine,
        blockedCopy.action === "tell" ? t("tasks.delivery.now.nextStep") : null,
      ].filter((part) => part !== null).join(" "),
      action: blockedCopy.action,
    };
  const blockedOutput = (blockedChecks ?? []).flatMap((check) =>
    check.evidenceVersionId === null
      ? []
      : [{ name: check.name, versionId: check.evidenceVersionId }]
  );
  const copyAction = copy?.action ?? null;
  const head = model.headSha === null ? "" : shortCommit(model.headSha);
  const known = knownCommits(model.commits);
  const note = comment.trim();
  const tooLong = note.length > MAX_NOTE;
  const changesHint = t("tasks.delivery.approval.changesDialog.hint");
  const changesError = tooLong
    ? t("tasks.delivery.approval.changesDialog.tooLong", {
      count: note.length,
      max: MAX_NOTE,
    })
    : undefined;
  const reasonHint = t("tasks.delivery.release.dialog.reason.help");
  const reasonError = reasonMissing
    ? t("tasks.delivery.release.dialog.reason.empty")
    : undefined;
  const waiting = model.approval?.state === "waiting";

  // Someone else decided, or the changes moved: a dialog asking for a decision
  // on an approval that is no longer waiting would only be refused.
  useEffect(() => {
    if (dialog !== null && !deciding && !waiting) {
      setDialog(null);
      setComment("");
    }
  }, [dialog, deciding, waiting]);

  const send = async (choice: ApprovalChoice, text: string) => {
    const outcome = await onDecide(choice, text);
    // A failed send that can be tried again keeps the dialog and its note.
    if (
      outcome === "error" || outcome === "unknown" || outcome === "forbidden"
    ) {
      return;
    }
    setDialog(null);
    setComment("");
    // Closing the dialog returns focus to the button that opened it, and that
    // happens in an effect that can run after the next frames, so this waits
    // until no dialog is open: a refusal's notice then takes focus, else the
    // card's title, which announces the new state.
    focusAfterPaint(() =>
      document.querySelector(MOUNTED_DIALOG) !== null ? null : (
        document.getElementById(NOTICE_ID) ??
          document.getElementById(NOW_TITLE_ID)
      )
    );
  };
  const closeDialog = () => {
    if (!deciding) setDialog(null);
  };
  const merge = model.merge;
  const mergeWorking = mergePhase === "working";
  // The merge moved on (someone else merged, the pull request changed, the
  // outcome became unknown): a dialog asking to merge would only be refused.
  useEffect(() => {
    if (mergeOpen && !mergeWorking && merge?.startable !== true) {
      setMergeOpen(false);
    }
  }, [mergeOpen, mergeWorking, merge?.startable]);
  const openMerge = () => {
    onClearMerge();
    setMergeOpen(true);
  };
  const confirmMerge = async () => {
    if (merge === null) return;
    await onMerge(merge);
    // The dialog closes with the answer, whatever it was; what happened is said
    // once, in the card, where the person looks next.
    setMergeOpen(false);
    focusAfterPaint(() =>
      document.querySelector(MOUNTED_DIALOG) !== null ? null : (
        document.getElementById(MERGE_NOTICE_ID) ??
          document.getElementById(NOW_TITLE_ID)
      )
    );
  };
  const checkAgain = async () => {
    if (merge === null) return;
    await onCheckAgain(merge.pullRequestId);
    focusAfterPaint(() => document.getElementById(NOW_TITLE_ID));
  };
  const openDialog = (next: ApprovalDialog) => {
    setDialog(next);
    // A note is typed straight away, so its field, not the close button, takes focus.
    if (next === "changes") focusAfterPaint(fieldInOpenDialog(changesFieldId));
  };

  const openGoBack = () => {
    onClearGoBack();
    setReason("");
    setReasonMissing(false);
    setGoBackOpen(true);
    focusAfterPaint(fieldInOpenDialog(reasonId));
  };
  const closeGoBack = () => {
    if (goingBack) return;
    setGoBackOpen(false);
    onClearGoBack();
    focusAfterPaint(() => document.getElementById(NOW_TITLE_ID));
  };
  const confirmGoBack = async () => {
    if (release === null) return;
    if (reason.trim() === "") {
      setReasonMissing(true);
      focusAfterPaint(fieldInOpenDialog(reasonId));
      return;
    }
    const outcome = await onGoBack(release.id, reason.trim());
    if (outcome !== "idle") return;
    setGoBackOpen(false);
    setReason("");
    focusAfterPaint(() =>
      document.querySelector(MOUNTED_DIALOG) !== null
        ? null
        : document.getElementById(NOW_TITLE_ID)
    );
  };
  const goBackNotice: MessageKey | null = goBackPhase === "notCurrent"
    ? "tasks.delivery.release.dialog.notCurrent"
    : goBackPhase === "outcomeUnknown"
    ? "tasks.delivery.release.dialog.unknown"
    : goBackPhase === "forbidden"
    ? "tasks.delivery.release.dialog.forbidden"
    : goBackPhase === "noAnswer"
    ? "tasks.delivery.release.dialog.noAnswer"
    : goBackPhase === "error"
    ? "tasks.delivery.release.dialog.error"
    : null;
  const goBackDisabled = offline || goingBack;
  const goBackButton = (emphasis: DeliveryEmphasis, wide: boolean) => (
    <DeliveryButton
      disabled={goBackDisabled}
      emphasis={emphasis}
      key="goBack"
      onClick={openGoBack}
      wide={wide}
    >
      {t("tasks.delivery.release.goBack.button")}
    </DeliveryButton>
  );

  const mergeDisabled = offline || mergeWorking;
  const mergeButton = (emphasis: DeliveryEmphasis, again = false) =>
    !mayDo(trace, "merge", true) ? null : (
      <DeliveryButton
        disabled={mergeDisabled}
        emphasis={emphasis}
        key="merge"
        onClick={openMerge}
        wide={phone}
      >
        {t(
          again
            ? "tasks.delivery.merge.again.button"
            : "tasks.delivery.merge.button",
        )}
      </DeliveryButton>
    );
  const checkAgainButton = !mayDo(trace, "reconcile_merge", true)
    ? null
    : (
      <DeliveryButton
        busy={mergeWorking}
        disabled={mergeDisabled}
        emphasis="default"
        key="checkAgain"
        onClick={() => void checkAgain()}
        wide={phone}
      >
        {t("tasks.delivery.merge.checkAgain.button")}
      </DeliveryButton>
    );
  const openOnGitHub = merge === null ? null : (
    <DeliveryLink
      href={merge.url}
      key="openOnGitHub"
      rel="noreferrer"
      target="_blank"
      wide={phone}
    >
      {t("tasks.delivery.afterApproval.openOnGitHub")}
      <span aria-hidden="true">↗</span>
    </DeliveryLink>
  );
  const canDecide = copyAction === "decide" && decisionPhase !== "forbidden";
  const answerDisabled = offline || deciding;
  const approveButton = (
    <DeliveryButton
      disabled={answerDisabled}
      emphasis="default"
      key="approve"
      onClick={() => openDialog("approve")}
      tall
      wide={phone}
    >
      {t("tasks.delivery.approval.approve")}
    </DeliveryButton>
  );
  const changesButton = (
    <DeliveryButton
      disabled={answerDisabled}
      key="changes"
      onClick={() => openDialog("changes")}
      tall
      wide={phone}
    >
      {t("tasks.delivery.approval.requestChanges")}
    </DeliveryButton>
  );
  const rejectButton = (
    <DeliveryButton
      disabled={answerDisabled}
      emphasis="destructive"
      key="reject"
      onClick={() => openDialog("reject")}
      tall
      wide={phone}
    >
      {t("tasks.delivery.approval.reject")}
    </DeliveryButton>
  );
  const retryButton = (
    <DeliveryButton key="retry" onClick={onRetryApprovals} wide={phone}>
      {t("core.actions.retry")}
    </DeliveryButton>
  );
  const tells = copyAction === "tell" || copyAction === "tellAndAllowHosts";
  const otherButton = tells || copyAction === "rules"
    ? (
      <DeliveryButton
        key="tell"
        disabled={offline && tells}
        emphasis={tells ? "default" : "ghost"}
        onClick={tells ? onTellBakery : onOpenRules}
        wide={phone}
      >
        {t(
          tells ? "tasks.delivery.now.tell" : "tasks.delivery.now.openRules",
        )}
      </DeliveryButton>
    )
    : null;
  const moreTriesButton = (
    <DeliveryButton
      disabled={offline}
      emphasis="default"
      key="moreTries"
      wide={phone}
      onClick={() => {
        onClearMoreTries();
        onTriesOffer(
          triesSpent === null ? null : {
            count: triesSpent,
            max: triesRoom,
            allowed: model.now.kind === "limit" ? model.now.allowed : null,
          },
        );
      }}
    >
      {t("tasks.delivery.moreTries.button")}
    </DeliveryButton>
  );
  const tellOutlineButton = (
    <DeliveryButton
      disabled={offline}
      key="tell"
      onClick={onTellBakery}
      wide={phone}
    >
      {t("tasks.delivery.now.tell")}
    </DeliveryButton>
  );
  const retriesSignIn = signInRetry !== null && copyAction === "tell" &&
    model.now.kind === "stopped" && model.now.signInExpired === true;
  const signInRetryButton = signInRetry === null ? null : (
    <DeliveryButton
      busy={signInRetry.busy}
      data-sign-in-retry=""
      disabled={offline || signInRetry.busy}
      emphasis="default"
      key="signInRetry"
      onClick={signInRetry.onRetry}
      wide={phone}
    >
      {t(signInRetry.busy ? "tasks.run.retry.busy" : "tasks.run.retry.action")}
    </DeliveryButton>
  );
  const chooseNextLink = (
    <DeliveryRouterLink
      key="chooseNext"
      search={{ repository: model.repositoryId ?? undefined }}
      to="/tasks/issues"
      wide={phone}
      {...IN_NEW_TAB}
      rel="noopener noreferrer"
    >
      {t("tasks.delivery.chooseNext.button")}
      <ExternalLinkIcon aria-hidden="true" />
      <OpensInNewTab />
    </DeliveryRouterLink>
  );
  const stopped = model.now.kind === "stopped" ? model.now : undefined;
  const dispute = stopped?.dispute;
  const documentLinks = [
    {
      key: "verdict",
      artifactId: stopped?.verdictArtifactId,
      label: "tasks.delivery.now.stopped.dispute.openReview",
    } as const,
    {
      key: "review",
      artifactId: dispute?.reviewArtifactId,
      label: "tasks.delivery.now.stopped.dispute.openReview",
    } as const,
    {
      key: "fixReport",
      artifactId: dispute?.fixReportArtifactId,
      label: "tasks.delivery.now.stopped.dispute.openFixReport",
    } as const,
  ].flatMap(({ key, artifactId, label }) =>
    artifactId
      ? [
        <PanelArtifactLink key={key} taskId={taskId} artifactId={artifactId}>
          {t(label)}
        </PanelArtifactLink>,
      ]
      : []
  );
  const stillBlocked = blockedCopy?.stillBlocked ?? [];
  const allowHostsLink = checkHosts.repositoryId === null
    ? null
    : (
      <DeliveryRouterLink
        key="allowHosts"
        params={{ repositoryId: checkHosts.repositoryId }}
        search={{
          check: undefined,
          settings: undefined,
          hosts: "allow",
          ...(stillBlocked.length === 0
            ? {}
            : { host: stillBlocked.join(",") }),
        }}
        to="/projects/repositories/$repositoryId"
        emphasis={copyAction === "tellAndAllowHosts" ? "outline" : "default"}
        wide={phone}
        {...IN_NEW_TAB}
        rel="noopener noreferrer"
      >
        {t(
          (stillBlocked.length === 0
            ? "tasks.checks.blockedHost.open"
            : stillBlocked.length === 1
            ? "tasks.checks.blockedHost.allow.one"
            : "tasks.checks.blockedHost.allow.many") as never,
          { host: stillBlocked[0] ?? "" },
        )}
        <ExternalLinkIcon aria-hidden="true" />
        <OpensInNewTab />
      </DeliveryRouterLink>
    );
  const finishedStart = copyAction === "finished" &&
      finished?.onStartRun != null
    ? (
      <DeliveryButton
        data-start="finished"
        emphasis="default"
        key="finishedStart"
        onClick={finished.onStartRun}
        wide={phone}
      >
        {finished.workflow === null || finished.delivers
          ? t("tasks.run.startNew")
          : t("tasks.delivery.now.ended.startWith", {
            workflow: finished.workflow,
          })}
      </DeliveryButton>
    )
    : null;
  const finishedChanges = copyAction === "finished" &&
      finished?.onOpenChanges != null
    ? (
      <DeliveryButton
        key="finishedChanges"
        onClick={finished.onOpenChanges}
        wide={phone}
      >
        {t("tasks.delivery.now.ended.openChanges")}
      </DeliveryButton>
    )
    : null;
  const phoneActions = !phone
    ? null
    : retriesSignIn
    ? [tellOutlineButton, signInRetryButton]
    : copyAction === "finished"
    ? [finishedChanges, finishedStart]
    : copyAction === "allowHosts"
    ? [allowHostsLink]
    : copyAction === "tellAndAllowHosts"
    ? [allowHostsLink, otherButton]
    : copyAction === "goBack"
    ? [goBackButton("default", true)]
    : copyAction === "chooseNext"
    ? [chooseNextLink]
    : copyAction === "tellAndMoreTries"
    ? [tellOutlineButton, moreTriesButton]
    : copyAction === "moreTries"
    ? [moreTriesButton]
    : copyAction === "readDocuments"
    ? documentLinks.length === 0 ? null : documentLinks
    : copyAction === "merge"
    ? [mergeButton("default")]
    : copyAction === "mergeAgain"
    ? [mergeButton("default", true)]
    : copyAction === "openOnGitHub"
    ? [openOnGitHub]
    : copyAction === "checkAgain"
    ? [checkAgainButton]
    : copyAction === "refused"
    ? [
      openOnGitHub,
      merge?.startable === true ? mergeButton("outline") : null,
    ]
    : canDecide
    ? [rejectButton, changesButton, approveButton]
    : copyAction === "retryApprovals"
    ? [retryButton]
    : null;
  const action = phone
    ? (phoneActions === null ? otherButton : <>{phoneActions}</>)
    : retriesSignIn
    ? <>{signInRetryButton}{tellOutlineButton}</>
    : copyAction === "finished"
    ? <>{finishedStart}{finishedChanges}</>
    : copyAction === "allowHosts"
    ? allowHostsLink
    : copyAction === "tellAndAllowHosts"
    ? <>{allowHostsLink}{otherButton}</>
    : copyAction === "goBack"
    ? goBackButton("default", false)
    : copyAction === "chooseNext"
    ? chooseNextLink
    : copyAction === "tellAndMoreTries"
    ? <>{tellOutlineButton}{moreTriesButton}</>
    : copyAction === "moreTries"
    ? moreTriesButton
    : copyAction === "readDocuments"
    ? documentLinks.length === 0 ? null : <>{documentLinks}</>
    : copyAction === "merge"
    ? mergeButton("default")
    : copyAction === "mergeAgain"
    ? mergeButton("default", true)
    : copyAction === "openOnGitHub"
    ? openOnGitHub
    : copyAction === "checkAgain"
    ? checkAgainButton
    : copyAction === "refused"
    ? (
      <>
        {openOnGitHub}
        {merge?.startable === true ? mergeButton("outline") : null}
      </>
    )
    : copyAction === "decide"
    ? canDecide ? <>{approveButton}{changesButton}{rejectButton}</> : null
    : copyAction === "retryApprovals"
    ? retryButton
    : otherButton;

  const refusal = decisionPhase in NOTICE_COPY
    ? NOTICE_COPY[decisionPhase as keyof typeof NOTICE_COPY]
    : null;
  const inDialog = refusal !== null &&
    (decisionPhase === "error" || decisionPhase === "unknown" ||
      decisionPhase === "forbidden");
  const noticeProps = {
    icon: decisionPhase === "error" ? undefined : ("info" as const),
    tone: decisionPhase === "error" ? ("error" as const) : ("neutral" as const),
  };
  const dialogNotice = inDialog
    ? (
      <DeliveryNotice
        data-testid="delivery-approval-dialog-notice"
        role="alert"
        {...noticeProps}
      >
        {decisionPhase === "unknown"
          ? t("tasks.delivery.approval.unknownInDialog")
          : t(refusal)}
      </DeliveryNotice>
    )
    : null;
  const confirmDisabled = deciding || offline || decisionPhase === "forbidden";
  // Once the re-read lands on Unknown the card says exactly that, so the
  // notice would only repeat it; on Ready, Refused or Merged it still says
  // why the page changed.
  // A stopped merge that GitHub did not merge says so by itself, after a
  // reload too, until a newer merge replaces it.
  const settledNotMerged = mergePhase === "idle" &&
    merge?.afterNotMerged === true;
  const mergeNotice: MessageKey | null =
    Object.hasOwn(MERGE_NOTICE_KEYS, mergePhase) &&
      !(mergePhase === "noAnswer" && merge?.state === "unknown")
      ? MERGE_NOTICE_KEYS[mergePhase as keyof typeof MERGE_NOTICE_KEYS]
      : settledNotMerged
      ? MERGE_NOTICE_KEYS.notMerged
      : null;
  const mergeNoticeIsError = mergePhase === "error" ||
    mergePhase === "unreachable" || MERGE_REFUSAL_ABOVE.has(mergePhase);
  const mergeNoticeProps = {
    icon: mergeNoticeIsError ? undefined : ("info" as const),
    tone: mergeNoticeIsError ? ("error" as const) : ("neutral" as const),
  };
  // The sentences that name the branch or the commit take them from the
  // request, else from the pull request as it now is.
  const noticeArgs = {
    branch: mergeTarget?.branch ?? merge?.targetBranch ?? "",
    head: mergeTarget?.head ??
      (merge === null ? "" : shortCommit(merge.headSha)),
  };
  // A lost answer that left no record at all: the card is back to Ready, so the
  // notice goes above it, where it is read first, and says there is no attempt
  // to look for. Elsewhere it keeps its place under the card.
  const noRecord = mergePhase === "noAnswer" &&
    (merge?.state === "ready" || merge?.state === "noPermission");
  // A refusal that started nothing is told before the card it leaves unchanged.
  const noticeAbove = noRecord || MERGE_REFUSAL_ABOVE.has(mergePhase);
  const mergeNoticeElement = mergeNotice !== null && !mergeOpen
    ? (
      <DeliveryRow>
        <DeliveryNotice
          data-testid="delivery-merge-notice"
          id={MERGE_NOTICE_ID}
          role="status"
          tabIndex={-1}
          {...mergeNoticeProps}
        >
          <ReferenceText
            known={known}
            text={t(
              noRecord ? "tasks.delivery.merge.notice.noRecord" : mergeNotice,
              noticeArgs,
            )}
          />
        </DeliveryNotice>
      </DeliveryRow>
    )
    : null;
  const working = model.now.kind === "checking" ||
    model.now.kind === "fixing" || model.now.kind === "mergeWorking";
  return (
    <>
      <DeliveryRows>
        {noticeAbove && mergeNoticeElement}
        {copy === null || !model.visible ? null : (
          <DeliveryNow
            actions={action}
            approvalId={model.approval?.id}
            body={copy.body === ""
              ? null
              : blockedCopy === null
              ? <ReferenceText known={known} text={copy.body} />
              : copy.body}
            busy={working}
            extra={retriesSignIn && signInRetry?.refused === true
              ? (
                <p className="text-sm text-destructive" role="alert">
                  {t("tasks.run.retry.refused")}
                </p>
              )
              : blockedOutput.length === 0
              ? null
              : (
                <Collapsible>
                  <CollapsibleTrigger className="text-sm font-medium text-link underline-offset-4 hover:underline pointer-coarse:min-h-11">
                    {t("tasks.checks.blockedHost.output" as never)}
                  </CollapsibleTrigger>
                  <CollapsibleContent className="flex flex-col gap-1 pt-2">
                    {blockedOutput.map((output) => (
                      <PanelLink
                        item={{ kind: "file", id: output.versionId }}
                        className="inline-flex items-center gap-1 text-sm text-link underline-offset-4 hover:underline"
                        key={output.versionId}
                        href={`/files/versions/${output.versionId}`}
                        fallback="new-tab"
                      >
                        {output.name}
                      </PanelLink>
                    ))}
                  </CollapsibleContent>
                </Collapsible>
              )}
            note={offline
              ? `${t("tasks.delivery.offline")}${
                lastUpdated === null
                  ? ""
                  : ` ${t("tasks.delivery.lastUpdated", { time: lastUpdated })}`
              }`
              : null}
            phone={phone}
            title={blockedCopy === null
              ? <ReferenceText known={known} text={copy.title} />
              : copy.title}
            titleId={NOW_TITLE_ID}
            tone={nowTone(model.now)}
          />
        )}
        {refusal !== null && dialog === null && (
          <DeliveryRow>
            <DeliveryNotice
              data-testid="delivery-approval-notice"
              id={NOTICE_ID}
              role="status"
              tabIndex={-1}
              {...noticeProps}
            >
              {t(refusal)}
            </DeliveryNotice>
          </DeliveryRow>
        )}
        {!noticeAbove && mergeNoticeElement}
        {nothingDelivered ? null : (
          <DeliveryBody
            goBackButton={release?.status === "healthy" &&
                release.goBack === "offer"
              ? goBackButton("outline", false)
              : null}
            model={model}
            onOpenRules={onOpenRules}
            trace={trace}
          />
        )}
      </DeliveryRows>
      <DeliveryDialog
        alert
        footer={
          <>
            <DeliveryActionButton
              disabled={deciding}
              onClick={closeDialog}
              variant="outline"
            >
              {t("core.actions.cancel")}
            </DeliveryActionButton>
            <DeliveryActionButton
              disabled={confirmDisabled}
              loading={deciding && dialog === "approve"}
              onClick={() => void send("approve", "")}
            >
              {t("tasks.delivery.approval.approveDialog.confirm")}
            </DeliveryActionButton>
          </>
        }
        onOpenChange={(open) => !open && closeDialog()}
        open={dialog === "approve"}
        title={t("tasks.delivery.approval.approveDialog.title")}
      >
        <p className="text-sm">
          <ReferenceText
            known={known}
            text={t("tasks.delivery.approval.approveDialog.body", { head })}
          />
        </p>
        {dialog === "approve" && dialogNotice}
      </DeliveryDialog>
      <DeliveryDialog
        alert
        footer={
          <>
            <DeliveryActionButton
              disabled={mergeWorking}
              onClick={() => !mergeWorking && setMergeOpen(false)}
              variant="outline"
            >
              {t("core.actions.cancel")}
            </DeliveryActionButton>
            <DeliveryActionButton
              disabled={mergeDisabled || mergePhase === "forbidden"}
              loading={mergeWorking}
              onClick={() => void confirmMerge()}
            >
              {t("tasks.delivery.merge.confirm.confirm")}
            </DeliveryActionButton>
          </>
        }
        onOpenChange={(open) => !open && !mergeWorking && setMergeOpen(false)}
        open={mergeOpen && merge !== null}
        title={t("tasks.delivery.merge.confirm.title", {
          number: merge?.providerNumber ?? 0,
        })}
      >
        <div className="flex flex-col gap-2 text-sm">
          <p>
            <ReferenceText
              known={known}
              text={t("tasks.delivery.merge.confirm.body", {
                head: merge === null ? "" : shortCommit(merge.headSha),
                method: t(
                  `tasks.delivery.merge.method.${
                    merge?.method ?? "squash"
                  }` as MessageKey,
                ),
              })}
            />
          </p>
          <p>{t("tasks.delivery.merge.confirm.changed")}</p>
          <p>{t("tasks.delivery.merge.confirm.final")}</p>
        </div>
      </DeliveryDialog>
      <DeliveryDialog
        footer={
          <>
            <DeliveryActionButton
              disabled={deciding}
              onClick={closeDialog}
              variant="outline"
            >
              {t("core.actions.cancel")}
            </DeliveryActionButton>
            <DeliveryActionButton
              disabled={confirmDisabled || note === "" || tooLong}
              loading={deciding && dialog === "changes"}
              onClick={() => void send("request_changes", note)}
            >
              {t("tasks.delivery.approval.changesDialog.send")}
            </DeliveryActionButton>
          </>
        }
        onOpenChange={(open) => !open && closeDialog()}
        open={dialog === "changes"}
        title={t("tasks.delivery.approval.changesDialog.title")}
      >
        <p className="text-sm text-muted-foreground">
          {t("tasks.delivery.approval.changesDialog.intro")}
        </p>
        <FormField
          error={changesError}
          hint={changesHint}
          htmlFor={changesFieldId}
          label={t("tasks.delivery.approval.changesDialog.label")}
        >
          <Textarea
            aria-describedby={fieldDescription(
              changesFieldId,
              changesError,
              changesHint,
            )}
            aria-invalid={tooLong || undefined}
            aria-required="true"
            id={changesFieldId}
            name="comment"
            onChange={(event) => setComment(event.currentTarget.value)}
            readOnly={deciding}
            required
            rows={4}
            value={comment}
          />
        </FormField>
        {dialog === "changes" && dialogNotice}
      </DeliveryDialog>
      <DeliveryDialog
        alert
        footer={
          <>
            <DeliveryActionButton
              disabled={deciding}
              onClick={closeDialog}
              variant="outline"
            >
              {t("core.actions.cancel")}
            </DeliveryActionButton>
            <DeliveryActionButton
              disabled={confirmDisabled}
              loading={deciding && dialog === "reject"}
              onClick={() => void send("reject", "")}
              variant="destructive"
            >
              {t("tasks.delivery.approval.rejectDialog.confirm")}
            </DeliveryActionButton>
          </>
        }
        onOpenChange={(open) => !open && closeDialog()}
        open={dialog === "reject"}
        title={t("tasks.delivery.approval.rejectDialog.title")}
      >
        <p className="text-sm">
          {t("tasks.delivery.approval.rejectDialog.body")}
        </p>
        {dialog === "reject" && dialogNotice}
      </DeliveryDialog>
      {triesOffer !== null && (
        <MoreTriesDialog
          count={triesOffer.count}
          max={triesOffer.max}
          offline={offline}
          onClose={() => {
            onTriesOffer(null);
            onClearMoreTries();
            focusAfterPaint(() => document.getElementById(NOW_TITLE_ID));
          }}
          onGive={onGiveMoreTries}
          open
          phase={moreTriesPhase}
        />
      )}
      {goBackOpen && release !== null && (
        <DeliveryDialog
          alert
          footer={
            <>
              <DeliveryActionButton
                disabled={goingBack}
                onClick={closeGoBack}
                variant="outline"
              >
                {t("tasks.delivery.release.dialog.keep")}
              </DeliveryActionButton>
              <DeliveryActionButton
                disabled={goBackDisabled}
                loading={goingBack}
                onClick={() => void confirmGoBack()}
                variant="destructive"
              >
                {t("tasks.delivery.release.dialog.confirm")}
              </DeliveryActionButton>
            </>
          }
          onOpenChange={(open) => !open && closeGoBack()}
          open
          title={
            <ReferenceText
              known={known}
              text={t("tasks.delivery.release.dialog.title", {
                environment: environmentWord(t, release.environment),
                commit: release.previousCommitSha === null
                  ? t("tasks.delivery.release.previousFallback")
                  : shortCommit(release.previousCommitSha),
              })}
            />
          }
        >
          <p className="text-sm">
            <ReferenceText
              known={known}
              text={release === null ? "" : t(
                "tasks.delivery.release.dialog.body",
                {
                  environment: environmentWord(
                    t,
                    release.environment,
                    true,
                  ),
                  commit: release.previousCommitSha === null
                    ? ""
                    : shortCommit(release.previousCommitSha),
                },
              )}
            />
          </p>
          <FormField
            error={reasonError}
            hint={reasonHint}
            htmlFor={reasonId}
            label={t("tasks.delivery.release.dialog.reason.label")}
            required
          >
            <Textarea
              aria-describedby={fieldDescription(
                reasonId,
                reasonError,
                reasonHint,
              )}
              aria-invalid={reasonMissing || undefined}
              aria-required="true"
              id={reasonId}
              name="reason"
              onChange={(event) => {
                setReason(event.currentTarget.value);
                setReasonMissing(false);
              }}
              readOnly={goingBack}
              required
              rows={3}
              value={reason}
            />
          </FormField>
          {goBackNotice === null ? null : (
            <DeliveryNotice
              data-testid="delivery-go-back-notice"
              role="alert"
              tone="error"
            >
              {t(goBackNotice)}
            </DeliveryNotice>
          )}
        </DeliveryDialog>
      )}
    </>
  );
}
