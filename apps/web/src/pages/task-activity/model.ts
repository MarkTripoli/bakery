import type { Translator } from "@bakery/i18n";
import type { RunActivityListResponse } from "../../api/client.ts";

export type RunActivity = RunActivityListResponse["items"][number];

type Refusal = NonNullable<RunActivity["refusalReason"]>;

const REFUSAL_COPY = {
  spawn_requires_grant: "tasks.run.activity.reason.grant",
  steer_requires_grant: "tasks.run.activity.reason.grant",
  spawn_budget_required: "tasks.run.activity.reason.budget",
  spawn_budget_exceeded: "tasks.run.activity.reason.budget",
  spawn_count_exceeded: "tasks.run.activity.reason.spawnCount",
  spawn_depth_exceeded: "tasks.run.activity.reason.spawnDepth",
  steer_count_exceeded: "tasks.run.activity.reason.steerCount",
  steer_own_run: "tasks.run.activity.reason.ownRun",
  steer_reviewer_unavailable: "tasks.run.activity.reason.reviewer",
} as const satisfies Record<Refusal, string>;

export function actorLabel(t: Translator, entry: RunActivity): string {
  if (entry.actorKind === "agent") return t("tasks.conversation.author.agent");
  return entry.actorName ?? t("tasks.run.handover.someone");
}

export function refusalSentence(
  t: Translator,
  entry: RunActivity,
  step: string | null,
): string {
  const actor = actorLabel(t, entry);
  const reason = entry.refusalReason === null
    ? t(REFUSAL_COPY.steer_requires_grant)
    : t(REFUSAL_COPY[entry.refusalReason], { count: entry.limit ?? 0 });
  if (entry.kind === "refused_start_task") {
    return t("tasks.run.activity.refused.start", { actor, reason });
  }
  return step === null
    ? t("tasks.run.activity.refused.steerUnnamed", { actor, reason })
    : t("tasks.run.activity.refused.steer", { actor, step, reason });
}

export function steeredReviewStepKeys(
  entries: readonly RunActivity[],
): ReadonlySet<string> {
  return new Set(
    entries.flatMap((entry) =>
      entry.kind === "steered" && entry.steersReviewer && entry.stepKey !== null
        ? [entry.stepKey]
        : []
    ),
  );
}

export function startedByAgent(
  entries: readonly RunActivity[],
): RunActivity | undefined {
  return entries.find((entry) => entry.kind === "started_by_agent");
}
