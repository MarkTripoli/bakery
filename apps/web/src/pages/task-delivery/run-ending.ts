import type { FileCheckLine } from "../task-timeline.ts";
import type { RunEnding } from "./model.ts";

export function runEnding(
  run: Readonly<{ status: string; seatLimitStop?: unknown }>,
  fileCheck: FileCheckLine | undefined,
): RunEnding | null {
  if (run.status === "canceled") return "canceled";
  if (run.status === "needs_human") return "needsPerson";
  if (run.status === "completed") return "completed";
  if (run.status !== "failed") return null;
  if (run.seatLimitStop) return "seatCapped";
  return fileCheck === undefined ? "failed" : { fileCheck };
}
