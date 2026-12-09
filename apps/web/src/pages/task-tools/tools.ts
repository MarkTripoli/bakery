import type { IconGlyphName } from "@bakery/ui";

export const TASK_TOOLS = [
  "chat",
  "preview",
  "simulator",
  "changes",
  "artifacts",
] as const;

export type TaskTool = (typeof TASK_TOOLS)[number];

export const TASK_TOOL_GLYPH: Readonly<Record<TaskTool, IconGlyphName>> = {
  chat: "chat",
  preview: "monitor",
  simulator: "phone",
  changes: "code",
  artifacts: "file",
};

export function isTaskTool(value: string): value is TaskTool {
  return (TASK_TOOLS as readonly string[]).includes(value);
}
