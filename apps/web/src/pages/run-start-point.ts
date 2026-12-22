import type { Translator } from "@bakery/i18n";
import type { RunResponse } from "../api/client.ts";

type RunStartPoint = NonNullable<RunResponse["startPoint"]>;

export type RunStartPointLines = Readonly<{
  line: string;
  reason: string | null;
}>;

export function runStartPointLines(
  t: Translator,
  startPoint: RunStartPoint | undefined,
): RunStartPointLines | null {
  switch (startPoint) {
    case undefined:
      return null;
    case "continues_branch":
      return { line: t("tasks.run.startPoint.continues"), reason: null };
    case "start_fresh":
      return fresh(t, t("tasks.run.startPoint.reason.start_fresh"));
    case "no_earlier_run":
      return fresh(t, t("tasks.run.startPoint.reason.no_earlier_run"));
    case "earlier_run_pushed_no_branch":
      return fresh(
        t,
        t("tasks.run.startPoint.reason.earlier_run_pushed_no_branch"),
      );
    case "earlier_branch_delivered":
      return fresh(
        t,
        t("tasks.run.startPoint.reason.earlier_branch_delivered"),
      );
  }
}

function fresh(t: Translator, reason: string): RunStartPointLines {
  return { line: t("tasks.run.startPoint.fresh"), reason };
}
