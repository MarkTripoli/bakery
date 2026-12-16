import { type ReactNode, useId, useState } from "react";
import { LoaderCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { Notice } from "./Notice.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { formatDate } from "@bakery/i18n";
import type { ExpiredApproval, PlanBody, PlanRefusal } from "./model.ts";

export type PlanDecision = "approve" | "request_changes" | "reject";
export type PlanPhase =
  | "idle"
  | "deciding"
  | "unknown"
  | "forbidden"
  | "conflict"
  | "error";

export type PlanRevisionPanelProps = Readonly<{
  /** The revision to present; null presents no plan. */
  revision: number | null;
  status:
    | "proposed"
    | "approved"
    | "changes_requested"
    | "rejected"
    | "superseded";
  body: PlanBody;
  /** Approval bound to this exact revision, when one is open to decide. */
  approvalOpen: boolean;
  /** Obsolete revision the person tried to decide, named in a notice. */
  obsoleteNotice: number | null;
  /** Decision this person just recorded, shown until the next read. */
  decided: PlanDecision | null;
  /** Name of a teammate who decided, or null when the reader decided. */
  decidedBy?: string | null;
  phase: PlanPhase;
  mayDecide: boolean;
  startRunAvailable: boolean;
  expired: ExpiredApproval | null;
  refusal: PlanRefusal | null;
  offline: boolean;
  /**
   * An agent turn is queued or running and may still open the approval, so
   * the "no approval is open" notice stays quiet. Decisions are never paused:
   * the server decides by approval id and version.
   */
  paused?: boolean;
  /** The approval this panel decides, so a notification can land on it. */
  approvalId?: string;
  onDecide: (decision: PlanDecision, comment: string | undefined) => void;
  onRetry: () => void;
  /** Refreshes the conversation; offered when this revision is obsolete. */
  onRefresh?: () => void;
}>;

export type PlanRevisionParts = Readonly<{
  /** Pane section with the revision, its steps and any notices. */
  body: ReactNode;
  /** Decision actions pinned to the pane footer, or null. */
  footer: ReactNode;
}>;

/**
 * Plan revision with numbered steps and the three decisions, each bound to
 * the approval id and version the container sends. An obsolete revision shows
 * no decision controls and a clear conflict state. The body belongs in the
 * inspector and the actions in its footer, so both come back separately.
 */
export function usePlanRevision(
  {
    revision,
    status,
    body,
    approvalOpen,
    obsoleteNotice,
    decided,
    decidedBy = null,
    phase,
    mayDecide,
    startRunAvailable,
    expired,
    refusal,
    offline,
    paused = false,
    approvalId,
    onDecide,
    onRetry,
    onRefresh,
  }: PlanRevisionPanelProps,
): PlanRevisionParts {
  const { translate: t, locale, timeZone } = useI18n();
  const id = useId();
  const [rejecting, setRejecting] = useState(false);
  // The change-request draft belongs to one revision: a newer revision starts
  // with no comment and the decision buttons, never the old text.
  const [draft, setDraft] = useState({ revision, asking: false, comment: "" });
  const current = draft.revision === revision
    ? draft
    : { revision, asking: false, comment: "" };
  // A recorded decision closes the change-request form: it never reopens
  // when the next open approval makes this panel decidable again.
  if (decided !== null && current.asking) {
    setDraft({ revision, asking: false, comment: "" });
  }
  const { asking, comment } = current;
  const setAsking = (next: boolean) => setDraft({ ...current, asking: next });
  const setComment = (next: string) => setDraft({ ...current, comment: next });
  const locked = phase === "deciding" || phase === "unknown";
  const obsolete = status === "superseded";
  const redecidable = expired !== null && decided === null &&
    (status === "proposed" || status === "approved");
  const needsDecision =
    (approvalOpen && status === "proposed" && decided === null) ||
    redecidable;
  const decidable = needsDecision && mayDecide;
  const refusalText = refusal === null
    ? null
    : refusal === "decided"
    ? decided === null
      ? t("tasks.conversation.plan.refusal.decidedUnknown")
      : t("tasks.conversation.plan.refusal.decided", {
        name: decidedBy ?? t("tasks.conversation.author.member"),
        outcome: t(`tasks.conversation.plan.refusal.outcome.${decided}`),
      })
    : t(`tasks.conversation.plan.refusal.${refusal}`);
  const refused = refusalText !== null;
  const notice = refused
    ? { tone: "error" as const, text: refusalText }
    : phase === "conflict"
    ? { tone: "error" as const, text: t("tasks.conversation.plan.conflict") }
    : phase === "forbidden"
    ? { tone: "error" as const, text: t("tasks.conversation.plan.forbidden") }
    : phase === "error"
    ? { tone: "error" as const, text: t("tasks.conversation.plan.failed") }
    : phase === "unknown"
    ? { tone: "warning" as const, text: t("tasks.conversation.plan.unknown") }
    : phase === "deciding"
    ? {
      tone: "information" as const,
      text: t("tasks.conversation.plan.deciding"),
    }
    : null;
  const shown = obsolete ? "superseded" : expired !== null ? "expired" : status;
  const expiredText = expired === null
    ? null
    : expired.who !== null && expired.approvedAt !== null
    ? t("tasks.conversation.plan.expired.approved", {
      who: expired.who,
      revision: String(revision),
      date: formatDate(new Date(expired.approvedAt), locale, {
        timeZone,
        month: "short",
        day: "numeric",
      }),
      days: String(expired.days),
    })
    : t("tasks.conversation.plan.expired.undecided", {
      revision: String(revision),
      days: String(expired.days),
    });
  if (revision === null) return { body: null, footer: null };
  const revisionLabel = t("tasks.conversation.plan.revision", {
    revision: String(revision),
  });
  const busy = phase === "deciding"
    ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
    : null;
  const partsBody = (
    <div
      data-slot="plan-revision"
      data-ui-region="plan-revision"
      data-approval-id={approvalId}
      data-revision={revision}
      data-status={shown}
      aria-label={t("tasks.conversation.plan.heading")}
      role="region"
      className="flex flex-col gap-3 text-sm text-foreground"
    >
      {refusal !== "newer" && (obsoleteNotice !== null || obsolete) && (
        <Notice tone="warning">
          {t("tasks.conversation.plan.obsolete", {
            revision: String(obsoleteNotice ?? revision),
          })}
        </Notice>
      )}
      {expiredText !== null && !obsolete && (
        <Notice tone="neutral">{expiredText}</Notice>
      )}
      <div
        data-state={obsolete ? "muted" : "current"}
        className="flex flex-col gap-2"
      >
        <p className="text-xs text-muted-foreground">
          <span>{revisionLabel}</span>
          <span aria-hidden="true">{" · "}</span>
          <span data-slot="plan-status">
            {t(`tasks.conversation.plan.status.${shown}`)}
          </span>
        </p>
        {body.title === ""
          ? null
          : <h3 className="text-sm font-medium">{body.title}</h3>}
        <ol
          aria-label={t("tasks.conversation.plan.steps")}
          className={cn(
            "flex flex-col gap-1.5 text-sm",
            obsolete && "text-muted-foreground",
          )}
        >
          {body.steps.map((step, index) => (
            <li key={step.id} className="flex flex-col">
              <span>{`${index + 1}. ${step.title}`}</span>
              {step.detail
                ? (
                  <span className="text-xs text-muted-foreground">
                    {step.detail}
                  </span>
                )
                : null}
            </li>
          ))}
        </ol>
      </div>
      {decided !== null && refusal !== "decided" && (
        <Notice tone="information">
          {t(
            decidedBy === null
              ? `tasks.conversation.plan.decided.${
                decided === "approve" && !startRunAvailable
                  ? "approveNoRun"
                  : decided
              }`
              : `tasks.conversation.plan.decidedBy.${
                decided === "approve" && !startRunAvailable
                  ? "approveNoRun"
                  : decided
              }`,
            { revision: String(revision), name: decidedBy ?? "" },
          )}
        </Notice>
      )}
      {!approvalOpen && status === "proposed" && decided === null &&
        !paused && refusal === null && expired === null && (
        <p className="text-xs text-muted-foreground" role="status">
          {t("tasks.conversation.plan.noApproval")}
        </p>
      )}
      {needsDecision && !mayDecide && !obsolete && (
        <p className="text-xs text-muted-foreground" role="status">
          {t("tasks.conversation.plan.awaiting")}
        </p>
      )}
      {obsolete && onRefresh && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" className="pointer-coarse:h-11" disabled>
            {t("tasks.conversation.plan.approve", {
              revision: String(revision),
            })}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="pointer-coarse:h-11"
            onClick={onRefresh}
          >
            {t("tasks.conversation.refresh")}
          </Button>
        </div>
      )}
      <div
        aria-atomic="true"
        aria-live="polite"
        role="status"
        className="empty:-mt-3"
      >
        {notice && (
          <Notice role="none" tone={notice.tone}>
            {notice.text}
          </Notice>
        )}
      </div>
      {decidable && asking && (
        <div className="flex flex-col gap-1">
          <label
            htmlFor={`${id}-comment`}
            className="text-xs font-medium text-foreground"
          >
            {t("tasks.conversation.plan.comment")}
          </label>
          <Textarea
            id={`${id}-comment`}
            name="comment"
            rows={3}
            aria-describedby={`${id}-comment-hint`}
            value={comment}
            readOnly={locked}
            onChange={(event) => setComment(event.currentTarget.value)}
          />
          <p
            id={`${id}-comment-hint`}
            className="text-xs text-muted-foreground"
          >
            {t("tasks.conversation.plan.commentHint")}
          </p>
        </div>
      )}
      <Dialog
        onOpenChange={(open) => !open && setRejecting(false)}
        open={rejecting && decidable}
      >
        <DialogContent
          aria-describedby={undefined}
          onInteractOutside={(event) => event.preventDefault()}
          role="alertdialog"
          showCloseButton={false}
        >
          <DialogHeader>
            <DialogTitle>
              {t("tasks.conversation.plan.rejectDialog.title")}
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm">
            {t("tasks.conversation.plan.rejectDialog.body", {
              revision: String(revision),
            })}
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejecting(false)}>
              {t("core.actions.cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setRejecting(false);
                onDecide("reject", undefined);
              }}
            >
              {t("tasks.conversation.plan.reject")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
  const footer = !decidable && phase === "unknown" && onRefresh
    ? (
      <Button
        size="sm"
        variant="outline"
        className="pointer-coarse:h-11"
        onClick={onRefresh}
      >
        {t("tasks.conversation.refresh")}
      </Button>
    )
    : decidable
    ? phase === "unknown"
      ? (
        <Button
          size="sm"
          className="pointer-coarse:h-11"
          onClick={onRetry}
          disabled={offline}
        >
          {t("tasks.conversation.plan.retry")}
        </Button>
      )
      : asking
      ? (
        <>
          <Button
            size="sm"
            className="pointer-coarse:h-11"
            aria-busy={phase === "deciding" || undefined}
            disabled={locked || offline || comment.trim() === ""}
            onClick={() => onDecide("request_changes", comment.trim())}
          >
            {busy}
            {t("tasks.conversation.plan.sendChanges")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="pointer-coarse:h-11"
            disabled={locked}
            onClick={() => setAsking(false)}
          >
            {t("tasks.conversation.plan.cancelChanges")}
          </Button>
        </>
      )
      : redecidable
      ? (
        <Button
          size="sm"
          className="pointer-coarse:h-11"
          aria-busy={phase === "deciding" || undefined}
          disabled={locked || offline}
          onClick={() => onDecide("approve", undefined)}
        >
          {busy}
          {t("tasks.conversation.plan.approveAgain")}
        </Button>
      )
      : (
        <>
          <Button
            size="sm"
            className="pointer-coarse:h-11"
            disabled={locked || offline}
            onClick={() => onDecide("approve", undefined)}
          >
            {t("tasks.conversation.plan.approve", {
              revision: String(revision),
            })}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="pointer-coarse:h-11"
            disabled={locked || offline}
            onClick={() => setAsking(true)}
          >
            {t("tasks.conversation.plan.requestChanges")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="text-destructive hover:bg-destructive/10 hover:text-destructive pointer-coarse:h-11"
            disabled={locked || offline}
            onClick={() => setRejecting(true)}
          >
            {t("tasks.conversation.plan.reject")}
          </Button>
        </>
      )
    : null;
  return { body: partsBody, footer };
}
