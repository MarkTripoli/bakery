import type { Translator } from "@bakery/i18n";
import type { RunStepListResponse } from "../api/client.ts";
import { moneyText } from "./media-format.ts";

type RunStep = RunStepListResponse["items"][number];

export type ChildRun = NonNullable<RunStep["childRun"]>;

export type ChildTone =
  | "neutral"
  | "information"
  | "warning"
  | "success"
  | "danger";

const CHILD_TONES: Readonly<Record<ChildRun["status"], ChildTone>> = {
  queued: "neutral",
  running: "information",
  waiting_input: "warning",
  waiting_capacity: "warning",
  paused: "neutral",
  canceling: "warning",
  canceled: "neutral",
  completed: "success",
  failed: "danger",
  blocked: "warning",
  needs_human: "warning",
};

const ENDED: ReadonlySet<ChildRun["status"]> = new Set([
  "canceled",
  "completed",
  "failed",
]);

const STOPPED: ReadonlySet<ChildRun["status"]> = new Set([
  "canceled",
  "failed",
]);

export const childToneOf = (child: Pick<ChildRun, "status">): ChildTone =>
  CHILD_TONES[child.status];

export const childEnded = (child: Pick<ChildRun, "status">): boolean =>
  ENDED.has(child.status) || child.status === "canceling";

export const childStopped = (child: Pick<ChildRun, "status">): boolean =>
  STOPPED.has(child.status);

export function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const end = flat.search(/[.!?](\s|$)/);
  return end === -1 ? flat : flat.slice(0, end + 1);
}

export const childStepTitle = (
  t: Translator,
  seat: string,
  child: Pick<ChildRun, "workflowName" | "versionNumber">,
): string =>
  t("tasks.run.child.step", {
    seat,
    workflow: child.workflowName,
    version: child.versionNumber,
  });

export function childSpendLine(
  t: Translator,
  child: Pick<ChildRun, "spentUsd">,
): string | undefined {
  return Number(child.spentUsd) > 0
    ? t("tasks.run.child.spent", { amount: moneyText(t, child.spentUsd) })
    : undefined;
}

export function childStoppedLine(
  t: Translator,
  workflowName: string,
  reason: string | null | undefined,
): string {
  const said = reason === null || reason === undefined
    ? ""
    : firstSentence(reason);
  return said === ""
    ? t("tasks.run.child.stoppedPlain", { workflow: workflowName })
    : t("tasks.run.child.stopped", { workflow: workflowName, reason: said });
}
