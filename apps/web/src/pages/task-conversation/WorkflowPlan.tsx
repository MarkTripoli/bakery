import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";
import { PlanRevisionSummary } from "./plan-revision-summary.tsx";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useBakeryApi } from "../../api/context.tsx";
import {
  allRunStepsQueryOptions,
  artifactExtractionQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { PanelArtifactLink } from "../task-tools/PanelArtifactLink.tsx";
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
    online,
    planSignoff,
    workflowName,
    onReview,
  }: {
    taskId: string;
    runId: string;
    document: Readonly<{ artifactId: string; versionId: string }>;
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
      <Button
        className="pointer-coarse:h-11"
        disabled={disabled}
        aria-busy={phase === "deciding" || undefined}
        onClick={() => void decide("approve", "")}
      >
        {phase === "deciding" && (
          <Loader2Icon
            aria-hidden="true"
            className="animate-spin motion-reduce:animate-none"
          />
        )}
        {t("tasks.stepApproval.approve")}
      </Button>
      <Button
        className="pointer-coarse:h-11"
        variant="outline"
        disabled={disabled}
        onClick={() => onReview("request_changes")}
      >
        {t("tasks.stepApproval.requestChanges")}
      </Button>
      <Button
        className="pointer-coarse:h-11"
        variant="ghost"
        disabled={disabled}
        onClick={() => onReview("reject")}
      >
        {t("tasks.stepApproval.reject")}
      </Button>
    </>
  );
  const reviewButton = (
    <Button
      className="pointer-coarse:h-11"
      onClick={() => onReview(null)}
    >
      {t("tasks.conversation.workflowPlan.review")}
    </Button>
  );
  const buttons = failed ? reviewButton : decisionButtons;
  const source = workflowName === undefined
    ? t("tasks.conversation.workflowPlan.sourcePlain")
    : t("tasks.conversation.workflowPlan.source", { workflow: workflowName });
  return (
    <div
      className="flex flex-col gap-4"
      id={WORKFLOW_PLAN_ID}
      tabIndex={-1}
      data-ui-region="workflow-plan"
      data-status={status ?? undefined}
    >
      <PlanRevisionSummary
        revision={
          <>
            {`${source} · `}
            <PanelArtifactLink
              taskId={taskId}
              artifactId={document.artifactId}
              versionId={document.versionId}
            >
              {t("tasks.conversation.workflowPlan.open")}
            </PanelArtifactLink>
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
        <div
          className="flex flex-col gap-2"
          aria-busy="true"
          role="status"
          aria-label={t("tasks.conversation.workflowPlan.loading")}
          data-ui-region="workflow-plan-loading"
        >
          <Skeleton className="h-4 w-full motion-reduce:animate-none" />
          <Skeleton className="h-4 w-full motion-reduce:animate-none" />
          <Skeleton className="h-4 w-full motion-reduce:animate-none" />
        </div>
      )}
      {failed && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-col gap-2">
            <p className="text-sm">
              {t("tasks.conversation.workflowPlan.failed")}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                onClick={() => void text.refetch()}
              >
                {t("tasks.conversation.workflowPlan.retry")}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
      {!allShown && phases.length > SHOWN_PHASES && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" onClick={() => setAllShown(true)}>
            {t("tasks.conversation.workflowPlan.showAll", {
              count: String(phases.length),
            })}
          </Button>
        </div>
      )}
      {waiting && (
        <div
          className="flex flex-col gap-2"
          data-ui-region="workflow-plan-decision"
        >
          <p className="text-sm">
            {t("tasks.conversation.workflowPlan.needsDecision")}
          </p>
          {mine && (
            <div className="flex flex-wrap items-center gap-2">{buttons}</div>
          )}
        </div>
      )}
      {!waiting && decision !== null && (
        <p className="text-sm" data-ui-region="workflow-plan-outcome">
          {t(`tasks.stepApproval.announce.${decision}`)}
        </p>
      )}
    </div>
  );
}
