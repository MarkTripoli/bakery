import type { Translator } from "@bakery/i18n";
import type { RunResponse } from "../api/client.ts";

type RunEndReason = NonNullable<RunResponse["endReason"]>;

export function endReasonLine(
  t: Translator,
  status: string | undefined,
  reason: RunEndReason | null | undefined,
  stepName: string | null = null,
  branch: string | undefined = undefined,
): string | null {
  if (status !== "failed" && status !== "canceled") return null;
  const line = reason === null || reason === undefined ? null : t(
    status === "failed"
      ? "tasks.run.endReason.failed"
      : "tasks.run.endReason.canceled",
    { reason: reasonText(t, reason, stepName) },
  );
  if (branch === undefined) return line;
  return line === null
    ? t("tasks.run.endReason.unfinishedBranch", { branch })
    : t("tasks.run.endReason.withUnfinishedBranch", { line, branch });
}

function reasonText(
  t: Translator,
  reason: RunEndReason,
  stepName: string | null,
): string {
  switch (reason.code) {
    case "limit_reached":
      return t("tasks.run.endReason.reason.limit_reached");
    case "step_halted":
      return stepName === null
        ? haltText(t, reason.stepOutcome)
        : namedHaltText(t, reason.stepOutcome, stepName);
    case "check_not_run":
      return stepName === null
        ? t("tasks.run.endReason.reason.check_not_run")
        : t("tasks.run.endReason.reason.namedCheckNotRun", { step: stepName });
    case "repair_findings_missing":
      return t("tasks.run.endReason.reason.repair_findings_missing");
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

function namedHaltText(
  t: Translator,
  stepOutcome: string | undefined,
  step: string,
): string {
  switch (stepOutcome) {
    case "failed":
      return t("tasks.run.endReason.reason.namedStepFailed", { step });
    case "canceled":
      return t("tasks.run.endReason.reason.namedStepCanceled", { step });
    default:
      return t("tasks.run.endReason.reason.namedStepHalted", { step });
  }
}

export function endReasonStep<Step extends { stepKey: string; status: string }>(
  reason: RunEndReason | null | undefined,
  steps: readonly Step[],
): Step | null {
  if (reason?.code !== "step_halted" && reason?.code !== "check_not_run") {
    return null;
  }
  const keyed = reason.stepKey === undefined
    ? undefined
    : lastOf(steps, (step) => step.stepKey === reason.stepKey);
  if (keyed !== undefined) return keyed;
  const outcome = reason.stepOutcome;
  if (outcome === undefined) return null;
  return lastOf(steps, (step) => step.status === outcome) ?? null;
}

function lastOf<Item>(
  items: readonly Item[],
  matches: (item: Item) => boolean,
): Item | undefined {
  return [...items].reverse().find(matches);
}
