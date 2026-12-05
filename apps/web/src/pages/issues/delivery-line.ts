import type { Translator } from "@bakery/i18n";
import type { ExternalTicketResponse } from "../../api/client.ts";
import { stepTitle } from "../task-timeline.ts";

export type IssueDeliveryView = NonNullable<ExternalTicketResponse["delivery"]>;

const RELEASE_LINE = {
  queued: "releasing",
  deploying: "releasing",
  verifying: "releasing",
  healthy: "released",
  failed: "releaseFailed",
  rolling_back: "rollingBack",
  rolled_back: "rolledBack",
  degraded: "releaseUnsure",
  unknown: "releaseUnsure",
} as const;

function workingLine(delivery: IssueDeliveryView, t: Translator): string {
  return delivery.stepKey === null
    ? t("issues.delivery.working" as never)
    : t("issues.delivery.workingOn" as never, {
      step: stepTitle(t, { stepKey: delivery.stepKey }),
    });
}

function approvalLine(delivery: IssueDeliveryView, t: Translator): string {
  if (delivery.approvalFor === "plan") {
    return t("issues.delivery.approval.plan" as never);
  }
  if (delivery.approvalFor === "change") {
    return t("issues.delivery.approval.change" as never);
  }
  return delivery.stepKey === null
    ? t("issues.delivery.approval" as never)
    : t("issues.delivery.approval.step" as never, {
      step: stepTitle(t, { stepKey: delivery.stepKey }),
    });
}

function pausedLine(delivery: IssueDeliveryView, t: Translator): string {
  if (delivery.pausedBy === "person" && delivery.pausedByName !== null) {
    return t("issues.delivery.pausedBy" as never, {
      name: delivery.pausedByName,
    });
  }
  return delivery.pausedReason === null
    ? t("issues.delivery.paused" as never)
    : t(`issues.delivery.paused.${delivery.pausedReason}` as never);
}

function releaseLine(delivery: IssueDeliveryView, t: Translator): string {
  const line = RELEASE_LINE[delivery.releaseStatus ?? "unknown"];
  return t(`issues.delivery.${line}` as never, {
    environment: t(
      `tasks.delivery.release.env.${delivery.environment}` as never,
    ),
  });
}

export function deliveryLine(
  delivery: IssueDeliveryView,
  t: Translator,
): string {
  switch (delivery.state) {
    case "starting":
      return t("issues.delivery.starting" as never);
    case "working":
      return workingLine(delivery, t);
    case "fixing":
      return t("issues.delivery.fixing" as never);
    case "approval_waiting":
      return approvalLine(delivery, t);
    case "question_open":
      return t("issues.delivery.questionOpen" as never);
    case "question_expired":
      return t("issues.delivery.questionExpired" as never);
    case "paused":
      return pausedLine(delivery, t);
    case "stopped":
      return delivery.stopReason === null
        ? t("issues.delivery.stopped" as never)
        : t(`issues.delivery.stopped.${delivery.stopReason}` as never);
    case "finished":
      return delivery.pullRequestNumber === null
        ? t("issues.delivery.finished" as never)
        : t("issues.delivery.finishedWithPull" as never, {
          number: delivery.pullRequestNumber,
        });
    case "merged":
      return delivery.mergedBranch === null
        ? t("issues.delivery.merged" as never)
        : t("issues.delivery.mergedInto" as never, {
          branch: delivery.mergedBranch,
        });
    case "released":
      return releaseLine(delivery, t);
  }
}
