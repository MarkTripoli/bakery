import { useEffect, useId, useState } from "react";
import { LoaderCircleIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { FormField } from "@/components/form-field";
import { Notice } from "../task-conversation/Notice.tsx";
import { formatDate, stepName } from "@bakery/i18n";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { useQuery } from "@tanstack/react-query";
import {
  TARGET_DELETED_REASON,
  TARGET_HIDDEN_REASON,
} from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { taskTargetQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { stepPhrase } from "../task-timeline.ts";
import { RunArtifactsLink } from "../RunArtifactsLink.tsx";
import { useApprovalDecision } from "../task-delivery/use-approval-decision.ts";
import { approvalCopy, approvalSubject } from "./approval-copy.ts";
import {
  type Decision,
  decisionOf,
  handoverChoices,
  type HandoverProblem,
  handoverProblems,
  refusalOf,
  visitStepId,
} from "./model.ts";
import { SeatHandover } from "./SeatHandover.tsx";
import { useStepApproval } from "./use-step-approval.ts";
import { MediaCutPlayer } from "../task-media/MediaCutPlayer.tsx";
import {
  lastRecutRound,
  markPaneOpen,
  markRecutSlow,
  RECUT_POLL_LIMIT_MS,
  recuttingCut,
} from "../task-media/recut-limit.ts";
import { mediaUnreadable, useRunCut } from "../task-media/use-run-media.ts";
import { VideoScenes } from "../task-media/RunMediaPanel.tsx";
import { VideoSpend } from "../task-media/VideoSpend.tsx";
import { useTargetChoice } from "../task-targets/use-target-choice.ts";

type Asking = "request_changes" | "reject" | null;

export function StepApprovalPane(
  {
    taskId,
    runId,
    content = false,
    description = null,
    initialAsk = null,
    online,
    onClose,
    onDecided,
  }: {
    content?: boolean;
    description?: string | null;
    initialAsk?: Asking;
    taskId: string;
    runId: string;
    online: boolean;
    onClose: () => void;
    onDecided: (decision: Decision, announcement: string | null) => void;
  },
) {
  const { translate: t, locale, timeZone } = useI18n();
  const id = useId();
  const read = useStepApproval(taskId, runId);
  const { choice: targeted } = useTargetChoice(taskId, true);
  const { phase, decide, refusal } = useApprovalDecision(
    read.approval,
    read.refresh,
  );
  const [asking, setAsking] = useState<Asking>(initialAsk);
  const [note, setNote] = useState("");
  const [empty, setEmpty] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const [summary, setSummary] = useState("");
  const [problems, setProblems] = useState<readonly HandoverProblem[]>([]);
  const approval = read.approval ?? read.latest;
  const route = read.approval?.route ?? null;
  const open = read.approval !== null;
  const cut = useRunCut(content ? runId : null);
  const media = cut.media;
  const videoRead = media.data;
  const video = videoRead !== undefined || mediaUnreadable(media);
  const cutNotLoaded = cut.load === "loading" || cut.load === "failed";
  const [unplayable, setUnplayable] = useState<string | null>(null);
  const [approveBlocked, setApproveBlocked] = useState(false);
  const shownCut = videoRead?.cuts[0];
  const staleCut = open && shownCut !== undefined && shownCut.decision !== null;
  const recutting = open
    ? staleCut ? shownCut.number + 1 : null
    : recuttingCut(videoRead);
  const cutUnplayable = shownCut !== undefined &&
    unplayable === shownCut.artifactVersionId;
  const refetchMedia = media.refetch;
  const [pollRound, setPollRound] = useState(0);
  const [pollGaveUp, setPollGaveUp] = useState(false);
  useEffect(() => {
    markPaneOpen(runId, true);
    return () => markPaneOpen(runId, false);
  }, [runId]);
  useEffect(() => {
    markRecutSlow(runId, staleCut && pollGaveUp ? recutting : null);
  }, [runId, staleCut, pollGaveUp, recutting]);
  useEffect(() => {
    setPollGaveUp(false);
    if (!staleCut) return;
    void refetchMedia();
    const timer = setInterval(() => void refetchMedia(), 1000);
    const limit = setTimeout(() => {
      clearInterval(timer);
      setPollGaveUp(true);
    }, RECUT_POLL_LIMIT_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(limit);
    };
  }, [staleCut, refetchMedia, pollRound]);
  const lastRound = videoRead !== undefined && lastRecutRound(videoRead);
  const copy = approvalCopy(
    t,
    approvalSubject(content, video),
    read.step ? stepPhrase(t, read.step) : stepName(null),
    read.step?.stepKey ?? null,
    lastRound,
  );
  const title = route === null
    ? copy.title
    : t("tasks.seatHandover.title", { seat: route.seatTitle });
  const locked = phase === "deciding" || phase === "unknown";
  const mine = read.approval?.mayDecide === true;
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const handoverHidden = route !== null && route.fromSeatTitle !== null &&
    route.fromSummary === null && route.fromStepKey === null;
  const hiddenTarget = useQuery({
    ...taskTargetQueryOptions(api, scope, taskId),
    enabled: handoverHidden && scope.organizationId !== null,
  });
  const targetDeleted = !handoverHidden || hiddenTarget.isPending
    ? undefined
    : hiddenTarget.data?.fileState === "removed";
  const refusedForTarget = handoverHidden &&
    (hiddenTarget.isPending || hiddenTarget.data?.fileState === "hidden" ||
      hiddenTarget.data?.fileState === "removed");
  const unavailable = locked || !online || refusedForTarget;
  const timeOf = (iso: string) =>
    formatDate(new Date(iso), locale, { timeZone, timeStyle: "short" });
  const dateOf = (iso: string) =>
    formatDate(new Date(iso), locale, { timeZone, dateStyle: "medium" });
  const send = async (choice: Decision, comment: string) => {
    const result = await decide(choice, comment);
    if (result !== "idle") return;
    onDecided(
      choice,
      choice === "request_changes" && copy.redo !== undefined
        ? t("tasks.stepApproval.announce.redo", { step: copy.redo })
        : choice !== "request_changes" || shownCut === undefined
        ? null
        : lastRound
        ? t("tasks.video.recutStopped")
        : t("tasks.video.recutAnnounce", { next: shownCut.number + 1 }),
    );
  };
  const handOver = async () => {
    if (route === null) return;
    const found = handoverProblems(route, target, summary);
    setProblems(found);
    if (found.length > 0 || target === null) return;
    const result = await decide("approve", "", {
      to: target,
      summary: summary.trim(),
    });
    if (result !== "idle") return;
    const chosen = handoverChoices(route).find((choice) =>
      choice.name === target
    );
    onDecided(
      "approve",
      chosen === undefined || chosen.exit
        ? t("tasks.seatHandover.announceEnded")
        : t("tasks.seatHandover.announceHandedOver", { target: chosen.title }),
    );
  };
  const endsRun = route !== null &&
    handoverChoices(route).some((choice) =>
      choice.name === target && choice.exit
    );
  const confirmAsk = async () => {
    if (asking === null) return;
    const text = note.trim();
    if (asking === "request_changes" && text === "") {
      setEmpty(true);
      return;
    }
    const choice = asking;
    setAsking(null);
    setNote("");
    setEmpty(false);
    await send(choice, text);
  };
  const cancelAsk = () => {
    setAsking(null);
    setNote("");
    setEmpty(false);
  };
  const earlier = read.latest !== null && read.approval === null
    ? decisionOf(read.latest)
    : null;
  const refusalText = () => {
    const kind = refusalOf(refusal ?? { status: null, reason: null });
    if (kind !== "decided") return t(`tasks.stepApproval.refusal.${kind}`);
    const decision = decisionOf(read.latest);
    if (decision === null) return t("tasks.stepApproval.refusal.failed");
    const name = read.nameOf(read.latest?.decidedBy ?? null);
    if (name === null || read.latest?.decidedAt == null) {
      return t("tasks.stepApproval.refusal.decidedWord", {
        decision: t(`tasks.stepApproval.word.${decision}`),
      });
    }
    const key = decision === "approve"
      ? "alreadyApprove"
      : decision === "reject"
      ? "alreadyReject"
      : "alreadyRequestChanges";
    return t(`tasks.stepApproval.refusal.${key}`, {
      name,
      time: timeOf(read.latest.decidedAt),
    });
  };
  const notice = phase === "deciding"
    ? { tone: "information" as const, text: t("tasks.stepApproval.deciding") }
    : phase === "unknown"
    ? {
      tone: "warning" as const,
      text: t("tasks.stepApproval.refusal.unknown"),
    }
    : phase === "forbidden"
    ? {
      tone: "error" as const,
      text: t(
        refusal?.reason === TARGET_HIDDEN_REASON
          ? "tasks.stepApproval.refusal.targetHidden"
          : refusal?.reason === TARGET_DELETED_REASON
          ? "tasks.stepApproval.refusal.targetDeleted"
          : "tasks.stepApproval.refusal.forbidden",
      ),
    }
    : phase === "conflict" || phase === "error"
    ? { tone: "error" as const, text: refusalText() }
    : recutting !== null
    ? null
    : earlier !== null
    ? { tone: "information" as const, text: refusalText() }
    : !mine && open
    ? {
      tone: "information" as const,
      text: t("tasks.stepApproval.refusal.outside"),
    }
    : null;
  const body = (
    <section
      data-ui-region="step-approval"
      data-approval-id={approval?.id}
      aria-label={title}
      role="region"
      className="flex min-w-0 flex-col gap-3"
    >
      {approval && (
        <p className="text-xs text-foreground/70">
          {t("tasks.stepApproval.asked", {
            time: timeOf(approval.createdAt),
            date: approval.expiresAt === null ? "" : dateOf(approval.expiresAt),
          })}
        </p>
      )}
      {approval && route !== null && mine
        ? (
          <SeatHandover
            id={id}
            route={route}
            targetDeleted={targetDeleted}
            firstVisitText={description?.trim() ?? ""}
            instructions={approval.prompt}
            documentHref={(document) =>
              `/tasks/${taskId}/artifacts/${document.artifactId}?version=${document.versionId}`}
            previousHref={(() => {
              const stepId = visitStepId(read.steps, route.fromStepKey);
              return stepId === null
                ? null
                : `/tasks/${taskId}?at=step:${stepId}`;
            })()}
            target={target}
            summary={summary}
            problems={problems}
            disabled={unavailable}
            t={t}
            onTarget={(name) => {
              setTarget(name);
              setProblems((current) =>
                current.filter((item) => item !== "target")
              );
            }}
            onSummary={(text) => {
              setSummary(text);
              setProblems((current) =>
                current.filter((item) => item !== "summary")
              );
            }}
          />
        )
        : null}
      {approval && (route === null || !mine) && recutting === null && (
        <p className="text-sm whitespace-pre-line text-foreground">
          {approval.prompt}
        </p>
      )}
      {recutting === null
        ? null
        : staleCut && pollGaveUp
        ? (
          <div className="flex flex-col gap-2">
            <div data-recut-slow={recutting}>
              <Notice tone="warning">
                {t("tasks.video.recutSlow", { number: recutting })}
              </Notice>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                className="pointer-coarse:h-11"
                onClick={() => setPollRound((round) => round + 1)}
              >
                {t("tasks.video.checkAgain")}
              </Button>
            </div>
          </div>
        )
        : (
          <div data-recutting={recutting}>
            <Notice tone="information">
              {t("tasks.video.recutting", { next: recutting })}
            </Notice>
          </div>
        )}
      {content
        ? (
          <MediaCutPlayer
            runId={runId}
            nameOf={read.nameOf}
            onPlayFailed={setUnplayable}
          />
        )
        : null}
      {content && videoRead !== undefined && videoRead.scenes.length > 0
        ? shownCut === undefined
          ? <VideoScenes video={videoRead} />
          : (
            <details className="group flex flex-col gap-2">
              <summary className="cursor-pointer rounded-sm text-sm font-medium text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:py-3">
                {t("tasks.video.scenesCaption")}
              </summary>
              <VideoScenes video={videoRead} />
            </details>
          )
        : null}
      <RunArtifactsLink
        label={t("tasks.stepApproval.seeWrote")}
      />
      {open && targeted.kind === "movedBeforeApproval" && (
        <Notice tone="warning">
          <span className="flex flex-col gap-2">
            <span>
              {targeted.base === null
                ? t("tasks.target.movedUnlisted", {
                  name: targeted.name,
                  current: targeted.current,
                })
                : t("tasks.target.moved", {
                  name: targeted.name,
                  base: targeted.base,
                  current: targeted.current,
                })}
            </span>
            <span>{t("tasks.target.chooseAfter")}</span>
          </span>
        </Notice>
      )}
      <div aria-atomic="true" aria-live="polite" role="status">
        {notice && (
          <Notice role="none" tone={notice.tone}>
            {notice.text}
          </Notice>
        )}
      </div>
    </section>
  );
  const approve = () => {
    if (cutUnplayable || (content && cutNotLoaded)) {
      setApproveBlocked(true);
      return;
    }
    void send("approve", "");
  };
  const footerButtons = !open || !mine || recutting !== null
    ? null
    : phase === "unknown"
    ? (
      <Button
        className="pointer-coarse:h-11"
        disabled={!online || refusedForTarget}
        onClick={() => route === null ? approve() : void handOver()}
      >
        {t("tasks.stepApproval.retry")}
      </Button>
    )
    : (
      <>
        <Button
          className="pointer-coarse:h-11"
          disabled={unavailable}
          aria-busy={phase === "deciding" || undefined}
          onClick={route === null ? approve : () => void handOver()}
        >
          {phase === "deciding"
            ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
            : null}
          {route === null
            ? t("tasks.stepApproval.approve")
            : endsRun
            ? t("tasks.seatHandover.endRunButton")
            : t("tasks.seatHandover.handOver")}
        </Button>
        <Button
          variant="outline"
          className="pointer-coarse:h-11"
          disabled={unavailable}
          onClick={() => setAsking("request_changes")}
        >
          {t("tasks.stepApproval.requestChanges")}
        </Button>
        <Button
          variant="destructive"
          className="pointer-coarse:h-11"
          disabled={unavailable}
          onClick={() => setAsking("reject")}
        >
          {t("tasks.stepApproval.reject")}
        </Button>
      </>
    );
  const footer = footerButtons === null
    ? null
    : (
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          {footerButtons}
        </div>
        {copy.redo !== undefined && route === null
          ? (
            <p className="text-sm text-muted-foreground" data-redo-line>
              {copy.redo}
            </p>
          )
          : null}
        {approveBlocked && cutUnplayable
          ? (
            <p className="text-sm text-destructive" role="alert">
              {t("tasks.video.approveNeedsPlayableCut")}
            </p>
          )
          : approveBlocked && content && cutNotLoaded
          ? (
            <p className="text-sm text-destructive" role="alert">
              {cut.load === "failed"
                ? t("tasks.video.approveNeedsLoadedCut")
                : t("tasks.video.loading")}
            </p>
          )
          : null}
      </div>
    );
  const asksChanges = asking === "request_changes";
  const dialog = (
    <Dialog
      open={asking !== null}
      onOpenChange={(next) => !next && cancelAsk()}
    >
      <DialogContent
        role="alertdialog"
        showCloseButton={false}
        className="flex max-h-[calc(100dvh-2rem)] flex-col"
      >
        <div
          className="-mx-1 flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-1"
          data-ask-body
        >
          <DialogHeader>
            <DialogTitle>
              {asksChanges ? copy.changesTitle : copy.rejectTitle}
            </DialogTitle>
            <DialogDescription>
              {asksChanges ? copy.changesBody : copy.rejectBody}
            </DialogDescription>
          </DialogHeader>
          <FormField
            htmlFor={`${id}-note`}
            label={asksChanges
              ? copy.changesField
              : t("tasks.stepApproval.rejectField")}
            error={asksChanges && empty ? copy.changesRequired : undefined}
          >
            <Textarea
              id={`${id}-note`}
              name="note"
              rows={3}
              value={note}
              aria-invalid={asksChanges && empty ? true : undefined}
              aria-describedby={asksChanges && empty
                ? `${id}-note-error`
                : undefined}
              onChange={(event) => {
                setNote(event.currentTarget.value);
                setEmpty(false);
              }}
            />
          </FormField>
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            className="pointer-coarse:h-11"
            onClick={cancelAsk}
          >
            {t("tasks.stepApproval.cancel")}
          </Button>
          <Button
            variant={asksChanges ? "default" : "destructive"}
            className="pointer-coarse:h-11"
            onClick={() => void confirmAsk()}
          >
            {asksChanges
              ? t("tasks.stepApproval.changesConfirm")
              : t("tasks.stepApproval.rejectConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  const closeButton = (
    <Button
      variant="ghost"
      size="icon-sm"
      className="pointer-coarse:size-11"
      aria-label={t("tasks.stepApproval.close")}
      onClick={onClose}
    >
      <XIcon aria-hidden="true" />
    </Button>
  );
  return (
    <>
      <div
        data-ui-region="step-approval-inline"
        className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4 text-card-foreground"
      >
        <div
          data-header="dismiss"
          className="flex items-center justify-between gap-2"
        >
          <h2
            id="step-approval-heading"
            tabIndex={-1}
            className="text-base font-semibold text-foreground outline-none"
          >
            {title}
          </h2>
          {content ? null : closeButton}
        </div>
        {body}
        {footer}
        {content && videoRead !== undefined
          ? <VideoSpend read={videoRead} />
          : null}
      </div>
      {dialog}
    </>
  );
}
