import type { Translator } from "@bakery/i18n";
import type { RunResponse } from "../api/client.ts";

type RunEndReason = NonNullable<RunResponse["endReason"]>;

export function endReasonLine(
  t: Translator,
  status: string | undefined,
  reason: RunEndReason | null | undefined,
): string | null {
  if (reason === null || reason === undefined) return null;
  if (status !== "failed" && status !== "canceled") return null;
  return t(
    status === "failed"
      ? "tasks.run.endReason.failed"
      : "tasks.run.endReason.canceled",
    { reason: reasonText(t, reason) },
  );
}

function reasonText(t: Translator, reason: RunEndReason): string {
  switch (reason.code) {
    case "limit_reached":
      return t("tasks.run.endReason.reason.limit_reached");
    case "step_halted":
      return haltText(t, reason.stepOutcome);
    case "run_failed":
      return t("tasks.run.endReason.reason.run_failed");
    case "run_canceled":
      return t("tasks.run.endReason.reason.run_canceled");
    case "dependency_failed":
      return t("tasks.run.endReason.reason.dependency_failed");
    case "dependency_canceled":
      return t("tasks.run.endReason.reason.dependency_canceled");
    case "coordination_plan_canceled":
      return t("tasks.run.endReason.reason.coordination_plan_canceled");
    default:
      return t("tasks.run.endReason.reason.other");
  }
}

function haltText(t: Translator, stepOutcome: string | undefined): string {
  switch (stepOutcome) {
    case "failed":
      return t("tasks.run.endReason.reason.step_failed");
    case "canceled":
      return t("tasks.run.endReason.reason.step_canceled");
    default:
      return t("tasks.run.endReason.reason.step_halted");
  }
}
