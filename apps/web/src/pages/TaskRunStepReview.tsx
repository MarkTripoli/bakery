import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import type { RunStepListResponse } from "../api/client.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { durationText } from "./task-timeline.ts";

type RunStep = RunStepListResponse["items"][number];

const TICK_MS = 1_000;

const REVIEWING: ReadonlySet<RunStep["status"]> = new Set([
  "running",
  "waiting",
  "completed",
  "needs_human",
]);

function useNowWhile(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = globalThis.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => globalThis.clearInterval(timer);
  }, [ticking]);
  return now;
}

function PhaseRound({ step }: Readonly<{ step: RunStep }>) {
  const { translate: t } = useI18n();
  const running = step.status === "running";
  const now = useNowWhile(running);
  const phaseRound = step.review?.phaseRound;
  if (phaseRound === undefined) return null;
  const { round, maxRounds, startedAt, passed } = phaseRound;
  const end = running ? now : Date.parse(step.finishedAt ?? step.updatedAt);
  const elapsed = startedAt === null
    ? null
    : durationText(t, Math.max(0, end - Date.parse(startedAt)));
  if (passed && elapsed !== null) {
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge
          variant="secondary"
          className="text-emerald-700 dark:text-emerald-400"
        >
          {t("tasks.run.review.passed")}
        </Badge>
        <span className="text-foreground">
          {t("tasks.run.review.passedAfter", {
            rounds: round,
            duration: elapsed,
          })}
        </span>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {running
        ? (
          <Badge
            variant="secondary"
            className="text-sky-700 dark:text-sky-300"
          >
            {t("tasks.run.review.reviewing")}
          </Badge>
        )
        : null}
      <span className="text-foreground">
        {t("tasks.run.review.round", { round, max: maxRounds })}
      </span>
      {elapsed === null
        ? null
        : <span className="text-muted-foreground">{elapsed}</span>}
    </div>
  );
}

export function StepReviewLines({ step }: Readonly<{ step: RunStep }>) {
  const { translate: t } = useI18n();
  return (
    <div
      data-slot="run-step-review"
      className="flex flex-col font-sans text-sm text-muted-foreground"
    >
      <PhaseRound step={step} />
      {REVIEWING.has(step.status)
        ? <p>{t("tasks.run.review.isolated")}</p>
        : null}
    </div>
  );
}
