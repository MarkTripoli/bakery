import { type ReactNode, useId, useState } from "react";
import { LoaderCircleIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { IN_NEW_TAB, OpensInNewTab } from "../task-tools/elsewhere.tsx";
import { formatDate } from "@bakery/i18n";
import type { WorkflowDefinitionProposalResponse } from "../../api/client.ts";
import { RouterLink } from "../../app/router-link.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { Notice } from "./Notice.tsx";
import { ProposalManagedTarget } from "./ProposalManagedTarget.tsx";
import {
  type ChangeDetail,
  isChangeToDraft,
  type ProposalChanges,
  type ProposalPhase,
  type ProposalStep,
  STEPS_SHOWN_FIRST,
} from "./proposal-state.ts";

export type ProposalCardProps = Readonly<{
  proposal: WorkflowDefinitionProposalResponse;
  steps: readonly ProposalStep[];
  changes: ProposalChanges | null;
  problems: number;
  phase: ProposalPhase;
  mayDecide: boolean;
  offline: boolean;
  onDecide: (decision: "accept" | "reject") => void;
  onRetry: () => void;
}>;

const CHANGE_TONE = {
  added: "success",
  changed: "information",
  removed: "neutral",
} as const;

const CHANGE_MARK = {
  added: "+",
  changed: "~",
  removed: "−",
} as const;

const TONE_CLASS = {
  neutral: "text-muted-foreground",
  success: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
  warning: "bg-amber-500/10 text-amber-900 dark:text-amber-200",
  information: "bg-sky-500/10 text-sky-900 dark:text-sky-200",
} as const;

const BADGE_TONE = {
  waiting: "warning",
  accepted: "success",
  rejected: "neutral",
  superseded: "neutral",
} as const;

function ProposedList(
  { label, children }: Readonly<{ label: string; children: ReactNode }>,
) {
  return (
    <ol aria-label={label} className="flex flex-col gap-2">
      {children}
    </ol>
  );
}

function ProposedItem(
  { mark, statusLabel, title, summary }: Readonly<{
    mark: ReactNode;
    statusLabel: string;
    title: ReactNode;
    summary?: string;
  }>,
) {
  return (
    <li data-state="upcoming" className="flex min-w-0 items-start gap-2.5">
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border text-xs text-muted-foreground tabular-nums">
        <span aria-hidden="true">{mark}</span>
        <span className="sr-only">{statusLabel}</span>
      </span>
      <div className="flex min-w-0 flex-col gap-0.5 break-words">
        <div>{title}</div>
        {summary
          ? <div className="text-xs text-muted-foreground">{summary}</div>
          : null}
      </div>
    </li>
  );
}

export function ProposalCard(
  {
    proposal,
    steps,
    changes,
    problems,
    phase,
    mayDecide,
    offline,
    onDecide,
    onRetry,
  }: ProposalCardProps,
) {
  const { translate: t, locale, timeZone } = useI18n();
  const phone = useShellViewport() === "phone";
  const group = useId();
  const [showAll, setShowAll] = useState(false);
  const [showAllChanges, setShowAllChanges] = useState(false);
  const [showRejected, setShowRejected] = useState(false);
  const managed = proposal.targetManaged === true;
  const change = isChangeToDraft(proposal) || managed;
  const state = proposal.state;
  const waiting = state === "waiting";
  const locked = phase === "sending" || phase === "unknown";
  const collapsed = (state === "rejected" && !showRejected) ||
    state === "superseded";
  const diff = changes !== null && changes.items.length > 0 && !showAll;
  const listed = collapsed || diff
    ? []
    : showAll || steps.length <= STEPS_SHOWN_FIRST
    ? steps
    : steps.slice(0, STEPS_SHOWN_FIRST);
  const listedChanges = collapsed || !diff
    ? []
    : showAllChanges || changes.items.length <= STEPS_SHOWN_FIRST
    ? changes.items
    : changes.items.slice(0, STEPS_SHOWN_FIRST);
  const detailText = (detail: ChangeDetail): string | undefined =>
    detail.kind === "first"
      ? t("tasks.conversation.proposal.change.first")
      : detail.kind === "after"
      ? t("tasks.conversation.proposal.change.after", { step: detail.step })
      : detail.kind === "renamed"
      ? t("tasks.conversation.proposal.change.renamed", {
        before: detail.before,
        after: detail.after,
      })
      : detail.kind === "other"
      ? t("tasks.conversation.proposal.change.other")
      : undefined;
  const decidedWhen =
    proposal.decidedAt === null || proposal.decidedAt === undefined
      ? ""
      : formatDate(new Date(proposal.decidedAt), locale, {
        timeZone,
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
  const decidedBy = proposal.decidedByName ??
    t("tasks.conversation.proposal.someone");
  const disabledReason = locked
    ? null
    : offline
    ? t("tasks.conversation.question.offline")
    : null;
  const notice = phase === "forbidden"
    ? {
      tone: "error" as const,
      text: t("tasks.conversation.proposal.forbidden"),
    }
    : phase === "stale"
    ? { tone: "error" as const, text: t("tasks.conversation.proposal.stale") }
    : phase === "conflict"
    ? {
      tone: "warning" as const,
      text: t("tasks.conversation.proposal.conflict"),
    }
    : phase === "error"
    ? { tone: "error" as const, text: t("tasks.conversation.proposal.failed") }
    : phase === "unknown"
    ? {
      tone: "warning" as const,
      text: t("tasks.conversation.proposal.unknown"),
    }
    : null;
  const stepButton = "self-start pointer-coarse:h-11";
  const accept = (
    <Button
      size="sm"
      className={cn("pointer-coarse:h-11", phone && "w-full")}
      aria-busy={phase === "sending" || undefined}
      aria-describedby={disabledReason === null ? undefined : `${group}-why`}
      disabled={locked || offline}
      onClick={() => onDecide("accept")}
    >
      {phase === "sending"
        ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
        : null}
      {change
        ? t("tasks.conversation.proposal.acceptChange")
        : t("tasks.conversation.proposal.accept")}
    </Button>
  );
  const reject = (
    <Button
      size="sm"
      variant="outline"
      className={cn("pointer-coarse:h-11", phone && "w-full")}
      disabled={locked || offline}
      onClick={() => onDecide("reject")}
    >
      {t("tasks.conversation.proposal.reject")}
    </Button>
  );
  return (
    <div
      data-slot="proposal-card"
      data-proposal-id={proposal.id}
      data-state={state}
      className="flex flex-col gap-3 rounded-xl border border-border/60 bg-background p-4 font-sans text-sm text-foreground"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">
          {change
            ? t("tasks.conversation.proposal.titleChange", {
              name: proposal.name,
            })
            : t("tasks.conversation.proposal.titleFirst", {
              name: proposal.name,
            })}
        </h3>
        <Badge
          variant="secondary"
          data-tone={BADGE_TONE[state]}
          className={TONE_CLASS[BADGE_TONE[state]]}
        >
          {t(`tasks.conversation.proposal.status.${state}`)}
        </Badge>
      </div>
      {state !== "superseded" && (
        <p className="text-muted-foreground">
          {changes !== null
            ? changes.items.length === 0
              ? t(
                managed
                  ? "tasks.conversation.proposal.summaryNoChangeManaged"
                  : "tasks.conversation.proposal.summaryNoChange",
              )
              : t(
                managed
                  ? "tasks.conversation.proposal.summaryChangesManaged"
                  : "tasks.conversation.proposal.summaryChanges",
                {
                  count: String(changes.items.length),
                  kept: String(changes.kept),
                },
              )
            : steps.length === 0
            ? t("tasks.conversation.proposal.noSteps")
            : t(
              change
                ? "tasks.conversation.proposal.summaryChange"
                : "tasks.conversation.proposal.summaryFirst",
              {
                count: String(steps.length),
                first: steps[0]?.title ?? "",
              },
            )}
        </p>
      )}
      {listedChanges.length > 0 && (
        <ProposedList label={t("tasks.conversation.proposal.changesLabel")}>
          {listedChanges.map((item) => (
            <ProposedItem
              key={`${item.kind}-${item.id}`}
              mark={CHANGE_MARK[item.kind]}
              statusLabel={t("tasks.conversation.proposal.stepStatus")}
              title={
                <span className="inline-flex flex-wrap items-center gap-2">
                  {item.title}
                  <Badge
                    variant="secondary"
                    data-tone={CHANGE_TONE[item.kind]}
                    className={TONE_CLASS[CHANGE_TONE[item.kind]]}
                  >
                    {t(`tasks.conversation.proposal.change.${item.kind}`)}
                  </Badge>
                </span>
              }
              summary={detailText(item.detail)}
            />
          ))}
        </ProposedList>
      )}
      {diff && !collapsed && changes.items.length > STEPS_SHOWN_FIRST &&
        !showAllChanges && (
        <Button
          size="sm"
          variant="outline"
          className={stepButton}
          onClick={() => setShowAllChanges(true)}
        >
          {t("tasks.conversation.proposal.showAllChanges", {
            count: String(changes.items.length),
          })}
        </Button>
      )}
      {diff && !collapsed && steps.length > 0 && (
        <Button
          size="sm"
          variant="outline"
          className={stepButton}
          onClick={() => setShowAll(true)}
        >
          {t("tasks.conversation.proposal.showWhole")}
        </Button>
      )}
      {listed.length > 0 && (
        <ProposedList label={t("tasks.conversation.proposal.stepsLabel")}>
          {listed.map((step, index) => (
            <ProposedItem
              key={`${step.id}-${index}`}
              statusLabel={t("tasks.conversation.proposal.stepStatus")}
              mark={index + 1}
              title={step.title}
            />
          ))}
        </ProposedList>
      )}
      {state !== "rejected" && state !== "superseded" &&
        steps.length > STEPS_SHOWN_FIRST && !showAll && (
        <Button
          size="sm"
          variant="outline"
          className={stepButton}
          onClick={() => setShowAll(true)}
        >
          {t("tasks.conversation.proposal.showAll", {
            count: String(steps.length),
          })}
        </Button>
      )}
      {waiting && problems > 0 && (
        <Notice tone="warning">
          <div className="flex flex-col gap-0.5">
            <p>
              {t("tasks.conversation.proposal.needsSetup", {
                count: String(problems),
              })}
            </p>
            <p className="text-xs opacity-80">
              {t("tasks.conversation.proposal.fixInEditor")}
            </p>
          </div>
        </Notice>
      )}
      {waiting && managed && <ProposalManagedTarget proposal={proposal} />}
      {waiting && !managed && mayDecide && (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground">
            {t("tasks.conversation.proposal.caption")}
          </p>
          {phone
            ? (
              <div className="flex flex-col gap-2">
                {accept}
                {reject}
              </div>
            )
            : (
              <div className="flex flex-wrap items-center gap-2">
                {reject}
                {accept}
              </div>
            )}
          {disabledReason !== null && (
            <p
              id={`${group}-why`}
              className="text-xs text-muted-foreground"
            >
              {disabledReason}
            </p>
          )}
        </div>
      )}
      {waiting && !managed && !mayDecide && (
        <Notice tone="information">
          {t("tasks.conversation.proposal.notAllowed")}
        </Notice>
      )}
      {state === "accepted" && (
        <div className="flex flex-col items-start gap-1">
          <p>
            {t("tasks.conversation.proposal.acceptedBy", {
              name: decidedBy,
              when: decidedWhen,
            })}
          </p>
          {proposal.workflowId !== null &&
            proposal.workflowId !== undefined &&
            (
              <RouterLink
                to="/library/workflows/$workflowId/edit"
                params={{ workflowId: proposal.workflowId }}
                {...IN_NEW_TAB}
              >
                {t("tasks.conversation.proposal.openEditor")}
                <OpensInNewTab />
              </RouterLink>
            )}
        </div>
      )}
      {state === "rejected" && (
        <div className="flex flex-col items-start gap-2">
          <p>
            {t("tasks.conversation.proposal.rejectedBy", {
              name: decidedBy,
              when: decidedWhen,
            })}
          </p>
          {steps.length > 0 && !showRejected && (
            <Button
              size="sm"
              variant="outline"
              className="pointer-coarse:h-11"
              onClick={() => setShowRejected(true)}
            >
              {t("tasks.conversation.proposal.showProposed")}
            </Button>
          )}
        </div>
      )}
      {state === "superseded" && (
        <Notice tone="information">
          {t("tasks.conversation.proposal.superseded")}
        </Notice>
      )}
      <div
        aria-atomic="true"
        aria-live="polite"
        role="status"
        className="empty:-mt-3"
      >
        {notice && (
          <Notice
            role="none"
            tone={notice.tone}
            action={phase === "unknown"
              ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="pointer-coarse:h-11"
                  onClick={onRetry}
                  disabled={offline}
                >
                  {t("tasks.conversation.proposal.retry")}
                </Button>
              )
              : undefined}
          >
            {notice.text}
          </Notice>
        )}
      </div>
    </div>
  );
}
