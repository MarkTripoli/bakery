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

const PAGE_STATES: ReadonlySet<IssueDeliveryView["state"]> = new Set(
  [
    "starting",
    "working",
    "fixing",
    "approval_waiting",
    "stopped",
    "merged",
    "released",
  ] as const,
);

function workingLine(delivery: IssueDeliveryView, t: Translator): string {
  return delivery.stepKey === null
    ? t("issues.delivery.working")
    : t("issues.delivery.workingOn", {
      step: stepTitle(t, { stepKey: delivery.stepKey }),
    });
}

function approvalLine(delivery: IssueDeliveryView, t: Translator): string {
  if (delivery.approvalFor === "plan") {
    return t("issues.delivery.approval.plan");
  }
  if (delivery.approvalFor === "change") {
    return t("issues.delivery.approval.change");
  }
  return delivery.stepKey === null
    ? t("issues.delivery.approval")
    : t("issues.delivery.approval.step", {
      step: stepTitle(t, { stepKey: delivery.stepKey }),
    });
}

const ENVIRONMENTS = ["preview", "staging", "production"] as const;

function releaseLine(
  delivery: IssueDeliveryView,
  t: Translator,
): string | null {
  const environment = ENVIRONMENTS.find((name) =>
    name === delivery.environment
  );
  if (environment === undefined) return null;
  const line = RELEASE_LINE[delivery.releaseStatus ?? "unknown"];
  return t(`issues.delivery.${line}`, {
    environment: t(`tasks.delivery.release.env.${environment}`),
  });
}

export function deliveryLine(
  delivery: IssueDeliveryView,
  t: Translator,
): string | null {
  switch (delivery.state) {
    case "starting":
      return t("issues.delivery.starting");
    case "working":
      return workingLine(delivery, t);
    case "fixing":
      return t("issues.delivery.fixing");
    case "approval_waiting":
      return approvalLine(delivery, t);
    case "question_open":
      return null;
    case "question_expired":
      return t("issues.delivery.questionExpired");
    case "paused":
      return delivery.pausedBy === "person" && delivery.pausedByName !== null
        ? t("issues.delivery.pausedBy", { name: delivery.pausedByName })
        : null;
    case "stopped":
      return delivery.stopReason === null
        ? null
        : t(`issues.delivery.stopped.${delivery.stopReason}`);
    case "finished":
      return t("issues.delivery.finished");
    case "merged":
      return delivery.mergedBranch === null
        ? t("issues.delivery.merged")
        : t("issues.delivery.mergedInto", { branch: delivery.mergedBranch });
    case "released":
      return releaseLine(delivery, t);
  }
}

export function pageDeliveryLine(
  delivery: IssueDeliveryView,
  t: Translator,
): string | null {
  return PAGE_STATES.has(delivery.state) ? deliveryLine(delivery, t) : null;
}
