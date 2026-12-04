import { useEffect, useState } from "react";
import * as UI from "@bakery/ui";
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
      <UI.Inline gap="compact">
        <UI.Badge tone="success">{t("tasks.run.review.passed")}</UI.Badge>
        <UI.Text>
          {t("tasks.run.review.passedAfter", {
            rounds: round,
            duration: elapsed,
          })}
        </UI.Text>
      </UI.Inline>
    );
  }
  return (
    <UI.Inline gap="compact">
      {running
        ? (
          <UI.Badge tone="information">
            {t("tasks.run.review.reviewing")}
          </UI.Badge>
        )
        : null}
      <UI.Text>
        {t("tasks.run.review.round", { round, max: maxRounds })}
      </UI.Text>
      {elapsed === null ? null : <UI.Text variant="muted">{elapsed}</UI.Text>}
    </UI.Inline>
  );
}

export function StepReviewLines({ step }: Readonly<{ step: RunStep }>) {
  const { translate: t } = useI18n();
  return (
    <UI.Stack gap="none">
      <PhaseRound step={step} />
      {REVIEWING.has(step.status)
        ? <UI.Text variant="muted">{t("tasks.run.review.isolated")}</UI.Text>
        : null}
    </UI.Stack>
  );
}
