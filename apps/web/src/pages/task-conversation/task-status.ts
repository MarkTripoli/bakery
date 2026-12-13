import type * as UI from "@bakery/ui";
import type { RunResponse, TaskResponse } from "../../api/client.ts";
import type { StageEnding, StageHold } from "./model.ts";

export type TaskStatusWord =
  | "working"
  | "needsYou"
  | "paused"
  | "blocked"
  | "done"
  | "failed"
  | "stopped"
  | "canceled"
  | "draft"
  | "queued"
  | "open";

const BADGE = {
  working: "active",
  needsYou: "needsInput",
  paused: "degraded",
  blocked: "degraded",
  done: "healthy",
  failed: "failed",
  stopped: "disabled",
  canceled: "disabled",
  draft: "queued",
  queued: "queued",
  open: "queued",
} as const satisfies Record<TaskStatusWord, UI.StatusBadgeProps["status"]>;

const WITH_STAGE: ReadonlySet<TaskStatusWord> = new Set([
  "working",
  "needsYou",
  "paused",
  "blocked",
]);

export type TaskStatusInput = Readonly<{
  status: TaskResponse["status"];
  stopped: boolean;
  ending: StageEnding | undefined;
  hold: StageHold | undefined;
  runStatus: RunResponse["status"] | undefined;
  runActive: boolean;
  runPaused: boolean;
  runBlocked: boolean;
}>;

export function taskStatusOf(input: TaskStatusInput): TaskStatusWord {
  if (input.stopped || input.ending === "stopped") return "stopped";
  if (input.ending === "failed" || input.runStatus === "failed") {
    return "failed";
  }
  if (input.ending === "canceled" || input.runStatus === "canceled") {
    return "canceled";
  }
  if (input.hold !== undefined) return "needsYou";
  if (input.runBlocked) return "blocked";
  if (input.runPaused) return "paused";
  if (input.runActive) return "working";
  if (input.status === "waiting_input") return "needsYou";
  if (input.status === "completed" || input.runStatus === "completed") {
    return "done";
  }
  if (input.status === "failed") return "failed";
  if (input.status === "canceled") return "canceled";
  if (input.status === "blocked") return "blocked";
  if (input.status === "draft") return "draft";
  if (input.status === "queued") return "queued";
  return "open";
}

export function taskStatusBadge(
  word: TaskStatusWord,
): UI.StatusBadgeProps["status"] {
  return BADGE[word];
}

export function statusShowsStage(word: TaskStatusWord): boolean {
  return WITH_STAGE.has(word);
}
