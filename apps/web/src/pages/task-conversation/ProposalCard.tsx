import { useId, useState } from "react";
import * as UI from "@bakery/ui";
import { formatDate } from "@bakery/i18n";
import type { WorkflowDefinitionProposalResponse } from "../../api/client.ts";
import { RouterLink } from "../../app/router-link.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  isChangeToDraft,
  type ProposalPhase,
  type ProposalStep,
  STEPS_SHOWN_FIRST,
} from "./proposal-state.ts";

export type ProposalCardProps = Readonly<{
  proposal: WorkflowDefinitionProposalResponse;
  steps: readonly ProposalStep[];
  problems: number;
  phase: ProposalPhase;
  mayDecide: boolean;
  offline: boolean;
  onDecide: (decision: "accept" | "reject") => void;
  onRetry: () => void;
}>;

const BADGE_TONE = {
  waiting: "warning",
  accepted: "success",
  rejected: "neutral",
  superseded: "neutral",
} as const;

export function ProposalCard(
  {
    proposal,
    steps,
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
  const [showRejected, setShowRejected] = useState(false);
  const change = isChangeToDraft(proposal);
  const state = proposal.state;
  const waiting = state === "waiting";
  const locked = phase === "sending" || phase === "unknown";
  const listed = (state === "rejected" && !showRejected) ||
      state === "superseded"
    ? []
    : showAll || steps.length <= STEPS_SHOWN_FIRST
    ? steps
    : steps.slice(0, STEPS_SHOWN_FIRST);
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
  const accept = (
    <UI.Button
      aria-describedby={disabledReason === null ? undefined : `${group}-why`}
      disabled={locked || offline}
      loading={phase === "sending"}
      onClick={() => onDecide("accept")}
    >
      {change
        ? t("tasks.conversation.proposal.acceptChange")
        : t("tasks.conversation.proposal.accept")}
    </UI.Button>
  );
  const reject = (
    <UI.Button
      variant="outline"
      disabled={locked || offline}
      onClick={() => onDecide("reject")}
    >
      {t("tasks.conversation.proposal.reject")}
    </UI.Button>
  );
  return (
    <div data-proposal-id={proposal.id} data-state={state}>
      <UI.Stack gap="standard">
        <UI.Inline gap="compact">
          <UI.Heading level="subsection-compact" rank={3}>
            {change
              ? t("tasks.conversation.proposal.titleChange", {
                name: proposal.name,
              })
              : t("tasks.conversation.proposal.titleFirst", {
                name: proposal.name,
              })}
          </UI.Heading>
          <UI.Badge tone={BADGE_TONE[state]}>
            {t(`tasks.conversation.proposal.status.${state}`)}
          </UI.Badge>
        </UI.Inline>
        {state !== "superseded" && (
          <UI.Text>
            {steps.length === 0 ? t("tasks.conversation.proposal.noSteps") : t(
              change
                ? "tasks.conversation.proposal.summaryChange"
                : "tasks.conversation.proposal.summaryFirst",
              {
                count: String(steps.length),
                first: steps[0]?.title ?? "",
              },
            )}
          </UI.Text>
        )}
        {listed.length > 0 && (
          <UI.StepList label={t("tasks.conversation.proposal.stepsLabel")}>
            {listed.map((step, index) => (
              <UI.StepItem
                key={`${step.id}-${index}`}
                status="upcoming"
                statusLabel={t("tasks.conversation.proposal.stepStatus")}
                number={index + 1}
                title={step.title}
              />
            ))}
          </UI.StepList>
        )}
        {state !== "rejected" && state !== "superseded" &&
          steps.length > STEPS_SHOWN_FIRST && !showAll && (
          <UI.Button
            variant="outline"
            onClick={() => setShowAll(true)}
          >
            {t("tasks.conversation.proposal.showAll", {
              count: String(steps.length),
            })}
          </UI.Button>
        )}
        {waiting && problems > 0 && (
          <UI.InlineNotice tone="warning">
            <UI.Stack gap="compact">
              <UI.Text>
                {t("tasks.conversation.proposal.needsSetup", {
                  count: String(problems),
                })}
              </UI.Text>
              <UI.Text variant="hint">
                {t("tasks.conversation.proposal.fixInEditor")}
              </UI.Text>
            </UI.Stack>
          </UI.InlineNotice>
        )}
        {waiting && mayDecide && (
          <UI.Stack gap="compact">
            <UI.Text variant="caption">
              {t("tasks.conversation.proposal.caption")}
            </UI.Text>
            {phone
              ? (
                <UI.Stack gap="compact">
                  {accept}
                  {reject}
                </UI.Stack>
              )
              : (
                <UI.Inline gap="compact">
                  {reject}
                  {accept}
                </UI.Inline>
              )}
            {disabledReason !== null && (
              <UI.Text id={`${group}-why`} variant="hint">
                {disabledReason}
              </UI.Text>
            )}
          </UI.Stack>
        )}
        {waiting && !mayDecide && (
          <UI.InlineNotice tone="information">
            {t("tasks.conversation.proposal.notAllowed")}
          </UI.InlineNotice>
        )}
        {state === "accepted" && (
          <UI.Stack gap="compact">
            <UI.Text>
              {t("tasks.conversation.proposal.acceptedBy", {
                name: decidedBy,
                when: decidedWhen,
              })}
            </UI.Text>
            {proposal.workflowId !== null &&
              proposal.workflowId !== undefined &&
              (
                <RouterLink
                  to="/library/workflows/$workflowId/edit"
                  params={{ workflowId: proposal.workflowId }}
                >
                  {t("tasks.conversation.proposal.openEditor")}
                </RouterLink>
              )}
          </UI.Stack>
        )}
        {state === "rejected" && (
          <UI.Stack gap="compact">
            <UI.Text>
              {t("tasks.conversation.proposal.rejectedBy", {
                name: decidedBy,
                when: decidedWhen,
              })}
            </UI.Text>
            {steps.length > 0 && !showRejected && (
              <UI.Button
                variant="outline"
                onClick={() => setShowRejected(true)}
              >
                {t("tasks.conversation.proposal.showProposed")}
              </UI.Button>
            )}
          </UI.Stack>
        )}
        {state === "superseded" && (
          <UI.InlineNotice tone="information">
            {t("tasks.conversation.proposal.superseded")}
          </UI.InlineNotice>
        )}
        <div aria-atomic="true" aria-live="polite" role="status">
          {notice && (
            <UI.InlineNotice
              role="none"
              tone={notice.tone}
              action={phase === "unknown"
                ? (
                  <UI.Button
                    variant="outline"
                    onClick={onRetry}
                    disabled={offline}
                  >
                    {t("tasks.conversation.proposal.retry")}
                  </UI.Button>
                )
                : undefined}
            >
              {notice.text}
            </UI.InlineNotice>
          )}
        </div>
      </UI.Stack>
    </div>
  );
}
