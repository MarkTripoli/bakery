import type { TaskListState, TaskListTone } from "@bakery/ui";
import type { TaskResponse } from "../../api/client.ts";

type Stage = TaskResponse["status"] | "stopped";

export const STAGE_ROWS = {
  draft: { state: "waiting", tone: "default" },
  queued: { state: "queued", tone: "default" },
  active: { state: "running", tone: "default" },
  waiting_input: { state: "waiting", tone: "attention" },
  blocked: { state: "waiting", tone: "attention" },
  completed: { state: "done", tone: "default" },
  failed: { state: "failed", tone: "danger" },
  canceled: { state: "queued", tone: "default" },
  stopped: { state: "failed", tone: "default" },
} as const satisfies Record<
  Stage,
  { state: TaskListState; tone: TaskListTone }
>;

export const stageOf = (
  task: Pick<TaskResponse, "status" | "stopped">,
): Stage => task.stopped ? "stopped" : task.status;
