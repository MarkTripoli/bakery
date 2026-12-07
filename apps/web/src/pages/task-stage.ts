import type * as UI from "@bakery/ui";
import type { WorkStatus } from "./work-address.ts";

export type QueueStage = WorkStatus | "stopped";

export const stageTones: Record<QueueStage, UI.StatusDotTone> = {
  draft: "neutral",
  queued: "neutral",
  active: "information",
  waiting_input: "warning",
  blocked: "warning",
  completed: "success",
  failed: "destructive",
  canceled: "neutral",
  stopped: "neutral",
};
