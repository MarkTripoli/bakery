type Translate = (
  key: string,
  values?: Record<string, string | number>,
) => string;

export type EndReasonRead = Readonly<{
  code: string;
  stepKey?: string;
  stepOutcome?: string;
}>;

export function endReasonLine(
  t: Translate,
  status: string | undefined,
  reason: EndReasonRead | null | undefined,
): string | null {
  if (reason === null || reason === undefined) return null;
  if (status !== "failed" && status !== "canceled") return null;
  const why = reasonText(t, reason);
  return t(
    status === "failed"
      ? "tasks.run.endReason.failed"
      : "tasks.run.endReason.canceled",
    { reason: why },
  );
}

function reasonText(t: Translate, reason: EndReasonRead): string {
  switch (reason.code) {
    case "limit_reached":
      return t("tasks.run.endReason.reason.limit_reached");
    case "step_halted":
      return reason.stepKey === undefined
        ? t("tasks.run.endReason.reason.step_halted")
        : t("tasks.run.endReason.reason.step_halted.named", {
          step: reason.stepKey,
        });
    case "run_failed":
      return t("tasks.run.endReason.reason.run_failed");
    case "run_canceled":
      return t("tasks.run.endReason.reason.run_canceled");
    default:
      return t("tasks.run.endReason.reason.other", { code: reason.code });
  }
}
