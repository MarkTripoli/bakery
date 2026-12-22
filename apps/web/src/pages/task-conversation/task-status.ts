import type { RunResponse, TaskResponse } from "../../api/client.ts";
import type { StageEnding, StageHold } from "./model.ts";

export type TaskStatusWord =
  | "working"
  | "needsYou"
  | "waitingOnOthers"
  | "paused"
  | "blocked"
  | "done"
  | "failed"
  | "stopped"
  | "canceled"
  | "changesRequested"
  | "rejected"
  | "draft"
  | "queued"
  | "waitingForSlot"
  | "open";

export type TaskStatusTone =
  | "active"
  | "attention"
  | "done"
  | "failed"
  | "quiet";

const TONE = {
  working: "active",
  needsYou: "attention",
  waitingOnOthers: "quiet",
  paused: "attention",
  blocked: "attention",
  done: "done",
  failed: "failed",
  stopped: "quiet",
  canceled: "quiet",
  changesRequested: "attention",
  rejected: "failed",
  draft: "quiet",
  queued: "quiet",
  waitingForSlot: "quiet",
  open: "quiet",
} as const satisfies Record<TaskStatusWord, TaskStatusTone>;

const WITH_STAGE: ReadonlySet<TaskStatusWord> = new Set([
  "working",
  "needsYou",
  "paused",
  "blocked",
  "queued",
  "waitingForSlot",
]);

export type TaskStatusInput = Readonly<{
  status: TaskResponse["status"];
  stopped: boolean;
  ending: StageEnding | undefined;
  hold: StageHold | undefined;
  waitingOnOthers: boolean;
  runStatus: RunResponse["status"] | undefined;
  runActive: boolean;
  runPaused: boolean;
  runBlocked: boolean;
  waitsForSlot?: boolean;
  decision?: "request_changes" | "reject";
}>;

export function taskStatusOf(input: TaskStatusInput): TaskStatusWord {
  if (input.stopped || input.ending === "stopped") return "stopped";
  if (input.decision === "request_changes") return "changesRequested";
  if (input.decision === "reject") return "rejected";
  if (input.ending === "failed" || input.runStatus === "failed") {
    return "failed";
  }
  if (input.ending === "canceled" || input.runStatus === "canceled") {
    return "canceled";
  }
  if (input.hold !== undefined) return "needsYou";
  if (input.waitingOnOthers) return "waitingOnOthers";
  if (input.runBlocked) return "blocked";
  if (input.runPaused) return "paused";
  if (input.runStatus === "queued") return "queued";
  if (input.runActive && input.waitsForSlot === true) return "waitingForSlot";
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

export function taskStatusTone(word: TaskStatusWord): TaskStatusTone {
  return TONE[word];
}

export function statusShowsStage(word: TaskStatusWord): boolean {
  return WITH_STAGE.has(word);
}
