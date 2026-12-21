import type { RunTimelineEvent } from "@/lib/run-timeline-event";
import type { Translator } from "@bakery/i18n";
import { PanelLink, SENTENCE_LINK_CLASS } from "../task-tools/PanelLink.tsx";
import { type PlacedStep, stepTitleAmong } from "../task-timeline.ts";
import { LINK_SLOT, withLink } from "../with-link.tsx";
import { actorLabel, refusalSentence, type RunActivity } from "./model.ts";

export function runActivityEvents(
  entries: readonly RunActivity[],
  steps: readonly PlacedStep[],
  t: Translator,
  formatTime: (iso: string) => string,
): RunTimelineEvent[] {
  return entries.flatMap((entry): RunTimelineEvent[] => {
    const row = {
      id: `activity:${entry.kind}:${entry.id}`,
      scope: "control" as const,
      time: entry.at,
      timeLabel: formatTime(entry.at),
    };
    const step = entry.stepKey === null
      ? null
      : stepTitleAmong(t, steps, entry.stepKey);
    switch (entry.kind) {
      case "started_by_agent":
        return [];
      case "steered":
        return [{
          ...row,
          title: step === null
            ? t("tasks.run.activity.steeredRun", {
              actor: actorLabel(t, entry),
            })
            : t("tasks.run.activity.steered", {
              actor: actorLabel(t, entry),
              step,
            }),
          description: entry.message ?? undefined,
        }];
      case "started_task":
        return [{
          ...row,
          title: entry.taskId === null
            ? t("tasks.run.activity.startedUnlinked", {
              actor: actorLabel(t, entry),
            })
            : withLink(
              t("tasks.run.activity.started", {
                actor: actorLabel(t, entry),
                task: LINK_SLOT,
              }),
              <PanelLink
                item={{ kind: "task", id: entry.taskId }}
                href={`/tasks/${entry.taskId}`}
                className={SENTENCE_LINK_CLASS}
              >
                {entry.taskTitle}
              </PanelLink>,
            ),
        }];
      case "refused_steer":
      case "refused_start_task":
        return [{
          ...row,
          tone: "muted",
          title: refusalSentence(t, entry, step),
        }];
    }
  });
}
