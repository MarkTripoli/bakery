import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../../api/context.tsx";
import {
  allRunStepsQueryOptions,
  artifactExtractionQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { useApprovalDecision } from "../task-delivery/use-approval-decision.ts";
import { decisionOf } from "../task-step-approval/model.ts";
import { useStepApproval } from "../task-step-approval/use-step-approval.ts";
import {
  planStepReached,
  SHOWN_PHASES,
  workflowPlanDocument,
  workflowPlanPhases,
  workflowPlanStatus,
} from "./workflow-plan.ts";

export const WORKFLOW_PLAN_ID = "workflow-plan";

export type PlanReviewAsk = "request_changes" | "reject" | null;

const STATUS_TONE = {
  proposed: "warning",
  approved: "success",
  changes_requested: "neutral",
  rejected: "destructive",
} as const;

export function useWorkflowPlan(
  runId: string | null,
  poll: number | false,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const steps = useQuery({
    ...allRunStepsQueryOptions(api, scope, runId ?? ""),
    enabled: runId !== null && scope.organizationId !== null,
    refetchInterval: poll,
  });
  const items = steps.data?.items ?? [];
  return {
    document: workflowPlanDocument(items),
    reached: planStepReached(items),
  };
}

export function WorkflowPlan(
  {
    taskId,
    runId,
    document,
    labelled,
    phone,
    online,
    planSignoff,
    workflowName,
    onReview,
  }: {
    taskId: string;
    runId: string;
    document: Readonly<{ artifactId: string; versionId: string }>;
    labelled: boolean;
    phone: boolean;
    online: boolean;
    planSignoff: "needed" | "approved" | undefined;
    workflowName: string | undefined;
    onReview: (ask: PlanReviewAsk) => void;
  },
) {
  const { translate: t } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const text = useQuery({
    ...artifactExtractionQueryOptions(api, scope, document.versionId),
    enabled: scope.organizationId !== null,
  });
  const read = useStepApproval(taskId, runId);
  const { phase, decide } = useApprovalDecision(read.approval, read.refresh);
  const [allShown, setAllShown] = useState(false);
  const waiting = planSignoff === "needed" && read.approval !== null;
  const decision = planSignoff === "approved"
    ? "approve"
    : read.approval === null
    ? decisionOf(read.latest)
    : null;
  const status = workflowPlanStatus(waiting, decision);
  const phases = text.data === undefined
    ? []
    : workflowPlanPhases(text.data.text);
  const shown = allShown ? phases : phases.slice(0, SHOWN_PHASES);
  const mine = read.approval?.mayDecide === true;
  const busy = phase === "deciding" || phase === "unknown";
  const loading = text.isPending;
  const failed = text.isError;
  const disabled = loading || busy || !online;
  const decisionButtons = (
    <>
      <UI.Button
        variant="primary"
        disabled={disabled}
        loading={phase === "deciding"}
        onClick={() => void decide("approve", "")}
      >
        {t("tasks.stepApproval.approve")}
      </UI.Button>
      <UI.Button
        variant="secondary"
        disabled={disabled}
        onClick={() => onReview("request_changes")}
      >
        {t("tasks.stepApproval.requestChanges")}
      </UI.Button>
      <UI.Button
        variant="quiet"
        disabled={disabled}
        onClick={() => onReview("reject")}
      >
        {t("tasks.stepApproval.reject")}
      </UI.Button>
    </>
  );
  const reviewButton = (
    <UI.Button
      variant="primary"
      onClick={() => onReview(null)}
    >
      {t("tasks.conversation.workflowPlan.review")}
    </UI.Button>
  );
  const buttons = failed ? reviewButton : decisionButtons;
  const source = workflowName === undefined
    ? t("tasks.conversation.workflowPlan.sourcePlain")
    : t("tasks.conversation.workflowPlan.source", { workflow: workflowName });
  return (
    <UI.Stack
      gap="standard"
      id={WORKFLOW_PLAN_ID}
      tabIndex={-1}
      data-ui-region="workflow-plan"
      data-status={status ?? undefined}
    >
      <UI.PlanRevisionSummary
        title={labelled
          ? t("tasks.conversation.workflowPlan.label")
          : t("tasks.conversation.plan.heading")}
        revision={
          <>
            {`${source} · `}
            <UI.Link
              variant="quiet"
              href={`/tasks/${taskId}/artifacts/${document.artifactId}?version=${document.versionId}`}
            >
              {t("tasks.conversation.workflowPlan.open")}
            </UI.Link>
          </>
        }
        {...(status === null ? {} : {
          status: {
            label: t(`tasks.conversation.plan.status.${status}`),
            tone: STATUS_TONE[status],
          },
        })}
        stepsLabel={t("tasks.conversation.workflowPlan.phases")}
        steps={shown}
      />
      {loading && (
        <UI.Stack
          gap="compact"
          aria-busy="true"
          role="status"
          aria-label={t("tasks.conversation.workflowPlan.loading")}
          data-ui-region="workflow-plan-loading"
        >
          <UI.Skeleton shape="text" />
          <UI.Skeleton shape="text" />
          <UI.Skeleton shape="text" />
        </UI.Stack>
      )}
      {failed && (
        <UI.InlineNotice tone="error">
          <UI.Stack gap="compact">
            <UI.Text>{t("tasks.conversation.workflowPlan.failed")}</UI.Text>
            <UI.Inline gap="compact">
              <UI.Button
                variant="outline"
                onClick={() => void text.refetch()}
              >
                {t("tasks.conversation.workflowPlan.retry")}
              </UI.Button>
            </UI.Inline>
          </UI.Stack>
        </UI.InlineNotice>
      )}
      {!allShown && phases.length > SHOWN_PHASES && (
        <UI.Inline gap="compact">
          <UI.Button variant="quiet" onClick={() => setAllShown(true)}>
            {t("tasks.conversation.workflowPlan.showAll", {
              count: String(phases.length),
            })}
          </UI.Button>
        </UI.Inline>
      )}
      {waiting && (
        <UI.Stack gap="compact" data-ui-region="workflow-plan-decision">
          <UI.Text>
            {t("tasks.conversation.workflowPlan.needsDecision")}
          </UI.Text>
          {mine && (phone
            ? <UI.Stack gap="compact">{buttons}</UI.Stack>
            : <UI.Inline gap="compact">{buttons}</UI.Inline>)}
        </UI.Stack>
      )}
      {!waiting && decision !== null && (
        <UI.Text data-ui-region="workflow-plan-outcome">
          {t(`tasks.stepApproval.announce.${decision}`)}
        </UI.Text>
      )}
    </UI.Stack>
  );
}
